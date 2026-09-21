'use strict';

/**
 * Code Judge Service.
 *
 * The single entry point the game uses to find out whether code is correct.
 *
 *   Game Socket Handler -> judgeService -> JudgeProvider -> Judge0
 *
 * Responsibilities:
 *   - decide which tests to run (visible samples for RUN, hidden for SUBMIT)
 *   - build the sandbox program and its stdin payload
 *   - hand execution to the provider (never runs code locally)
 *   - compare actual output against expected output, server side only
 *   - return a normalized verdict plus a payload that is safe to send to a client
 *
 * Secrets that never appear in a SUBMIT response: hidden test inputs, hidden
 * expected outputs, canonical solutions, provider credentials.
 */

const crypto = require('crypto');

const { config } = require('../config/env');
const { VERDICT, EXEC_STATUS, VERDICT_LABEL, verdictFromExecStatus } = require('./verdicts');
const { matchesExpected } = require('./outputCompare');
const jsHarness = require('./harness/javascript');
const { Judge0Provider } = require('./providers/judge0Provider');
const {
    SUPPORTED_LANGUAGES,
    isSupportedLanguage,
    getExecutionSpec,
    getVisibleTests,
    getHiddenTests,
    parseTestInput,
    resolveParameters,
    getReturnType
} = require('./problemSpec');
const { formatTestCase, formatActualOutput } = require('./testCaseView');

const MODE = { RUN: 'run', SUBMIT: 'submit' };

const HARNESSES = { javascript: jsHarness };

function truncate(text, max) {
    const str = typeof text === 'string' ? text : '';
    if (str.length <= max) return str;
    return `${str.slice(0, max)}\n... (output truncated)`;
}

class JudgeService {
    constructor({ provider, settings = config, logger = console } = {}) {
        this.settings = settings;
        this.logger = logger;
        this.provider = provider || new Judge0Provider({ judge0: settings.judge0, logger });
    }

    get supportedLanguages() {
        return [...SUPPORTED_LANGUAGES];
    }

    isSupportedLanguage(language) {
        return isSupportedLanguage(language);
    }

    languageId(language) {
        return this.settings.execution.languageIds[String(language || '').toLowerCase()];
    }

    /**
     * Judge one submission.
     *
     * @param {object} params
     * @param {object} params.task      live task instance (server-side, holds testCases)
     * @param {string} params.language
     * @param {string} params.code
     * @param {string} params.mode      MODE.RUN | MODE.SUBMIT
     * @returns {Promise<object>} normalized result (see buildResult)
     */
    async judge({ task, language, code, mode = MODE.SUBMIT }) {
        const lang = String(language || '').toLowerCase();

        if (!isSupportedLanguage(lang)) {
            return this.reject(
                VERDICT.UNSUPPORTED_LANGUAGE,
                `${language || 'This language'} cannot be executed yet. Switch to JavaScript to run and submit.`
            );
        }

        const spec = getExecutionSpec(task);
        if (!spec) {
            return this.reject(VERDICT.INVALID_REQUEST, 'This problem has no executable test cases.');
        }
        if (!spec.languages.includes(lang)) {
            return this.reject(
                VERDICT.UNSUPPORTED_LANGUAGE,
                `This problem does not support ${lang} execution yet.`
            );
        }

        const source = typeof code === 'string' ? code : '';
        if (source.trim() === '') {
            return this.reject(VERDICT.INVALID_REQUEST, 'There is no code to run.');
        }
        if (source.length > this.settings.limits.maxCodeLength) {
            return this.reject(
                VERDICT.INVALID_REQUEST,
                `Code is too long (${source.length} characters, limit ${this.settings.limits.maxCodeLength}).`
            );
        }

        const languageId = this.languageId(lang);
        if (!Number.isFinite(languageId)) {
            return this.reject(VERDICT.SERVICE_ERROR, 'Execution backend is not configured for this language.');
        }

        const isRun = mode === MODE.RUN;
        const selected = (isRun ? getVisibleTests(task) : getHiddenTests(task)).slice(
            0,
            this.settings.limits.maxTestsPerExecution
        );

        if (selected.length === 0) {
            return this.reject(
                VERDICT.INVALID_REQUEST,
                isRun ? 'This problem has no sample tests to run.' : 'This problem has no tests to submit against.'
            );
        }

        // Parse authored inputs. A failure here is a content bug, not a player error.
        const argLists = [];
        for (const test of selected) {
            const parsed = parseTestInput(test.input);
            if (!parsed.ok) {
                this.logger.error?.('[judge] bad test data for task', task.id, parsed.error);
                return this.reject(VERDICT.SERVICE_ERROR, 'This problem has invalid test data. Report this to the host.');
            }
            argLists.push(parsed.args);
        }

        const harness = HARNESSES[lang];
        const marker = `CDA_RESULT_${crypto.randomBytes(9).toString('hex')}::`;

        let program;
        try {
            program = harness.buildSource({ userCode: source, functionName: spec.functionName });
        } catch (err) {
            this.logger.error?.('[judge] harness build failed', err);
            return this.reject(VERDICT.SERVICE_ERROR, 'Could not prepare this problem for execution.');
        }

        const stdin = harness.buildStdin({ tests: argLists, marker });

        const execution = await this.provider.execute({
            source: program,
            stdin,
            languageId,
            cpuTimeLimit: this.settings.execution.cpuTimeLimit,
            wallTimeLimit: this.settings.execution.wallTimeLimit,
            memoryLimitKb: this.settings.execution.memoryLimitKb
        });

        return this.interpret({ execution, harness, marker, selected, isRun, task });
    }

