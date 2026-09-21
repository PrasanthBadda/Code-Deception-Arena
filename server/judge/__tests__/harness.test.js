'use strict';

const test = require('node:test');
const assert = require('node:assert');

const harness = require('../harness/javascript');

const MARKER = 'CDA_RESULT_deadbeef::';

test('buildSource embeds the player code and calls the required function', () => {
    const source = harness.buildSource({
        userCode: 'function twoSum(a, b) { return [0, 1]; }',
        functionName: 'twoSum'
    });

    assert.ok(source.includes('function twoSum(a, b) { return [0, 1]; }'));
    assert.ok(source.includes('__fn = twoSum;'));
    // Results are written straight to fd 1 so console.log cannot be hijacked.
    assert.ok(source.includes("__fs.writeSync(1, '\\n' + __payload.marker"));
});

test('buildSource never inlines test data', () => {
    const source = harness.buildSource({ userCode: '', functionName: 'noop' });
    assert.ok(source.includes('__fs.readFileSync(0'), 'tests must arrive on stdin');
});

test('buildSource rejects unsafe function names', () => {
    for (const bad of ['two sum', 'twoSum()', 'a;process.exit(0)', 'return', '', null, '1abc']) {
        assert.throws(() => harness.buildSource({ userCode: '', functionName: bad }), /Invalid harness/);
    }
});

test('buildStdin carries inputs and marker but no expected outputs', () => {
    const stdin = harness.buildStdin({ tests: [[1, 2]], marker: MARKER });
    const parsed = JSON.parse(stdin);

    assert.deepStrictEqual(parsed.tests, [[1, 2]]);
    assert.strictEqual(parsed.marker, MARKER);
    assert.deepStrictEqual(Object.keys(parsed).sort(), ['marker', 'tests']);
    assert.ok(!stdin.includes('expected'));
});

test('parseOutput extracts the marker line and separates player output', () => {
    const stdout = `debugging line\n${MARKER}[{"i":0,"ok":true,"v":"6"}]\n`;
    const { results, playerOutput } = harness.parseOutput({ stdout, marker: MARKER });

    assert.deepStrictEqual(results, [{ i: 0, ok: true, v: '6' }]);
    assert.strictEqual(playerOutput, 'debugging line');
});

test('parseOutput ignores player output that mimics a result shape', () => {
    const stdout = '[{"i":0,"ok":true,"v":"999"}]\n';
    const { results } = harness.parseOutput({ stdout, marker: MARKER });
    assert.strictEqual(results, null, 'only marker-prefixed lines count');
});

test('parseOutput returns null when there is no result line', () => {
    assert.strictEqual(harness.parseOutput({ stdout: '', marker: MARKER }).results, null);
    assert.strictEqual(harness.parseOutput({ stdout: 'nope', marker: MARKER }).results, null);
});

test('parseOutput takes the last valid marker line', () => {
    const stdout = `${MARKER}[{"i":0,"ok":true,"v":"1"}]\n${MARKER}[{"i":0,"ok":true,"v":"2"}]\n`;
    const { results } = harness.parseOutput({ stdout, marker: MARKER });
    assert.strictEqual(results[0].v, '2');
});
