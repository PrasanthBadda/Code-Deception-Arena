'use strict';

/**
 * Judge0 adapter.
 *
 * The ONLY place in the codebase that knows Judge0 exists. All untrusted player
 * code is executed here by handing it to the remote Judge0 sandbox over HTTPS.
 * Nothing in this file (or anywhere else) runs player code inside our Node
 * process: no eval, no Function(), no child_process, no vm.
 *
 * API surface used:
 *   POST {base}/submissions?base64_encoded=true&wait=true   create + wait
 *   POST {base}/submissions?base64_encoded=true&wait=false  create, then poll
 *   GET  {base}/submissions/{token}?base64_encoded=true     poll
 *
 * Everything is base64 encoded in both directions so source, stdin and stdout
 * survive arbitrary bytes and newlines intact.
 */

const { JudgeProvider } = require('./judgeProvider');
const { EXEC_STATUS } = require('../verdicts');

// Judge0 status ids (https://ce.judge0.com/statuses)
const JUDGE0_STATUS = {
    IN_QUEUE: 1,
    PROCESSING: 2,
    ACCEPTED: 3,
    WRONG_ANSWER: 4,
    TIME_LIMIT_EXCEEDED: 5,
    COMPILATION_ERROR: 6,
    RUNTIME_ERROR_SIGSEGV: 7,
    RUNTIME_ERROR_SIGXFSZ: 8,
    RUNTIME_ERROR_SIGFPE: 9,
    RUNTIME_ERROR_SIGABRT: 10,
    RUNTIME_ERROR_NZEC: 11,
    RUNTIME_ERROR_OTHER: 12,
    INTERNAL_ERROR: 13,
    EXEC_FORMAT_ERROR: 14
};

const b64encode = (text) => Buffer.from(String(text ?? ''), 'utf8').toString('base64');
const b64decode = (text) => {
    if (text === null || text === undefined || text === '') return '';
    try {
        return Buffer.from(String(text), 'base64').toString('utf8');
    } catch (err) {
        return '';
    }
};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Node reports OOM as a non-zero exit with a recognisable message, not as MLE. */
function looksLikeOutOfMemory(text) {
    return /heap out of memory|Allocation failed|JavaScript heap|ENOMEM|std::bad_alloc/i.test(text || '');
}

/** A JS parse failure is reported by Node at runtime; surface it as a compile error. */
function looksLikeSyntaxError(text) {
    return /SyntaxError|Unexpected (token|end of input|identifier)|Invalid or unexpected token/i.test(
        text || ''
    );
}

class Judge0Provider extends JudgeProvider {
    /**
     * @param {object} options
     * @param {object} options.judge0    config.judge0
     * @param {Function} [options.fetchImpl] injectable fetch, for tests
     * @param {Function} [options.logger]
     */
    constructor({ judge0, fetchImpl, logger } = {}) {
        super();
        this.cfg = judge0 || {};
        this.fetchImpl = fetchImpl || globalThis.fetch;
        this.logger = logger || console;

        if (typeof this.fetchImpl !== 'function') {
            throw new Error(
                'Judge0Provider requires global fetch (Node 18+) or an injected fetchImpl'
            );
        }
    }

    get name() {
        return 'judge0';
    }

    get baseUrl() {
        return String(this.cfg.apiUrl || '').replace(/\/+$/, '');
    }

    /**
     * Auth headers. The key is read from server config only and never leaves the
     * server. `auto` picks RapidAPI headers for RapidAPI-style hosts and the
     * self-hosted `X-Auth-Token` header otherwise.
     */
    buildHeaders() {
        const headers = { 'Content-Type': 'application/json', Accept: 'application/json' };
        const key = this.cfg.apiKey;
        if (!key) return headers;

        let style = String(this.cfg.authStyle || 'auto').toLowerCase();
        if (style === 'none') return headers;

        if (style === 'auto') {
            style = /rapidapi/i.test(this.baseUrl) || this.cfg.apiHost ? 'rapidapi' : 'token';
        }

        if (style === 'rapidapi') {
            let host = this.cfg.apiHost;
            if (!host) {
                try {
                    host = new URL(this.baseUrl).host;
                } catch (err) {
                    host = '';
                }
            }
            headers['X-RapidAPI-Key'] = key;
            if (host) headers['X-RapidAPI-Host'] = host;
        } else {
            headers['X-Auth-Token'] = key;
        }

        return headers;
    }

    async fetchJson(url, init) {
        const controller = new AbortController();
        const timeout = setTimeout(
            () => controller.abort(),
            Math.max(1000, Number(this.cfg.requestTimeoutMs) || 20000)
        );

        try {
            const response = await this.fetchImpl(url, { ...init, signal: controller.signal });
            const text = await response.text();

            if (!response.ok) {
                return {
                    ok: false,
                    error: `Judge0 HTTP ${response.status}: ${text.slice(0, 300)}`
                };
            }

            try {
                return { ok: true, body: JSON.parse(text) };
            } catch (err) {
                return { ok: false, error: `Judge0 returned non-JSON body: ${text.slice(0, 200)}` };
            }
        } catch (err) {
            const detail = err && err.name === 'AbortError' ? 'request timed out' : String(err && err.message);
            return { ok: false, error: `Judge0 request failed: ${detail}` };
        } finally {
            clearTimeout(timeout);
        }
    }

