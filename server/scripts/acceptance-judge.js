'use strict';

/**
 * Acceptance checks for real code execution and output-based judging.
 *
 *   npm run judge:acceptance
 *
 * Covers the required scenarios end to end against the configured Judge0
 * endpoint (tests 1-6), plus the checks that need no network (7-9).
 *
 *   1  correct solution                    -> ACCEPTED
 *   2  incorrect solution                  -> WRONG_ANSWER
 *   3  syntax error                         -> COMPILE_ERROR
 *   4  runtime exception                    -> RUNTIME_ERROR
 *   5  infinite loop                        -> TIME_LIMIT_EXCEEDED
 *   6  different valid implementations      -> ACCEPTED (output, not source, is judged)
 *   7  unsupported language                 -> rejected, provider never called
 *   8  judge backend unavailable            -> SERVICE_ERROR, no internals leaked, server survives
 *   9  hidden expected outputs              -> never present in the client room view
 *
 * Test 10 (server-side task state after a successful submission) is covered by
 * scripts/acceptance-socket.js, which drives the real socket handlers.
 *
 * No player code is executed locally: everything goes through the provider.
 */

const path = require('path');

const { JudgeService, judgeService, MODE } = require('../judge/judgeService');
const { VERDICT } = require('../judge/verdicts');
const { config } = require('../config/env');
const { toClientRoom } = require('../game/roomView');

const bank = require(path.join(__dirname, '..', '..', 'gameState.json'));

const twoSum = bank.find((p) => p.id === 'two_sum');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

let passed = 0;
let failed = 0;

function report(name, ok, detail) {
    if (ok) passed++;
    else failed++;
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  — ${detail}` : ''}`);
}

/** Judge `code` against every test case of `problem` as a hidden submission. */
async function submit(code, problem = twoSum, service = judgeService) {
    await sleep(300);
    return service.judge({
        task: { ...problem, testCases: problem.testCases.map((t) => ({ ...t, hidden: true })) },
        language: 'javascript',
        code,
        mode: MODE.SUBMIT
    });
}

async function test1() {
    const r = await submit(twoSum.expectedFix.javascript);
    report(
        '1  correct solution -> ACCEPTED',
        r.verdict === VERDICT.ACCEPTED && r.passedCount === r.totalCount,
        `${r.verdict} ${r.passedCount}/${r.totalCount}`
    );
}

async function test2() {
    const r = await submit('function twoSum(nums, target) { return [0, 0]; }');
    report('2  incorrect solution -> WRONG_ANSWER', r.verdict === VERDICT.WRONG_ANSWER, r.verdict);
}

async function test3() {
    const r = await submit('function twoSum(nums, target) { return [ ; }');
    report('3  syntax error -> COMPILE_ERROR', r.verdict === VERDICT.COMPILE_ERROR, r.verdict);
}

async function test4() {
    const r = await submit('function twoSum(nums, target) { throw new Error("boom"); }');
    const mentionsTest = /threw/i.test(r.message || '');
    report(
        '4  runtime exception -> RUNTIME_ERROR',
        r.verdict === VERDICT.RUNTIME_ERROR && mentionsTest,
        `${r.verdict} :: ${(r.message || '').slice(0, 60)}`
    );
}

async function test5() {
    const r = await submit('function twoSum(nums, target) { while (true) {} }');
    report(
        '5  infinite loop -> TIME_LIMIT_EXCEEDED',
        r.verdict === VERDICT.TIME_LIMIT_EXCEEDED,
        `${r.verdict} (cpu limit ${config.execution.cpuTimeLimit}s)`
    );
}

