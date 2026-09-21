'use strict';

/**
 * Output comparison.
 *
 * We judge *results*, never source code. Two different implementations that
 * return the same value must both be accepted.
 *
 * Values are compared through a canonical string form:
 *   - object keys are sorted, so key order never matters
 *   - numbers get a stable representation (-0 -> "0", NaN/Infinity spelled out)
 *   - strings are quoted, so the string "10" never equals the number 10
 *
 * IMPORTANT: `canonicalize` here must stay behaviourally identical to the
 * `__canon` function injected into the execution harness
 * (server/judge/harness/javascript.js). The harness produces the canonical form
 * for the *actual* value inside the sandbox; this module produces it for the
 * *expected* value on the server. scripts/verify-problem-testcases.js checks
 * that the two agree for every problem in the bank.
 */

const MAX_DEPTH = 100;

function canonicalize(value, depth = 0) {
    if (depth > MAX_DEPTH) return '"[MaxDepthExceeded]"';

    if (value === undefined) return 'undefined';
    if (value === null) return 'null';

    const type = typeof value;

    if (type === 'number') {
        if (Number.isNaN(value)) return 'NaN';
        if (value === Infinity) return 'Infinity';
        if (value === -Infinity) return '-Infinity';
        if (value === 0) return '0'; // normalizes -0
        return String(value);
    }

    if (type === 'boolean') return value ? 'true' : 'false';
    if (type === 'string') return JSON.stringify(value);
    if (type === 'bigint') return String(value);
    if (type === 'function') return '"[Function]"';

    if (Array.isArray(value)) {
        const parts = [];
        for (let i = 0; i < value.length; i++) parts.push(canonicalize(value[i], depth + 1));
        return '[' + parts.join(',') + ']';
    }

    if (type === 'object') {
        const keys = Object.keys(value).sort();
        const parts = [];
        for (const key of keys) {
            parts.push(JSON.stringify(key) + ':' + canonicalize(value[key], depth + 1));
        }
        return '{' + parts.join(',') + '}';
    }

    return JSON.stringify(String(value));
}

/**
 * Whitespace normalization for free-form (non-JSON) output:
 * unify line endings, drop trailing whitespace on each line, trim the ends.
 * Deliberately does NOT change case or collapse interior whitespace.
 */
function normalizeRawOutput(text) {
    if (typeof text !== 'string') return '';
    return text
        .replace(/\r\n?/g, '\n')
        .split('\n')
        .map((line) => line.replace(/[ \t]+$/g, ''))
        .join('\n')
        .trim();
}

/**
 * Canonical form of an authored `expectedOutput` string.
 * Test data stores expected values as JSON ("10", "[0,1]", "true", "\"abc\"").
 * If the value is not valid JSON we fall back to normalized text comparison.
 */
function canonicalizeExpected(expectedOutput) {
    const raw = typeof expectedOutput === 'string' ? expectedOutput : String(expectedOutput ?? '');
    const trimmed = raw.trim();

    try {
        return { kind: 'json', canonical: canonicalize(JSON.parse(trimmed)) };
    } catch (err) {
        return { kind: 'text', canonical: normalizeRawOutput(raw) };
    }
}

/**
 * Compare an actual canonical value (produced by the harness) against an
 * authored expected output.
 */
function matchesExpected(actualCanonical, expectedOutput) {
    const expected = canonicalizeExpected(expectedOutput);

    if (expected.kind === 'json') {
        return actualCanonical === expected.canonical;
    }

    // Text mode: compare loosely on whitespace only.
    return normalizeRawOutput(actualCanonical) === expected.canonical;
}

module.exports = {
    canonicalize,
    canonicalizeExpected,
    normalizeRawOutput,
    matchesExpected
};
