'use strict';

const test = require('node:test');
const assert = require('node:assert');

const {
    getExecutionSpec,
    isExecutable,
    isExecutableIn,
    getVisibleTests,
    getHiddenTests,
    parseTestInput
} = require('../problemSpec');
const { canonicalizeExpected } = require('../outputCompare');
const { isValidFunctionName } = require('../harness/javascript');

const bank = require('../../../gameState.json');

test('every problem in the bank is executable in JavaScript', () => {
    assert.ok(Array.isArray(bank) && bank.length > 0);

    for (const problem of bank) {
        assert.ok(isExecutable(problem), `${problem.id} should be executable`);
        assert.ok(isExecutableIn(problem, 'javascript'), `${problem.id} should support javascript`);
        assert.ok(isValidFunctionName(problem.functionName), `${problem.id} has a usable entry point`);
    }
});

test('every problem has visible samples and hidden tests', () => {
    for (const problem of bank) {
        assert.ok(getVisibleTests(problem).length >= 1, `${problem.id} needs a sample test`);
        assert.ok(getHiddenTests(problem).length >= 3, `${problem.id} needs hidden tests`);
    }
});

test('hidden tests are a strict superset of nothing visible', () => {
    for (const problem of bank) {
        const visible = getVisibleTests(problem);
        const hidden = getHiddenTests(problem);
        for (const test of hidden) {
            assert.notStrictEqual(test.hidden, false, `${problem.id} leaked a visible test into hidden`);
        }
        assert.strictEqual(visible.length + hidden.length, problem.testCases.length);
    }
});

test('every authored test input and expected output parses', () => {
    for (const problem of bank) {
        for (const [i, test] of problem.testCases.entries()) {
            const parsed = parseTestInput(test.input);
            assert.ok(parsed.ok, `${problem.id} test ${i}: ${parsed.error}`);
            assert.ok(Array.isArray(parsed.args));

            const expected = canonicalizeExpected(test.expectedOutput);
            assert.strictEqual(
                expected.kind,
                'json',
                `${problem.id} test ${i}: expectedOutput must be JSON, got ${test.expectedOutput}`
            );
        }
    }
});

test('the function name matches the signature in the buggy JavaScript source', () => {
    for (const problem of bank) {
        const source = problem.buggyCode.javascript;
        assert.ok(
            source.includes(`function ${problem.functionName}`) ||
                source.includes(`${problem.functionName} =`),
            `${problem.id}: buggyCode does not define ${problem.functionName}`
        );
    }
});

test('the argument count matches the declared function signature', () => {
    for (const problem of bank) {
        const match = problem.buggyCode.javascript.match(
            new RegExp(`function\\s+${problem.functionName}\\s*\\(([^)]*)\\)`)
        );
        if (!match) continue;

        const arity = match[1].trim() === '' ? 0 : match[1].split(',').length;
        for (const [i, test] of problem.testCases.entries()) {
            const { args } = parseTestInput(test.input);
            assert.strictEqual(
                args.length,
                arity,
                `${problem.id} test ${i}: passes ${args.length} args to a ${arity}-arg function`
            );
        }
    }
});

test('getExecutionSpec rejects incomplete metadata', () => {
    assert.strictEqual(getExecutionSpec(null), null);
    assert.strictEqual(getExecutionSpec({ type: 'function' }), null);
    assert.strictEqual(getExecutionSpec({ type: 'function', functionName: 'f' }), null);
    assert.strictEqual(
        getExecutionSpec({ type: 'function', functionName: 'f', testCases: [{}] }),
        null,
        'no declared language'
    );
    assert.strictEqual(
        getExecutionSpec({
            type: 'function',
            functionName: 'f',
            testCases: [{}],
            executableLanguages: ['python']
        }),
        null,
        'python is not executable yet'
    );
});

test('getHiddenTests falls back to all tests when none are marked hidden', () => {
    const task = {
        type: 'function',
        functionName: 'f',
        executableLanguages: ['javascript'],
        testCases: [{ input: '[1]', expectedOutput: '1' }]
    };
    assert.strictEqual(getHiddenTests(task).length, 1);
});

test('parseTestInput wraps a bare value as a single argument', () => {
    assert.deepStrictEqual(parseTestInput('5').args, [5]);
    assert.deepStrictEqual(parseTestInput('[1,2]').args, [1, 2]);
    assert.deepStrictEqual(parseTestInput('').args, []);
    assert.strictEqual(parseTestInput('[1,').ok, false);
});
