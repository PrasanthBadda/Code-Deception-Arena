'use strict';

/**
 * Judge backend health probe.
 *
 *   npm run judge:health
 *
 * Confirms the configured Judge0 endpoint is reachable, that authentication (if
 * any) is accepted, and that the configured JavaScript language id really is
 * Node.js. Prints nothing sensitive.
 */

const { config, describe } = require('../config/env');
const { judgeService } = require('../judge/judgeService');

async function main() {
    console.log('config:', describe());

    const health = await judgeService.healthCheck();
    console.log(`\nprovider   : ${judgeService.provider.name}`);
    console.log(`reachable  : ${health.ok ? 'yes' : 'NO'}`);
    console.log(`detail     : ${health.detail}`);

    if (!health.ok) {
        console.error('\nJudge backend is not reachable. Check JUDGE0_API_URL / JUDGE0_API_KEY.');
        process.exitCode = 1;
        return;
    }

    // Verify the configured language id maps to Node.js.
    const languagesUrl = `${config.judge0.apiUrl}/languages`;
    const response = await fetch(languagesUrl, { headers: judgeService.provider.buildHeaders() });
    const languages = await response.json();
    const wanted = config.execution.languageIds.javascript;
    const match = Array.isArray(languages) ? languages.find((l) => l.id === wanted) : null;

    console.log(`\njs language id ${wanted} -> ${match ? match.name : 'NOT FOUND'}`);

    if (!match || !/node/i.test(match.name)) {
        console.error('JUDGE0_JS_LANGUAGE_ID does not point at a Node.js runtime.');
        process.exitCode = 1;
        return;
    }

    // End-to-end smoke test through the real pipeline.
    const task = {
        id: 'healthcheck',
        type: 'function',
        functionName: 'echo',
        executableLanguages: ['javascript'],
        testCases: [{ input: '["ping"]', expectedOutput: '"ping"', hidden: true }]
    };

    const result = await judgeService.judge({
        task,
        language: 'javascript',
        code: 'function echo(x) { return x; }',
        mode: 'submit'
    });

    console.log(`\nsmoke test : ${result.verdict} (${result.passedCount}/${result.totalCount})`);
    console.log(`time/memory: ${result.timeSec}s / ${result.memoryKb}KB`);

    if (result.verdict !== 'ACCEPTED') {
        console.error('Smoke test did not pass.');
        process.exitCode = 1;
    }
}

main().catch((err) => {
    console.error(err);
    process.exitCode = 1;
});
