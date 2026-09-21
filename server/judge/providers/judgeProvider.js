'use strict';

/**
 * JudgeProvider — the contract every code-execution backend must satisfy.
 *
 * The game handlers never talk to an execution service directly. They talk to
 * judgeService, which talks to one of these. Swapping Judge0 for a self-hosted
 * runner, Piston, or an internal sandbox means writing one new subclass and
 * changing one factory line — no game logic changes.
 *
 *   Game Socket Handler -> judgeService -> JudgeProvider -> execution backend
 */

class JudgeProvider {
    /** Short identifier used in logs, e.g. 'judge0'. */
    get name() {
        return 'abstract';
    }

    /**
     * Execute one program.
     *
     * Implementations MUST NOT throw. Every failure — network, HTTP, malformed
     * response, timeout — has to come back as
     * `{ status: EXEC_STATUS.SERVICE_ERROR, error }` so the game loop stays alive.
     *
     * @param {object} request
     * @param {string} request.source          complete program to run
     * @param {string} [request.stdin]         data piped to the program
     * @param {number} request.languageId      backend-specific language id
     * @param {number} [request.cpuTimeLimit]  seconds
     * @param {number} [request.wallTimeLimit] seconds
     * @param {number} [request.memoryLimitKb] kilobytes
     *
     * @returns {Promise<{
     *   status: string,          // EXEC_STATUS.*
     *   stdout: string,
     *   stderr: string,
     *   compileOutput: string,
     *   message: string,
     *   timeSec: number|null,
     *   memoryKb: number|null,
     *   error?: string,          // provider-side failure detail (server logs only)
     *   raw?: object             // backend status echo, for diagnostics
     * }>}
     */
    // eslint-disable-next-line no-unused-vars
    async execute(request) {
        throw new Error('JudgeProvider.execute must be implemented by a subclass');
    }

    /** Optional liveness probe. Returns `{ ok, detail }`. */
    async healthCheck() {
        return { ok: false, detail: 'not implemented' };
    }
}

module.exports = { JudgeProvider };
