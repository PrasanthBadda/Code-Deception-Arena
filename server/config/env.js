'use strict';

/**
 * Central server configuration.
 *
 * Values come from environment variables. A local `.env` file is supported via a
 * tiny built-in parser so we do not add a runtime dependency just for config.
 * Real environment variables always win over `.env` entries.
 *
 * Nothing in here is ever sent to the client. See server/game/roomView.js for the
 * client-facing projection of game state.
 */

const fs = require('fs');
const path = require('path');

function loadEnvFile(filePath) {
    if (!fs.existsSync(filePath)) return false;

    let raw;
    try {
        raw = fs.readFileSync(filePath, 'utf8');
    } catch (err) {
        return false;
    }

    for (const line of raw.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith('#')) continue;

        const eq = trimmed.indexOf('=');
        if (eq === -1) continue;

        const key = trimmed.slice(0, eq).trim();
        if (!key) continue;

        let value = trimmed.slice(eq + 1).trim();
        const quoted =
            (value.startsWith('"') && value.endsWith('"')) ||
            (value.startsWith("'") && value.endsWith("'"));
        if (quoted && value.length >= 2) value = value.slice(1, -1);

        // Real environment variables take precedence over the .env file.
        if (!(key in process.env)) process.env[key] = value;
    }

    return true;
}

// Look for .env next to the server, then at the repository root.
const envCandidates = [
    path.join(__dirname, '..', '.env'),
    path.join(__dirname, '..', '..', '.env')
];
const loadedEnvFiles = envCandidates.filter((file) => loadEnvFile(file));

function str(key, fallback) {
    const value = process.env[key];
    return value === undefined || value === '' ? fallback : value;
}

function num(key, fallback) {
    const raw = process.env[key];
    if (raw === undefined || raw === '') return fallback;
    const parsed = Number(raw);
    return Number.isFinite(parsed) ? parsed : fallback;
}

function bool(key, fallback) {
    const raw = process.env[key];
    if (raw === undefined || raw === '') return fallback;
    return /^(1|true|yes|on)$/i.test(raw.trim());
}

const config = {
    env: str('NODE_ENV', 'development'),

    /**
     * The single port the HTTP server binds. Express and Socket.IO both live on
     * it; there is only ever one listener. `index.js` must use this value —
     * a hardcoded port there is what previously split the REST API and the
     * Socket.IO client across two different ports.
     */
    port: num('PORT', 3001),

    /**
     * Comma separated list of allowed browser origins, or "*" for any.
     * Defaults to the Vite dev server, on both hostnames a browser may use:
     * localhost and 127.0.0.1 are distinct origins as far as CORS is concerned.
     */
    corsOrigins: str('CORS_ORIGINS', 'http://localhost:5173,http://127.0.0.1:5173'),

    judge0: {
        apiUrl: str('JUDGE0_API_URL', 'https://ce.judge0.com').replace(/\/+$/, ''),
        apiKey: str('JUDGE0_API_KEY', ''),
        // 'auto' | 'rapidapi' | 'token' | 'none'
        authStyle: str('JUDGE0_AUTH_STYLE', 'auto'),
        apiHost: str('JUDGE0_API_HOST', ''),
        // Synchronous submissions (?wait=true). Falls back to polling when false.
        useWait: bool('JUDGE0_USE_WAIT', true),
        requestTimeoutMs: num('JUDGE0_TIMEOUT_MS', 20000),
        pollIntervalMs: num('JUDGE0_POLL_INTERVAL_MS', 500),
        maxPolls: num('JUDGE0_MAX_POLLS', 40)
    },

    execution: {
        cpuTimeLimit: num('JUDGE_CPU_TIME_LIMIT', 5),
        wallTimeLimit: num('JUDGE_WALL_TIME_LIMIT', 10),
        memoryLimitKb: num('JUDGE_MEMORY_LIMIT_KB', 128000),
        // Judge0 language ids. Only JavaScript is wired up in this slice.
        languageIds: {
            javascript: num('JUDGE0_JS_LANGUAGE_ID', 63)
        }
    },

    limits: {
        maxCodeLength: num('JUDGE_MAX_CODE_LENGTH', 20000),
        maxTestsPerExecution: num('JUDGE_MAX_TESTS_PER_EXECUTION', 30),
        maxStdoutChars: num('JUDGE_MAX_STDOUT_CHARS', 4000),
        // Per-player throttling of judge requests.
        minMsBetweenRequests: num('JUDGE_MIN_MS_BETWEEN_REQUESTS', 1500),
        maxConcurrentPerPlayer: num('JUDGE_MAX_CONCURRENT_PER_PLAYER', 1)
    }
};

/**
 * `config.corsOrigins` in the shape both `cors()` and Socket.IO's `cors` option
 * accept: the literal string "*" for allow-any, otherwise an array of exact
 * origins. Both libraries echo back the matching origin from an array, so one
 * resolved value can be shared by the REST API and the websocket handshake —
 * which is the point: they must never disagree about who may connect.
 */
function corsOrigin() {
    const raw = String(config.corsOrigins).trim();
    if (raw === '*') return '*';

    const origins = raw
        .split(',')
        .map((entry) => entry.trim().replace(/\/+$/, ''))
        .filter(Boolean);

    return origins.length ? origins : '*';
}

/** Safe-to-log summary. Never includes the API key itself. */
function describe() {
    return {
        env: config.env,
        port: config.port,
        corsOrigin: corsOrigin(),
        envFilesLoaded: loadedEnvFiles,
        judge0Url: config.judge0.apiUrl,
        judge0AuthConfigured: Boolean(config.judge0.apiKey),
        judge0UseWait: config.judge0.useWait,
        jsLanguageId: config.execution.languageIds.javascript
    };
}

module.exports = { config, describe, corsOrigin };
