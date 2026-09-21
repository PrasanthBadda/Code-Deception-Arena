'use strict';

/**
 * Problem execution and presentation metadata.
 *
 * A problem in the bank becomes *executable* when it carries:
 *   type: "function"
 *   functionName: "twoSum"
 *   executableLanguages: ["javascript"]
 *   testCases: [{ input: "[[2,7,11,15],9]", expectedOutput: "[0,1]", hidden: false }]
 *
 * `input` is a JSON array of the arguments to pass. `expectedOutput` is the JSON
 * form of the expected return value. That wire format is what the sandbox
 * consumes and it is deliberately unchanged — it is the machine-readable side.
 *
 * Two optional fields describe the problem for *humans* without affecting
 * execution:
 *   parameters: [{ name: "nums", type: "number[]" }, { name: "target", type: "number" }]
 *   returns:    { type: "number" }
 *
 * `parameters` is what lets the UI render `nums = [-1, 0, 3, 5, 9, 12]` and
 * `target = 9` instead of the raw `[[-1,0,3,5,9,12],9]`. It is OPTIONAL: when a
 * problem does not declare it, resolveParameters() recovers the names from the
 * authored function signature and falls back to positional `arg1..argN`. A bank
 * of problems written before these fields existed therefore keeps working and
 * does not have to be rewritten.
 *
 * Anything without execution metadata at all (SQL mode, meeting crisis problems)
 * is still handled by the legacy string-match path, so nothing that worked
 * before stops working.
 */

const { isValidFunctionName } = require('./harness/javascript');

/** Languages this slice can actually execute. */
const SUPPORTED_LANGUAGES = ['javascript'];

/**
 * Fields copied from a bank problem onto a live task instance at start_game.
 * Kept in sync with the explicit copy in server/socket/handlers.js — a field
 * missing there never reaches a live task, which is how `parameters` and
 * `starterCode` would silently do nothing.
 */
const EXECUTION_FIELDS = [
    'type',
    'functionName',
    'executableLanguages',
    'testCases',
    'parameters',
    'returns',
    'starterCode'
];

function isSupportedLanguage(language) {
    return SUPPORTED_LANGUAGES.includes(String(language || '').toLowerCase());
}

/**
 * @returns {{type: string, functionName: string, languages: string[], testCases: object[]}|null}
 */
function getExecutionSpec(task) {
    if (!task || task.type !== 'function') return null;
    if (!isValidFunctionName(task.functionName)) return null;

    const testCases = Array.isArray(task.testCases) ? task.testCases : [];
    if (testCases.length === 0) return null;

    const declared = Array.isArray(task.executableLanguages) ? task.executableLanguages : [];
    const languages = declared.map((lang) => String(lang).toLowerCase()).filter(isSupportedLanguage);
    if (languages.length === 0) return null;

    return { type: task.type, functionName: task.functionName, languages, testCases };
}

/** Is this task judged by real execution at all? */
function isExecutable(task) {
    return getExecutionSpec(task) !== null;
}

/** Is this task judged by real execution *in this language*? */
function isExecutableIn(task, language) {
    const spec = getExecutionSpec(task);
    if (!spec) return false;
    return spec.languages.includes(String(language || '').toLowerCase());
}

function getVisibleTests(task) {
    const spec = getExecutionSpec(task);
    if (!spec) return [];
    return spec.testCases.filter((test) => test && test.hidden !== true);
}

/**
 * Tests used for a real submission. Falls back to every test when a problem has
 * no hidden ones, so a partially authored problem can never be trivially passed.
 */
function getHiddenTests(task) {
    const spec = getExecutionSpec(task);
    if (!spec) return [];
    const hidden = spec.testCases.filter((test) => test && test.hidden === true);
    return hidden.length > 0 ? hidden : spec.testCases;
}

/**
 * Parse an authored `input` string into an argument array.
 * A bare non-array JSON value is treated as a single argument.
 */
function parseTestInput(input) {
    if (Array.isArray(input)) return { ok: true, args: input };

    const raw = typeof input === 'string' ? input.trim() : '';
    if (raw === '') return { ok: true, args: [] };

    try {
        const parsed = JSON.parse(raw);
        return { ok: true, args: Array.isArray(parsed) ? parsed : [parsed] };
    } catch (err) {
        return { ok: false, error: `Malformed test input JSON: ${raw.slice(0, 120)}` };
    }
}

