'use strict';

/**
 * JavaScript execution harness.
 *
 * The player writes a plain function (e.g. `function twoSum(nums, target) {...}`).
 * To turn that into a runnable program for Judge0 we wrap it:
 *
 *   [player code]  +  [driver that reads tests from stdin and prints results]
 *
 * Design decisions that matter:
 *
 * 1. Test INPUTS are delivered on stdin, never inlined into the source. Keeps the
 *    generated source identical across runs and keeps the payload out of any code
 *    the player can see.
 * 2. Expected OUTPUTS are never sent to the sandbox at all. The comparison happens
 *    on the server. Even if a player exfiltrates stdin they learn the inputs (which
 *    are shown to them anyway for visible tests) but never the answers.
 * 3. Results are emitted on a line prefixed by a per-submission random marker and
 *    written with `fs.writeSync(1, ...)` so a player overriding `console.log` cannot
 *    intercept or suppress them. The server only parses marker-prefixed lines, so
 *    stray `console.log` output from the player cannot be mistaken for a result.
 *
 * Known limitation (documented, not fixed in this slice): a determined player can
 * read the harness source via `__filename`/stdin and print a forged marker line.
 * That would let them fake a pass. Mitigating this properly requires either running
 * the comparison in a separate trusted process or checking a signed marker; it is
 * out of scope here and is listed in the report's Limitations section.
 */

const VALID_FUNCTION_NAME = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

/** Identifiers we refuse to call, to avoid generating nonsense programs. */
const RESERVED = new Set([
    'if', 'else', 'for', 'while', 'return', 'function', 'var', 'let', 'const',
    'class', 'new', 'delete', 'typeof', 'void', 'null', 'true', 'false', 'this',
    'switch', 'case', 'break', 'continue', 'try', 'catch', 'finally', 'throw',
    'do', 'in', 'of', 'instanceof', 'yield', 'await', 'eval'
]);

function isValidFunctionName(name) {
    return typeof name === 'string' && VALID_FUNCTION_NAME.test(name) && !RESERVED.has(name);
}

/**
 * `__canon` must stay behaviourally identical to `canonicalize` in
 * server/judge/outputCompare.js. Kept as a string because it has to run inside
 * the sandbox, not here.
 */
const CANON_SOURCE = `
    function __canon(v, d) {
        d = d || 0;
        if (d > 100) return '"[MaxDepthExceeded]"';
        if (v === undefined) return 'undefined';
        if (v === null) return 'null';
        var t = typeof v;
        if (t === 'number') {
            if (v !== v) return 'NaN';
            if (v === Infinity) return 'Infinity';
            if (v === -Infinity) return '-Infinity';
            if (v === 0) return '0';
            return String(v);
        }
        if (t === 'boolean') return v ? 'true' : 'false';
        if (t === 'string') return JSON.stringify(v);
        if (t === 'bigint') return String(v);
        if (t === 'function') return '"[Function]"';
        if (Array.isArray(v)) {
            var a = [];
            for (var i = 0; i < v.length; i++) a.push(__canon(v[i], d + 1));
            return '[' + a.join(',') + ']';
        }
        if (t === 'object') {
            var keys = Object.keys(v).sort();
            var o = [];
            for (var k = 0; k < keys.length; k++) {
                o.push(JSON.stringify(keys[k]) + ':' + __canon(v[keys[k]], d + 1));
            }
            return '{' + o.join(',') + '}';
        }
        return JSON.stringify(String(v));
    }`;

/**
 * Build the full program to send to the judge.
 *
 * @param {object}  options
 * @param {string}  options.userCode      player-authored source (untrusted, never run here)
 * @param {string}  options.functionName  entry point to invoke
 * @returns {string} complete Node.js program
 */
function buildSource({ userCode, functionName }) {
    if (!isValidFunctionName(functionName)) {
        throw new Error(`Invalid harness function name: ${String(functionName)}`);
    }

    const code = typeof userCode === 'string' ? userCode : '';

    return `'use strict';
/* ===== Code Deception Arena :: player solution ===== */
${code}
/* ===== Code Deception Arena :: harness ===== */
;(function () {
    var __fs = require('fs');
${CANON_SOURCE}

    var __payload = null;
    try {
        __payload = JSON.parse(__fs.readFileSync(0, 'utf8'));
    } catch (__e) {
        __payload = null;
    }

    if (!__payload || !Array.isArray(__payload.tests) || typeof __payload.marker !== 'string') {
        __fs.writeSync(2, 'CDA_HARNESS_ERROR: missing or invalid test payload\\n');
        process.exit(1);
    }

    var __fn;
    try {
        __fn = ${functionName};
    } catch (__e) {
        __fn = undefined;
    }

    var __results = [];
    for (var __i = 0; __i < __payload.tests.length; __i++) {
        var __t = __payload.tests[__i];
        try {
            if (typeof __fn !== 'function') {
                throw new Error("Function '${functionName}' is not defined. Your solution must define ${functionName}(...).");
            }
            var __args = Array.isArray(__t) ? __t : [__t];
            var __value = __fn.apply(null, __args);
            __results.push({ i: __i, ok: true, v: __canon(__value, 0) });
        } catch (__err) {
            var __msg;
            try {
                __msg = String((__err && __err.message) || __err);
            } catch (__e2) {
                __msg = 'Unknown error';
            }
            __results.push({ i: __i, ok: false, e: __msg.slice(0, 400) });
        }
    }

    __fs.writeSync(1, '\\n' + __payload.marker + JSON.stringify(__results) + '\\n');
})();
`;
}

/**
 * Build the stdin payload. `tests` is an array of argument arrays.
 * Only inputs travel to the sandbox — never expected outputs.
 */
function buildStdin({ tests, marker }) {
    return JSON.stringify({ marker, tests });
}

/**
 * Extract the harness result line from stdout.
 * Only marker-prefixed lines are considered, and we take the last one so that a
 * player echoing earlier text cannot shadow the real result.
 *
 * @returns {{results: Array|null, playerOutput: string}}
 */
function parseOutput({ stdout, marker }) {
    const text = typeof stdout === 'string' ? stdout : '';
    const lines = text.split(/\r?\n/);

    const playerLines = [];
    let results = null;

    for (const line of lines) {
        const idx = line.indexOf(marker);
        if (idx === -1) {
            playerLines.push(line);
            continue;
        }
        const json = line.slice(idx + marker.length);
        try {
            const parsed = JSON.parse(json);
            if (Array.isArray(parsed)) results = parsed;
        } catch (err) {
            // Ignore malformed marker lines; a later valid one may still appear.
        }
    }

    return { results, playerOutput: playerLines.join('\n').trim() };
}

module.exports = {
    buildSource,
    buildStdin,
    parseOutput,
    isValidFunctionName
};
