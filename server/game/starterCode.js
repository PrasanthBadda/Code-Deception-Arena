'use strict';

/**
 * Starter code — the only code a player's editor is ever seeded with.
 *
 * The bank stores three different bodies of code per problem and they are not
 * interchangeable:
 *
 *   starterCode          template the player starts from. Signature + a TODO.
 *   buggyCode            a near-complete implementation with one seeded bug.
 *                        Author/verification material (scripts/verify-problem-testcases.js
 *                        runs it to prove the tests catch the bug). NOT for players:
 *                        it is one edit away from the answer.
 *   expectedFix          the reference solution. Never leaves the server.
 *   imposterExpectedFix  the reference sabotage. Never leaves the server.
 *
 * Before this module existed, `currentCode` was initialised from `buggyCode`,
 * which is why every problem opened with an almost finished implementation.
 *
 * Resolution order for a language:
 *   1. task.starterCode[language]              authored template (wins)
 *   2. a template derived from functionName + resolveParameters()
 *   3. a comment-only placeholder for languages we have no template for
 *
 * LEGACY PROBLEMS (SQL mode, meeting crises) have no execution metadata and no
 * function signature; their whole mechanic is editing a supplied broken snippet.
 * buildInitialCode() detects that and keeps the old buggyCode seeding for them,
 * so those modes are untouched.
 */

const { isExecutable, resolveParameters } = require('../judge/problemSpec');
const { isValidFunctionName } = require('../judge/harness/javascript');

const TODO = 'Write your solution here';

/** Per-language template builders. Only languages we can render sensibly. */
const TEMPLATES = {
    javascript: (name, params) => `function ${name}(${params.join(', ')}) {\n    // ${TODO}\n}`,
    python: (name, params) => `def ${name}(${params.join(', ')}):\n    # ${TODO}\n    pass`
};

/** `{ javascript: "..." }` regardless of whether a bare string was authored. */
function normalizeCodeMap(value) {
    if (value && typeof value === 'object') return value;
    if (typeof value === 'string') return { javascript: value };
    return {};
}

/** Languages this task should have an editor buffer for. */
function languageKeys(task) {
    const keys = new Set();

    for (const source of [task?.starterCode, task?.buggyCode]) {
        Object.keys(normalizeCodeMap(source)).forEach((key) => keys.add(String(key).toLowerCase()));
    }
    if (Array.isArray(task?.executableLanguages)) {
        task.executableLanguages.forEach((lang) => keys.add(String(lang).toLowerCase()));
    }
    if (keys.size === 0) keys.add('javascript');

    return [...keys];
}

/**
 * The template for one language. Never returns solution or buggy code.
 *
 * @returns {string}
 */
function resolveStarterCode(task, language) {
    const lang = String(language || 'javascript').toLowerCase();

    const authored = normalizeCodeMap(task?.starterCode)[lang];
    if (typeof authored === 'string' && authored.trim() !== '') return authored;

    const name = isValidFunctionName(task?.functionName) ? task.functionName : null;
    if (!name) return `// ${TODO}`;

    const params = resolveParameters(task).map((p) => p.name);
    const build = TEMPLATES[lang];
    if (build) return build(name, params);

    // A language we have no template for (cpp, java). These are not executable,
    // so a placeholder is honest rather than a broken skeleton.
    return `// ${TODO}: implement ${name}(${params.join(', ')})`;
}

/**
 * The `currentCode` map a fresh task instance starts with.
 *
 * Executable (function) problems start from starter templates.
 * Legacy problems keep the historical buggyCode seeding.
 */
function buildInitialCode(task) {
    if (!isExecutable(task)) {
        const legacy = task?.buggyCode;
        if (legacy && typeof legacy === 'object') return { ...legacy };
        return { javascript: typeof legacy === 'string' ? legacy : '' };
    }

    const code = {};
    for (const lang of languageKeys(task)) code[lang] = resolveStarterCode(task, lang);
    return code;
}

module.exports = { resolveStarterCode, buildInitialCode, languageKeys };
