'use strict';

/**
 * Verify the problem bank against the real execution backend.
 *
 *   npm run judge:verify-bank
 *   node scripts/verify-problem-testcases.js --problem two_sum
 *
 * For every problem, this runs three programs through the full pipeline
 * (judgeService -> Judge0) against ALL of its test cases and checks that:
 *
 *   expectedFix.javascript        -> ACCEPTED       (the test data is correct)
 *   buggyCode.javascript          -> NOT ACCEPTED   (the bug is actually detectable)
 *   imposterExpectedFix.javascript-> WRONG_ANSWER   (sabotage runs but returns wrong answers,
 *                                                    which is what corruption requires)
 *
 * Nothing is executed locally: every program goes to the sandbox. This is dev
 * tooling, not part of the server runtime.
 */

const path = require('path');

const { judgeService, MODE } = require('../judge/judgeService');
const { VERDICT } = require('../judge/verdicts');

const bank = require(path.join(__dirname, '..', '..', 'gameState.json'));

const args = process.argv.slice(2);
const only = args.includes('--problem') ? args[args.indexOf('--problem') + 1] : null;
const delayMs = args.includes('--delay') ? Number(args[args.indexOf('--delay') + 1]) : 250;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Problems whose `buggyCode` is functionally CORRECT and only differs from
 * `expectedFix` in efficiency. Output comparison cannot distinguish the two, so
 * ACCEPTED is the expected outcome here and no test case can change that.
 *
 * Consequence for gameplay: a crewmate can complete these tasks without editing
 * anything. Fixing that needs a content decision (make the starting code
 * genuinely wrong) or a timing-based hidden test; see the implementation report.
 */
const PERFORMANCE_ONLY_BUGS = new Set(['best_time_stock']);

/** A copy of the problem with every test treated as hidden, so one call covers all. */
function allTestsTask(problem) {
    return {
        ...problem,
        testCases: problem.testCases.map((test) => ({ ...test, hidden: true }))
    };
}

async function judge(problem, code) {
    await sleep(delayMs);
    return judgeService.judge({
        task: allTestsTask(problem),
        language: 'javascript',
        code,
        mode: MODE.SUBMIT
    });
}

function line(label, result, expectation) {
    const counts = `${result.passedCount}/${result.totalCount}`;
    const ok = expectation(result) ? 'OK  ' : 'FAIL';
    const extra = result.message ? ` — ${result.message.split('\n')[0].slice(0, 70)}` : '';
    return `    ${ok} ${label.padEnd(22)} ${result.verdict.padEnd(20)} ${counts.padStart(6)}${extra}`;
}

async function main() {
    const problems = only ? bank.filter((p) => p.id === only) : bank;
    if (problems.length === 0) {
        console.error(`No problem matched "${only}"`);
        process.exitCode = 1;
        return;
    }

    console.log(`Verifying ${problems.length} problem(s) against ${judgeService.provider.name}\n`);

    let failures = 0;
    let warnings = 0;

    for (const problem of problems) {
        const total = problem.testCases.length;
        console.log(`${problem.id}  (${problem.functionName}, ${total} tests)`);

        const canonical = await judge(problem, problem.expectedFix.javascript);
        const isCanonicalOk = (r) => r.verdict === VERDICT.ACCEPTED && r.passedCount === total;
        console.log(line('expectedFix', canonical, isCanonicalOk));
        if (!isCanonicalOk(canonical)) failures++;

        const buggy = await judge(problem, problem.buggyCode.javascript);
        const performanceOnly = PERFORMANCE_ONLY_BUGS.has(problem.id);
        const isBuggyOk = (r) =>
            performanceOnly ? r.verdict === VERDICT.ACCEPTED : r.verdict !== VERDICT.ACCEPTED;
        console.log(line('buggyCode', buggy, isBuggyOk));
        if (!isBuggyOk(buggy)) failures++;
        if (performanceOnly && isBuggyOk(buggy)) {
            warnings++;
            console.log(
                '         WARN starting code already passes: the bug is performance-only, ' +
                    'so this task can be completed without editing.'
            );
        }

        if (problem.imposterExpectedFix?.javascript) {
            const imposter = await judge(problem, problem.imposterExpectedFix.javascript);
            // Corruption requires code that RUNS and returns wrong answers.
            const isImposterOk = (r) => r.verdict === VERDICT.WRONG_ANSWER;
            console.log(line('imposterExpectedFix', imposter, isImposterOk));
            if (!isImposterOk(imposter)) failures++;
        }

        console.log('');
    }

    if (failures > 0) {
        console.error(`${failures} check(s) failed.`);
        process.exitCode = 1;
    } else {
        console.log(`All checks passed${warnings ? ` (${warnings} warning(s))` : ''}.`);
    }
}

main().catch((err) => {
    console.error(err);
    process.exitCode = 1;
});
