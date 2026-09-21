'use strict';

const test = require('node:test');
const assert = require('node:assert');

const { JudgeService, MODE } = require('../judgeService');
const { VERDICT, EXEC_STATUS } = require('../verdicts');
const { canonicalize } = require('../outputCompare');

const silentLogger = { error() {}, warn() {}, log() {} };

const TASK = {
    id: 'electrical_add_0',
    type: 'function',
    functionName: 'add',
    executableLanguages: ['javascript'],
    testCases: [
        { input: '[1,2]', expectedOutput: '3', hidden: false },
        { input: '[2,2]', expectedOutput: '4', hidden: false },
        { input: '[10,5]', expectedOutput: '15', hidden: true },
        { input: '[0,0]', expectedOutput: '0', hidden: true },
        { input: '[-1,1]', expectedOutput: '0', hidden: true }
    ]
};

/** Provider stub that derives harness output from the stdin payload. */
function computingProvider(compute) {
    const calls = [];
    return {
        name: 'fake',
        calls,
        async execute(request) {
            calls.push(request);
            const { marker, tests } = JSON.parse(request.stdin);
            const results = tests.map((args, i) => compute(args, i));
            return {
                status: EXEC_STATUS.COMPLETED,
                stdout: `${marker}${JSON.stringify(results)}\n`,
                stderr: '',
                compileOutput: '',
                message: '',
                timeSec: 0.02,
                memoryKb: 8000
            };
        },
        async healthCheck() {
            return { ok: true, detail: 'stub' };
        }
    };
}

/** Provider stub that returns a fixed non-COMPLETED execution status. */
function failingProvider(status, extra = {}) {
    const calls = [];
    return {
        name: 'fake',
        calls,
        async execute(request) {
            calls.push(request);
            return {
                status,
                stdout: '',
                stderr: '',
                compileOutput: '',
                message: '',
                timeSec: null,
                memoryKb: null,
                ...extra
            };
        },
        async healthCheck() {
            return { ok: false, detail: 'stub' };
        }
    };
}

const correct = (args, i) => ({ i, ok: true, v: canonicalize(args[0] + args[1]) });
const wrong = (args, i) => ({ i, ok: true, v: canonicalize(0) });
const throwing = (args, i) => ({ i, ok: false, e: 'Cannot read properties of undefined' });

function service(provider) {
    return new JudgeService({ provider, logger: silentLogger });
}

test('a correct solution is ACCEPTED on hidden tests', async () => {
    const provider = computingProvider(correct);
    const result = await service(provider).judge({
        task: TASK,
        language: 'javascript',
        code: 'function add(a,b){return a+b;}',
        mode: MODE.SUBMIT
    });

    assert.strictEqual(result.verdict, VERDICT.ACCEPTED);
    assert.strictEqual(result.passedCount, 3);
    assert.strictEqual(result.totalCount, 3, 'submit runs the 3 hidden tests');
});

test('a differently written but equivalent solution is also ACCEPTED', async () => {
    // Same values, produced by a different expression shape.
    const provider = computingProvider((args, i) => ({
        i,
        ok: true,
        v: canonicalize([args[0], args[1]].reduce((x, y) => x + y, 0))
    }));
    const result = await service(provider).judge({
        task: TASK,
        language: 'javascript',
        code: 'const add=(...n)=>n.reduce((x,y)=>x+y,0);',
        mode: MODE.SUBMIT
    });

    assert.strictEqual(result.verdict, VERDICT.ACCEPTED);
});

test('a wrong solution is WRONG_ANSWER and names the failing test index only', async () => {
    const result = await service(computingProvider(wrong)).judge({
        task: TASK,
        language: 'javascript',
        code: 'function add(){return 0;}',
        mode: MODE.SUBMIT
    });

    assert.strictEqual(result.verdict, VERDICT.WRONG_ANSWER);
    assert.match(result.message, /hidden test/);
    assert.ok(!result.message.includes('15'), 'must not reveal the expected value');
});