async function test6() {
    // Three implementations that share nothing but their output.
    const variants = {
        'brute force': `
function twoSum(nums, target) {
    for (var i = 0; i < nums.length; i++)
        for (var j = i + 1; j < nums.length; j++)
            if (nums[i] + nums[j] === target) return [i, j];
    return [];
}`,
        'arrow + reduce': `
const twoSum = (nums, target) => {
    const seen = nums.reduce((m, v, i) => (m.has(v) ? m : m.set(v, i)), new Map());
    for (let i = 0; i < nums.length; i++) {
        const j = seen.get(target - nums[i]);
        if (j !== undefined && j !== i) return i < j ? [i, j] : [j, i];
    }
    return [];
};`,
        'class helper': `
class Solver {
    constructor(nums) { this.nums = nums; }
    find(target) {
        const idx = {};
        for (let i = 0; i < this.nums.length; i++) {
            const need = target - this.nums[i];
            if (Object.prototype.hasOwnProperty.call(idx, need)) return [idx[need], i];
            idx[this.nums[i]] = i;
        }
        return [];
    }
}
function twoSum(nums, target) { return new Solver(nums).find(target); }`
    };

    for (const [label, code] of Object.entries(variants)) {
        const r = await submit(code);
        report(
            `6  alternative implementation (${label}) -> ACCEPTED`,
            r.verdict === VERDICT.ACCEPTED && r.passedCount === r.totalCount,
            `${r.verdict} ${r.passedCount}/${r.totalCount}`
        );
    }
}

async function test7() {
    // A spy provider proves unsupported languages never reach execution.
    let calls = 0;
    const spy = {
        name: 'spy',
        execute: async () => {
            calls++;
            return { status: 'COMPLETED', stdout: '', stderr: '' };
        },
        healthCheck: async () => ({ ok: true, detail: 'spy' })
    };
    const service = new JudgeService({ provider: spy });

    const results = [];
    for (const language of ['python', 'cpp', 'java', 'ruby', '', null]) {
        results.push(
            await service.judge({
                task: twoSum,
                language,
                code: 'print(1)',
                mode: MODE.SUBMIT
            })
        );
    }

    const allRejected = results.every(
        (r) => r.verdict !== VERDICT.ACCEPTED && r.executed === false
    );
    const unsupported = results.filter((r) => r.verdict === VERDICT.UNSUPPORTED_LANGUAGE).length;

    report(
        '7  unsupported language -> rejected, never executed',
        allRejected && calls === 0,
        `${unsupported}/${results.length} UNSUPPORTED_LANGUAGE, provider calls: ${calls}`
    );
}

async function test8() {
    const brokenUrl = 'http://127.0.0.1:9/judge0-does-not-exist';
    const service = new JudgeService({
        settings: {
            ...config,
            judge0: { ...config.judge0, apiUrl: brokenUrl, apiKey: 'SUPER_SECRET_KEY_VALUE' }
        },
        logger: { error: () => {}, warn: () => {}, log: () => {} }
    });

    const r = await submit(twoSum.expectedFix.javascript, twoSum, service);
    const serialized = JSON.stringify(r);
    const leaks =
        serialized.includes('SUPER_SECRET_KEY_VALUE') ||
        serialized.includes('127.0.0.1') ||
        serialized.includes('judge0-does-not-exist');

    report(
        '8  backend unavailable -> SERVICE_ERROR without leaking internals',
        r.verdict === VERDICT.SERVICE_ERROR && !leaks && r.executed === false,
        `${r.verdict}, leaked internals: ${leaks}`
    );

    // The process must still be healthy afterwards.
    const after = await submit(twoSum.expectedFix.javascript);
    report(
        '8b server still healthy after a backend failure',
        after.verdict === VERDICT.ACCEPTED,
        after.verdict
    );
}