// ---------------------------------------------------------------------------
// Function shape: parameter names and the signature shown to the player.
//
// None of this affects execution. It exists so the UI can label arguments.
// ---------------------------------------------------------------------------

/** Highest number of arguments any of this problem's tests passes. */
function widestTestArity(task) {
    const testCases = Array.isArray(task?.testCases) ? task.testCases : [];
    let widest = 0;
    for (const test of testCases) {
        const parsed = parseTestInput(test?.input);
        if (parsed.ok && parsed.args.length > widest) widest = parsed.args.length;
    }
    return widest;
}

/**
 * Recover parameter names from an authored function signature.
 * Handles `function f(a, b)`, `const f = function (a, b)` and `const f = (a, b) =>`.
 *
 * @returns {string[]|null} names, or null when no signature was found
 */
function parseSignatureParams(source, functionName) {
    if (typeof source !== 'string' || source.trim() === '') return null;
    if (!isValidFunctionName(functionName)) return null;

    const name = functionName;
    const patterns = [
        new RegExp(`function\\s+${name}\\s*\\(([^)]*)\\)`),
        new RegExp(`${name}\\s*=\\s*(?:async\\s*)?function\\s*\\*?\\s*\\(([^)]*)\\)`),
        new RegExp(`${name}\\s*=\\s*(?:async\\s*)?\\(([^)]*)\\)\\s*=>`),
        new RegExp(`${name}\\s*=\\s*(?:async\\s*)?([A-Za-z_$][\\w$]*)\\s*=>`)
    ];

    for (const pattern of patterns) {
        const match = source.match(pattern);
        if (!match) continue;

        const inner = match[1].trim();
        if (inner === '') return [];

        return inner
            .split(',')
            // Strip default values and destructuring noise; we only want a label.
            .map((part) => part.trim().split('=')[0].trim().replace(/^\.\.\./, ''))
            .filter((part) => part !== '');
    }

    return null;
}

/**
 * The display parameters for a problem, in call order.
 *
 * Order of preference:
 *   1. an authored `parameters` array (names, and optionally types)
 *   2. names recovered from the authored starterCode / buggyCode signature
 *   3. positional `arg1..argN`
 *
 * The result is always at least as long as the widest test case, so an argument
 * can never be silently dropped from the display by incomplete metadata.
 *
 * @returns {Array<{name: string, type?: string}>}
 */
function resolveParameters(task) {
    const authored = Array.isArray(task?.parameters) ? task.parameters : null;

    let derived = null;
    if (!authored) {
        for (const source of [task?.starterCode, task?.buggyCode]) {
            const js = typeof source === 'string' ? source : source?.javascript;
            const names = parseSignatureParams(js, task?.functionName);
            if (names) {
                derived = names;
                break;
            }
        }
    }

    const arity = widestTestArity(task);
    const declared = authored ? authored.length : (derived ? derived.length : 0);
    const count = Math.max(arity, declared);

    return Array.from({ length: count }, (_, i) => {
        const entry = authored ? authored[i] : null;
        const name =
            (entry && typeof entry.name === 'string' && entry.name.trim() !== '' && entry.name.trim()) ||
            (derived && derived[i]) ||
            `arg${i + 1}`;

        const type = entry && typeof entry.type === 'string' && entry.type.trim() !== '' ? entry.type.trim() : null;
        return type ? { name, type } : { name };
    });
}

/** `search(nums, target)` — for display only, never parsed back. */
function buildFunctionSignature(task) {
    const name = isValidFunctionName(task?.functionName) ? task.functionName : 'solution';
    return `${name}(${resolveParameters(task).map((p) => p.name).join(', ')})`;
}

/** Declared return type, when the problem author supplied one. */
function getReturnType(task) {
    const declared = task?.returns;
    if (declared && typeof declared === 'object' && typeof declared.type === 'string' && declared.type.trim() !== '') {
        return declared.type.trim();
    }
    return null;
}

module.exports = {
    SUPPORTED_LANGUAGES,
    EXECUTION_FIELDS,
    isSupportedLanguage,
    getExecutionSpec,
    isExecutable,
    isExecutableIn,
    getVisibleTests,
    getHiddenTests,
    parseTestInput,
    parseSignatureParams,
    resolveParameters,
    buildFunctionSignature,
    getReturnType,
    widestTestArity
};