    async execute({ source, stdin, languageId, cpuTimeLimit, wallTimeLimit, memoryLimitKb }) {
        if (!this.baseUrl) {
            return this.serviceError('JUDGE0_API_URL is not configured');
        }

        const payload = {
            language_id: languageId,
            source_code: b64encode(source),
            stdin: b64encode(stdin || ''),
            redirect_stderr_to_stdout: false
        };

        if (Number.isFinite(cpuTimeLimit)) payload.cpu_time_limit = cpuTimeLimit;
        if (Number.isFinite(wallTimeLimit)) payload.wall_time_limit = wallTimeLimit;
        if (Number.isFinite(memoryLimitKb)) payload.memory_limit = memoryLimitKb;

        const useWait = this.cfg.useWait !== false;
        const createUrl = `${this.baseUrl}/submissions?base64_encoded=true&wait=${useWait}`;

        const created = await this.fetchJson(createUrl, {
            method: 'POST',
            headers: this.buildHeaders(),
            body: JSON.stringify(payload)
        });

        if (!created.ok) return this.serviceError(created.error);

        let result = created.body;

        // Asynchronous mode (or a backend that ignored wait=true): poll the token.
        const needsPolling =
            !result ||
            !result.status ||
            result.status.id === JUDGE0_STATUS.IN_QUEUE ||
            result.status.id === JUDGE0_STATUS.PROCESSING;

        if (needsPolling) {
            const token = result && result.token;
            if (!token) {
                return this.serviceError('Judge0 response contained neither a result nor a token');
            }
            const polled = await this.pollUntilDone(token);
            if (!polled.ok) return this.serviceError(polled.error);
            result = polled.body;
        }

        return this.normalize(result);
    }

    async pollUntilDone(token) {
        const url = `${this.baseUrl}/submissions/${encodeURIComponent(token)}?base64_encoded=true`;
        const maxPolls = Math.max(1, Number(this.cfg.maxPolls) || 40);
        const interval = Math.max(50, Number(this.cfg.pollIntervalMs) || 500);

        for (let attempt = 0; attempt < maxPolls; attempt++) {
            await sleep(interval);

            const polled = await this.fetchJson(url, { method: 'GET', headers: this.buildHeaders() });
            if (!polled.ok) return polled;

            const statusId = polled.body && polled.body.status && polled.body.status.id;
            if (statusId !== JUDGE0_STATUS.IN_QUEUE && statusId !== JUDGE0_STATUS.PROCESSING) {
                return polled;
            }
        }

        return { ok: false, error: `Judge0 did not finish within ${maxPolls} polls` };
    }

    /** Translate a Judge0 submission result into the normalized execution shape. */
    normalize(result) {
        const statusId = result && result.status ? Number(result.status.id) : null;
        const statusDescription = (result && result.status && result.status.description) || '';

        const stdout = b64decode(result && result.stdout);
        const stderr = b64decode(result && result.stderr);
        const compileOutput = b64decode(result && result.compile_output);
        const message = b64decode(result && result.message);

        const base = {
            stdout,
            stderr,
            compileOutput,
            message,
            timeSec: result && result.time !== null && result.time !== undefined ? Number(result.time) : null,
            memoryKb: result && result.memory !== null && result.memory !== undefined ? Number(result.memory) : null,
            raw: { statusId, statusDescription }
        };

        const diagnostics = `${stderr}\n${message}\n${compileOutput}`;

        let status;
        switch (statusId) {
            case JUDGE0_STATUS.ACCEPTED:
            case JUDGE0_STATUS.WRONG_ANSWER:
                // We never send expected_output to Judge0, so both mean
                // "the program ran to completion". Correctness is ours to decide.
                status = EXEC_STATUS.COMPLETED;
                break;

            case JUDGE0_STATUS.TIME_LIMIT_EXCEEDED:
                status = EXEC_STATUS.TIME_LIMIT_EXCEEDED;
                break;

            case JUDGE0_STATUS.COMPILATION_ERROR:
                status = EXEC_STATUS.COMPILE_ERROR;
                break;

            case JUDGE0_STATUS.RUNTIME_ERROR_SIGSEGV:
            case JUDGE0_STATUS.RUNTIME_ERROR_SIGXFSZ:
            case JUDGE0_STATUS.RUNTIME_ERROR_SIGFPE:
            case JUDGE0_STATUS.RUNTIME_ERROR_SIGABRT:
            case JUDGE0_STATUS.RUNTIME_ERROR_NZEC:
            case JUDGE0_STATUS.RUNTIME_ERROR_OTHER:
                if (looksLikeOutOfMemory(diagnostics)) {
                    status = EXEC_STATUS.MEMORY_LIMIT_EXCEEDED;
                } else if (looksLikeSyntaxError(diagnostics)) {
                    // Interpreted languages report parse failures at run time.
                    status = EXEC_STATUS.COMPILE_ERROR;
                } else {
                    status = EXEC_STATUS.RUNTIME_ERROR;
                }
                break;

            case JUDGE0_STATUS.INTERNAL_ERROR:
            case JUDGE0_STATUS.EXEC_FORMAT_ERROR:
                status = EXEC_STATUS.SERVICE_ERROR;
                break;

            default:
                status = EXEC_STATUS.SERVICE_ERROR;
                break;
        }

        return { status, ...base };
    }

    serviceError(error) {
        this.logger.error?.('[judge0]', error);
        return {
            status: EXEC_STATUS.SERVICE_ERROR,
            stdout: '',
            stderr: '',
            compileOutput: '',
            message: '',
            timeSec: null,
            memoryKb: null,
            error: String(error)
        };
    }

    async healthCheck() {
        if (!this.baseUrl) return { ok: false, detail: 'JUDGE0_API_URL is not configured' };

        const response = await this.fetchJson(`${this.baseUrl}/languages`, {
            method: 'GET',
            headers: this.buildHeaders()
        });

        if (!response.ok) return { ok: false, detail: response.error };
        return { ok: true, detail: `${(response.body || []).length} languages available` };
    }
}

module.exports = { Judge0Provider, JUDGE0_STATUS };