test('code that throws is RUNTIME_ERROR', async () => {
    const result = await service(computingProvider(throwing)).judge({
        task: TASK,
        language: 'javascript',
        code: 'function add(a,b){return a.x.y;}',
        mode: MODE.SUBMIT
    });

    assert.strictEqual(result.verdict, VERDICT.RUNTIME_ERROR);
    assert.match(result.message, /threw/);
});

test('execution statuses map onto the matching verdicts', async () => {
    const cases = [
        [EXEC_STATUS.COMPILE_ERROR, VERDICT.COMPILE_ERROR],
        [EXEC_STATUS.RUNTIME_ERROR, VERDICT.RUNTIME_ERROR],
        [EXEC_STATUS.TIME_LIMIT_EXCEEDED, VERDICT.TIME_LIMIT_EXCEEDED],
        [EXEC_STATUS.MEMORY_LIMIT_EXCEEDED, VERDICT.MEMORY_LIMIT_EXCEEDED],
        [EXEC_STATUS.SERVICE_ERROR, VERDICT.SERVICE_ERROR]
    ];

    for (const [status, expected] of cases) {
        const result = await service(failingProvider(status)).judge({
            task: TASK,
            language: 'javascript',
            code: 'function add(a,b){return a+b;}',
            mode: MODE.SUBMIT
        });
        assert.strictEqual(result.verdict, expected, `${status} -> ${expected}`);
        assert.strictEqual(result.passedCount, 0);
    }
});

test('a service error never leaks provider internals to the player', async () => {
    const provider = failingProvider(EXEC_STATUS.SERVICE_ERROR, {
        error: 'Judge0 HTTP 401 at https://internal.judge0.local with key sk-secret'
    });
    const result = await service(provider).judge({
        task: TASK,
        language: 'javascript',
        code: 'function add(a,b){return a+b;}',
        mode: MODE.SUBMIT
    });

    assert.strictEqual(result.verdict, VERDICT.SERVICE_ERROR);
    const serialized = JSON.stringify(result);
    assert.ok(!serialized.includes('sk-secret'));
    assert.ok(!serialized.includes('internal.judge0.local'));
    assert.ok(!serialized.includes('401'));
});

test('a run that produces no marker line is RUNTIME_ERROR, not ACCEPTED', async () => {
    const provider = {
        name: 'fake',
        async execute() {
            return {
                status: EXEC_STATUS.COMPLETED,
                stdout: 'i printed something else\n',
                stderr: '',
                compileOutput: '',
                message: '',
                timeSec: 0.01,
                memoryKb: 8000
            };
        }
    };
    const result = await service(provider).judge({
        task: TASK,
        language: 'javascript',
        code: 'process.exit(0)',
        mode: MODE.SUBMIT
    });

    assert.strictEqual(result.verdict, VERDICT.RUNTIME_ERROR);
});

test('an unsupported language is rejected without executing anything', async () => {
    for (const lang of ['python', 'cpp', 'java', 'PYTHON', '', null]) {
        const provider = computingProvider(correct);
        const result = await service(provider).judge({
            task: TASK,
            language: lang,
            code: 'whatever',
            mode: MODE.SUBMIT
        });
        assert.notStrictEqual(result.verdict, VERDICT.ACCEPTED);
        assert.strictEqual(provider.calls.length, 0, 'must not reach the execution backend');
    }
});

test('RUN uses the visible samples and shows their expected output', async () => {
    const provider = computingProvider(correct);
    const result = await service(provider).judge({
        task: TASK,
        language: 'javascript',
        code: 'function add(a,b){return a+b;}',
        mode: MODE.RUN
    });

    assert.strictEqual(result.verdict, VERDICT.ACCEPTED);
    assert.strictEqual(result.totalCount, 2, 'run uses the 2 visible tests');
    assert.strictEqual(result.tests.length, 2);
    assert.strictEqual(result.tests[0].input, '[1,2]');
    assert.strictEqual(result.tests[0].expectedOutput, '3');
    assert.strictEqual(result.tests[0].actualOutput, '3');
});

