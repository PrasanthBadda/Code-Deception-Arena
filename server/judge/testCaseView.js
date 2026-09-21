'use strict';

/**
 * Test case presentation.
 *
 * Execution and display are two separate representations of the same test, and
 * this module owns only the second one:
 *
 *   EXECUTION  testCases[].input — a JSON string of the argument array, e.g.
 *              "[[-1,0,3,5,9,12],9]". parseTestInput() hands it to the sandbox
 *              exactly as authored. Nothing here rewrites it.
 *
 *   DISPLAY    one labelled entry per function parameter:
 *              nums   number[]  [-1, 0, 3, 5, 9, 12]
 *              target number    9
 *              returns number   4
 *
 * The formatted view is derived from the same data, never sent to Judge0, and
 * never used to decide correctness. Both forms travel together in a RUN result
 * so the raw strings stay available to anything that needs to parse them.
 *
 * SECRECY: this module formats whatever it is handed. Call it with visible
 * samples only. `formatSampleTests` enforces that itself by going through
 * getVisibleTests(); the lower-level helpers do not, because judgeService needs
 * them for the tests it has already selected.
 */

const { parseTestInput, getVisibleTests, resolveParameters, getReturnType } = require('./problemSpec');

/** Cap on any single rendered value, so one huge input cannot wreck the layout. */
const MAX_DISPLAY_CHARS = 400;
const MAX_DEPTH = 8;

function clamp(text) {
    if (typeof text !== 'string') return '';
    return text.length <= MAX_DISPLAY_CHARS ? text : `${text.slice(0, MAX_DISPLAY_CHARS)}…`;
}

/**
 * Human-readable type label for a JSON value.
 * Arrays report their element type when it is uniform: `number[]`, `string[]`.
 */
function typeOf(value) {
    if (value === null) return 'null';
    if (value === undefined) return 'undefined';

    if (Array.isArray(value)) {
        const kinds = new Set(
            value.map((item) => {
                if (Array.isArray(item)) return 'array';
                if (item === null) return 'null';
                return typeof item;
            })
        );
        if (kinds.size === 1) {
            const [kind] = [...kinds];
            return kind === 'array' ? 'array[]' : `${kind}[]`;
        }
        return 'array';
    }

    const kind = typeof value;
    if (kind === 'object') return 'object';
    return kind; // number | string | boolean | bigint
}

/**
 * Readable rendering of a JSON value.
 * Differs from JSON.stringify only in spacing, which is the whole point: an
 * array reads as `[-1, 0, 3, 5, 9, 12]` rather than `[-1,0,3,5,9,12]`.
 * Strings stay quoted so `"9"` is visibly not `9`.
 */
function formatValue(value, depth = 0) {
    if (depth > MAX_DEPTH) return '…';

    if (value === undefined) return 'undefined';
    if (value === null) return 'null';

    const kind = typeof value;
    if (kind === 'string') return JSON.stringify(value);
    if (kind === 'number' || kind === 'boolean' || kind === 'bigint') return String(value);

    if (Array.isArray(value)) {
        if (value.length === 0) return '[]';
        return `[${value.map((item) => formatValue(item, depth + 1)).join(', ')}]`;
    }

    if (kind === 'object') {
        const keys = Object.keys(value);
        if (keys.length === 0) return '{}';
        return `{ ${keys.map((key) => `${key}: ${formatValue(value[key], depth + 1)}`).join(', ')} }`;
    }

    return String(value);
}

/**
 * Format an authored `expectedOutput` string (JSON) for display.
 * Non-JSON authored values are shown as-is rather than being hidden.
 */
function formatExpectedOutput(expectedOutput, declaredType = null) {
    const raw = typeof expectedOutput === 'string' ? expectedOutput : String(expectedOutput ?? '');

    try {
        const parsed = JSON.parse(raw.trim());
        return { type: declaredType || typeOf(parsed), value: clamp(formatValue(parsed)) };
    } catch (err) {
        return { type: declaredType || 'text', value: clamp(raw) };
    }
}

/**
 * Format the canonical string the harness produced for an actual return value.
 * The canonical form is JSON for every value a solution can legitimately
 * return; anything else (e.g. `undefined`) falls through as text.
 */
function formatActualOutput(canonical) {
    if (canonical === null || canonical === undefined) return null;
    const raw = String(canonical);

    try {
        const parsed = JSON.parse(raw);
        return { type: typeOf(parsed), value: clamp(formatValue(parsed)) };
    } catch (err) {
        return { type: 'text', value: clamp(raw) };
    }
}

/**
 * Build the display view of one test case.
 *
 * The raw `input` / `expectedOutput` are carried through untouched so callers
 * keep a machine-readable copy; `args` / `expected` are the readable form.
 *
 * @param {object} params
 * @param {object} params.test        authored test case
 * @param {Array}  params.parameters  from resolveParameters()
 * @param {number} params.index
 * @param {string} [params.returnType]
 */
function formatTestCase({ test, parameters = [], index = 0, returnType = null }) {
    const parsed = parseTestInput(test?.input);
    const args = parsed.ok ? parsed.args : [];

    const view = {
        index,
        // Machine-readable, exactly as authored.
        input: typeof test?.input === 'string' ? test.input : JSON.stringify(test?.input ?? null),
        expectedOutput: typeof test?.expectedOutput === 'string' ? test.expectedOutput : String(test?.expectedOutput ?? ''),
        // Human-readable.
        args: args.map((value, i) => {
            const meta = parameters[i] || {};
            return {
                name: meta.name || `arg${i + 1}`,
                type: meta.type || typeOf(value),
                value: clamp(formatValue(value))
            };
        }),
        expected: formatExpectedOutput(test?.expectedOutput, returnType)
    };

    // Surfaced rather than swallowed: a content bug should be visible to whoever
    // is authoring the bank. Execution fails closed on the same condition.
    if (!parsed.ok) view.malformed = true;

    return view;
}

/**
 * Display views of a problem's VISIBLE sample tests.
 * Hidden tests are excluded here by construction — this is the only function the
 * room broadcast uses, so a hidden test cannot reach a browser through it.
 */
function formatSampleTests(task) {
    const parameters = resolveParameters(task);
    const returnType = getReturnType(task);
    return getVisibleTests(task).map((test, index) =>
        formatTestCase({ test, parameters, index, returnType })
    );
}

module.exports = {
    typeOf,
    formatValue,
    formatExpectedOutput,
    formatActualOutput,
    formatTestCase,
    formatSampleTests
};
