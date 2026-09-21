'use strict';

const test = require('node:test');
const assert = require('node:assert');

const { canonicalize, normalizeRawOutput, matchesExpected } = require('../outputCompare');

test('canonicalize gives primitives a stable form', () => {
    assert.strictEqual(canonicalize(10), '10');
    assert.strictEqual(canonicalize(-0), '0');
    assert.strictEqual(canonicalize(0), '0');
    assert.strictEqual(canonicalize(NaN), 'NaN');
    assert.strictEqual(canonicalize(Infinity), 'Infinity');
    assert.strictEqual(canonicalize(true), 'true');
    assert.strictEqual(canonicalize(null), 'null');
    assert.strictEqual(canonicalize(undefined), 'undefined');
    assert.strictEqual(canonicalize('abc'), '"abc"');
});

test('canonicalize does not conflate a numeric string with a number', () => {
    assert.notStrictEqual(canonicalize('10'), canonicalize(10));
});

test('canonicalize sorts object keys so key order never matters', () => {
    assert.strictEqual(canonicalize({ b: 1, a: 2 }), canonicalize({ a: 2, b: 1 }));
});

test('canonicalize keeps array order significant', () => {
    assert.notStrictEqual(canonicalize([1, 2]), canonicalize([2, 1]));
});

test('canonicalize handles nesting', () => {
    assert.strictEqual(canonicalize([{ y: [1, 2], x: 'a' }]), '[{"x":"a","y":[1,2]}]');
});

test('normalizeRawOutput unifies line endings and trims edges only', () => {
    assert.strictEqual(normalizeRawOutput('a\r\nb  \n'), 'a\nb');
    assert.strictEqual(normalizeRawOutput('  hello  world  '), 'hello  world');
});

test('normalizeRawOutput does not change case', () => {
    assert.notStrictEqual(normalizeRawOutput('TRUE'), normalizeRawOutput('true'));
});

test('matchesExpected compares JSON expected values structurally', () => {
    assert.ok(matchesExpected(canonicalize([0, 1]), '[0,1]'));
    assert.ok(matchesExpected(canonicalize([0, 1]), ' [0, 1] '));
    assert.ok(!matchesExpected(canonicalize([1, 0]), '[0,1]'));
    assert.ok(matchesExpected(canonicalize(6), '6'));
    assert.ok(!matchesExpected(canonicalize(6), '7'));
    assert.ok(matchesExpected(canonicalize(true), 'true'));
    assert.ok(!matchesExpected(canonicalize('true'), 'true'));
    assert.ok(matchesExpected(canonicalize([]), '[]'));
});

test('matchesExpected accepts equivalent results from different implementations', () => {
    // A hash-map solution and a brute-force solution both returning [1, 2].
    const fromHashMap = canonicalize([1, 2]);
    const fromBruteForce = canonicalize([1, 2].map((n) => n));
    assert.strictEqual(fromHashMap, fromBruteForce);
    assert.ok(matchesExpected(fromBruteForce, '[1,2]'));
});

test('matchesExpected falls back to text comparison for non-JSON expectations', () => {
    assert.ok(matchesExpected('some plain text', 'some plain text'));
    assert.ok(!matchesExpected('some plain text', 'other text'));
});