function test9() {
    // Build a room the same way start_game does, then sanitize it for the client.
    const room = {
        id: 'ACPT1',
        gameState: 'playing',
        players: [{ id: 's1', username: 'p1', role: 'crewmate', currentRoom: 'electrical' }],
        gameRooms: [{ id: 'electrical', name: 'Electrical', taskIds: [] }],
        tasks: bank.map((p, i) => ({
            id: `electrical_${p.id}_${i}`,
            roomId: 'electrical',
            title: p.title,
            description: p.description || '',
            buggyCode: p.buggyCode,
            expectedFix: p.expectedFix,
            imposterObjective: p.imposterObjective,
            crewmateObjective: p.crewmateObjective || '',
            imposterExpectedFix: p.imposterExpectedFix,
            currentCode: { ...p.buggyCode },
            lockedBy: null,
            completed: false,
            isCorrupted: false,
            type: p.type,
            functionName: p.functionName,
            executableLanguages: [...p.executableLanguages],
            testCases: p.testCases.map((t) => ({ ...t }))
        }))
    };

    const clientRoom = toClientRoom(room);
    const serialized = JSON.stringify(clientRoom);

    // Structural proof: the keys that hold server-only data are gone entirely.
    const structural =
        serialized.includes('"testCases"') ||
        serialized.includes('"expectedFix"') ||
        serialized.includes('"imposterExpectedFix"');

    report(
        '9  hidden test data never reaches the client room view',
        !structural,
        structural
            ? 'testCases/expectedFix/imposterExpectedFix present in room_update'
            : 'no testCases / expectedFix / imposterExpectedFix keys'
    );

    // Positive check: the only test data published is the visible samples, exactly.
    let sampleMismatch = null;
    for (const [i, task] of clientRoom.tasks.entries()) {
        const problem = bank.find((p) => task.id.includes(p.id));
        const visible = problem.testCases.filter((t) => t.hidden !== true);
        const published = task.execution.sampleTests;

        if (published.length !== visible.length) {
            sampleMismatch = `task ${i}: ${published.length} published vs ${visible.length} visible`;
            break;
        }
        for (const [j, sample] of published.entries()) {
            if (sample.input !== visible[j].input || sample.expectedOutput !== visible[j].expectedOutput) {
                sampleMismatch = `task ${i} sample ${j} does not match the authored visible test`;
                break;
            }
            if (!Array.isArray(sample.args) || !sample.expected) {
                sampleMismatch = `task ${i} sample ${j} missing args or expected view`;
                break;
            }
        }
        if (sampleMismatch) break;
    }

    report(
        '9b published sample tests are exactly the visible tests, nothing more',
        sampleMismatch === null,
        sampleMismatch || `${clientRoom.tasks.length} tasks checked`
    );

    // Substring sweep, restricted to values long enough that a chance collision is
    // implausible. Short scalars like "-2", "9" or "[]" occur naturally inside the
    // visible samples that are meant to ship, so matching on them proves nothing.
    // Values that some visible sample publishes anywhere in the bank are also
    // excluded: their presence is already public and reveals nothing extra.
    const MIN_DISTINCTIVE_LENGTH = 8;
    const shipped = new Set();
    for (const problem of bank) {
        for (const test of problem.testCases) {
            if (test.hidden === true) continue;
            shipped.add(test.input);
            shipped.add(test.expectedOutput);
        }
    }

    const leaked = [];
    for (const problem of bank) {
        for (const test of problem.testCases) {
            if (test.hidden !== true) continue;
            for (const [kind, value] of [['input', test.input], ['expected', test.expectedOutput]]) {
                if (value.length < MIN_DISTINCTIVE_LENGTH) continue;
                if (shipped.has(value)) continue;
                if (serialized.includes(value)) {
                    leaked.push(`${problem.id}: hidden ${kind} ${value}`);
                }
            }
        }
        for (const source of [problem.expectedFix, problem.imposterExpectedFix]) {
            for (const lang of Object.keys(source || {})) {
                if (serialized.includes(source[lang])) {
                    leaked.push(`${problem.id}: solution source (${lang})`);
                }
            }
        }
    }

    report(
        '9c no distinctive hidden value or solution source appears in the room view',
        leaked.length === 0,
        leaked.length ? leaked.slice(0, 5).join('; ') : 'clean'
    );
}

async function main() {
    console.log(`Acceptance checks against ${judgeService.provider.name}\n`);

    await test1();
    await test2();
    await test3();
    await test4();
    await test5();
    await test6();
    await test7();
    await test8();
    test9();

    console.log(`\n${passed} passed, ${failed} failed`);
    if (failed > 0) process.exitCode = 1;
}

main().catch((err) => {
    console.error(err);
    process.exitCode = 1;
});