    /** Turn a raw execution result into a verdict. */
    interpret({ execution, harness, marker, selected, isRun, task }) {
        const maxChars = this.settings.limits.maxStdoutChars;
        const timing = { timeSec: execution.timeSec ?? null, memoryKb: execution.memoryKb ?? null };

        if (execution.status !== EXEC_STATUS.COMPLETED) {
            const verdict = verdictFromExecStatus(execution.status);

            let detail = '';
            if (verdict === VERDICT.COMPILE_ERROR) {
                detail = execution.compileOutput || execution.stderr || execution.message;
            } else if (verdict === VERDICT.SERVICE_ERROR) {
                // Never surface provider internals (URLs, tokens) to players.
                detail = 'The code execution service is unavailable. Your progress was not changed.';
                this.logger.error?.('[judge] service error:', execution.error || execution.message || '');
            } else {
                detail = execution.stderr || execution.message || execution.compileOutput;
            }

            return this.buildResult({
                verdict,
                message: truncate(detail, maxChars) || VERDICT_LABEL[verdict],
                totalCount: selected.length,
                passedCount: 0,
                ...timing
            });
        }

        const { results, playerOutput } = harness.parseOutput({ stdout: execution.stdout, marker });

        if (!results) {
            // Ran to completion but produced no parsable result line: the player
            // exited early, crashed the harness, or flooded stdout.
            return this.buildResult({
                verdict: VERDICT.RUNTIME_ERROR,
                message:
                    'Your code finished without returning results for every test. ' +
                    'Make sure it defines the required function and does not call process.exit().',
                playerOutput: truncate(playerOutput, maxChars),
                totalCount: selected.length,
                passedCount: 0,
                ...timing
            });
        }

        const byIndex = new Map(results.map((entry) => [entry.i, entry]));

        const evaluated = selected.map((test, index) => {
            const entry = byIndex.get(index);

            if (!entry) {
                return { index, passed: false, missing: true, error: 'No result produced for this test.' };
            }
            if (entry.ok !== true) {
                return { index, passed: false, error: String(entry.e || 'Runtime error') };
            }

            return {
                index,
                passed: matchesExpected(entry.v, test.expectedOutput),
                actualOutput: entry.v
            };
        });

        const threw = evaluated.find((item) => item.error);
        const failed = evaluated.find((item) => !item.passed);
        const passedCount = evaluated.filter((item) => item.passed).length;

        let verdict;
        let message;

        if (threw) {
            verdict = VERDICT.RUNTIME_ERROR;
            message = `Test ${threw.index + 1} threw: ${threw.error}`;
        } else if (failed) {
            verdict = VERDICT.WRONG_ANSWER;
            message = isRun
                ? `Sample test ${failed.index + 1} produced the wrong result.`
                : `Failed on hidden test ${failed.index + 1} of ${selected.length}.`;
        } else {
            verdict = VERDICT.ACCEPTED;
            message = `All ${selected.length} ${isRun ? 'sample' : 'hidden'} tests passed.`;
        }

        // RUN exposes sample inputs/outputs (the player can already see them) in
        // both forms: the raw authored strings and the labelled display view.
        // SUBMIT exposes counts only — never hidden inputs or expected outputs,
        // and therefore no formatted view of them either.
        const parameters = isRun ? resolveParameters(task) : null;
        const returnType = isRun ? getReturnType(task) : null;

        const tests = isRun
            ? evaluated.map((item) => {
                  const view = formatTestCase({
                      test: selected[item.index],
                      parameters,
                      index: item.index,
                      returnType
                  });
                  return {
                      ...view,
                      actualOutput: item.actualOutput ?? null,
                      actual: formatActualOutput(item.actualOutput ?? null),
                      passed: item.passed,
                      error: item.error || null
                  };
              })
            : undefined;

        return this.buildResult({
            verdict,
            message,
            tests,
            rawResults: evaluated,
            playerOutput: truncate(playerOutput, maxChars),
            passedCount,
            totalCount: selected.length,
            ...timing
        });
    }