test('SUBMIT never returns hidden inputs or expected outputs', async () => {
    const provider = computingProvider(wrong);
    const result = await service(provider).judge({
        task: TASK,
        language: 'javascript',
        code: 'function add(){return 0;}',
        mode: MODE.SUBMIT
    });

    assert.strictEqual(result.tests, undefined, 'no per-test detail on submit');

    const serialized = JSON.stringify(result);
    for (const secret of ['[10,5]', '[-1,1]', '15', 'expectedOutput']) {
        assert.ok(!serialized.includes(secret), `submit payload must not contain ${secret}`);
    }
});

test('the sandbox payload contains inputs but never expected outputs', async () => {
    const provider = computingProvider(correct);
    await service(provider).judge({
        task: TASK,
        language: 'javascript',
        code: 'function add(a,b){return a+b;}',
        mode: MODE.SUBMIT
    });

    const stdin = provider.calls[0].stdin;
    const payload = JSON.parse(stdin);
    assert.deepStrictEqual(payload.tests, [[10, 5], [0, 0], [-1, 1]]);
    assert.deepStrictEqual(Object.keys(payload).sort(), ['marker', 'tests']);
    assert.ok(!stdin.includes('expectedOutput'));

    // The generated program embeds player code but no answers.
    assert.ok(!provider.calls[0].source.includes('expectedOutput'));
});

test('empty, oversized and non-executable submissions are rejected before execution', async () => {
    const provider = computingProvider(correct);
    const judge = service(provider);

    const empty = await judge.judge({ task: TASK, language: 'javascript', code: '   ', mode: MODE.SUBMIT });
    assert.strictEqual(empty.verdict, VERDICT.INVALID_REQUEST);

    const huge = await judge.judge({
        task: TASK,
        language: 'javascript',
        code: 'x'.repeat(100000),
        mode: MODE.SUBMIT
    });
    assert.strictEqual(huge.verdict, VERDICT.INVALID_REQUEST);

    const noTests = await judge.judge({
        task: { id: 'sql_1', type: undefined, testCases: [] },
        language: 'javascript',
        code: 'SELECT 1',
        mode: MODE.SUBMIT
    });
    assert.strictEqual(noTests.verdict, VERDICT.INVALID_REQUEST);

    assert.strictEqual(provider.calls.length, 0);
});

test('malformed authored test data fails closed as SERVICE_ERROR', async () => {
    const provider = computingProvider(correct);
    const result = await service(provider).judge({
        task: {
            ...TASK,
            testCases: [{ input: '[1,2', expectedOutput: '3', hidden: true }]
        },
        language: 'javascript',
        code: 'function add(a,b){return a+b;}',
        mode: MODE.SUBMIT
    });

    assert.strictEqual(result.verdict, VERDICT.SERVICE_ERROR);
    assert.strictEqual(provider.calls.length, 0);
});

test('getImposterExpectedOutputs executes imposterExpectedFix and caches output array', async () => {
    const imposterTask = {
        ...TASK,
        imposterExpectedFix: { javascript: 'function add() { return 0; }' }
    };
    const provider = computingProvider(([a, b], i) => ({ i, ok: true, v: 0 }));
    const s = service(provider);

    const outputs = await s.getImposterExpectedOutputs({ task: imposterTask, language: 'javascript' });
    assert.strictEqual(outputs.length, 3);
    assert.deepStrictEqual(outputs, [0, 0, 0]);
    assert.deepStrictEqual(imposterTask._imposterOutputs.javascript, [0, 0, 0]);

    // Second call reads from cache without extra provider execution
    const cached = await s.getImposterExpectedOutputs({ task: imposterTask, language: 'javascript' });
    assert.deepStrictEqual(cached, [0, 0, 0]);
    assert.strictEqual(provider.calls.length, 1);
});