    /**
     * Get the expected outputs produced by the reference imposter code for hidden tests.
     * Caches outputs on task._imposterOutputs[language] to avoid redundant executions.
     */
    async getImposterExpectedOutputs({ task, language }) {
        const lang = String(language || '').toLowerCase();
        if (!task || !task.imposterExpectedFix) return null;

        if (task._imposterOutputs && Array.isArray(task._imposterOutputs[lang])) {
            return task._imposterOutputs[lang];
        }

        const imposterCode = typeof task.imposterExpectedFix === 'string'
            ? task.imposterExpectedFix
            : task.imposterExpectedFix?.[lang];

        if (typeof imposterCode !== 'string' || imposterCode.trim() === '') {
            return null;
        }

        const result = await this.judge({
            task,
            language: lang,
            code: imposterCode,
            mode: MODE.SUBMIT
        });

        if (!result.rawResults || result.rawResults.length === 0) {
            return null;
        }

        const outputs = result.rawResults.map((r) => r.actualOutput ?? null);
        task._imposterOutputs = task._imposterOutputs || {};
        task._imposterOutputs[lang] = outputs;
        return outputs;
    }

    reject(verdict, message) {
        return this.buildResult({ verdict, message, passedCount: 0, totalCount: 0, executed: false });
    }

    buildResult({
        verdict,
        message = '',
        tests,
        rawResults,
        playerOutput = '',
        passedCount = 0,
        totalCount = 0,
        timeSec = null,
        memoryKb = null,
        executed
    }) {
        return {
            verdict,
            label: VERDICT_LABEL[verdict] || verdict,
            message,
            passedCount,
            totalCount,
            playerOutput,
            timeSec,
            memoryKb,
            executed: executed === undefined ? verdict !== VERDICT.SERVICE_ERROR : executed,
            ...(tests ? { tests } : {}),
            ...(rawResults ? { rawResults } : {})
        };
    }

    async healthCheck() {
        return this.provider.healthCheck();
    }
}

/** Shared instance used by the socket handlers. */
const judgeService = new JudgeService({});

module.exports = { JudgeService, judgeService, MODE };
