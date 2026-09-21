'use strict';

const test = require('node:test');
const assert = require('node:assert');

const { toClientRoom, toClientTask } = require('../../game/roomView');

const TASK = {
    id: 'electrical_two_sum_0',
    roomId: 'electrical',
    title: 'Two Sum',
    description: 'Find two indices',
    buggyCode: { javascript: 'function twoSum(){}' },
    expectedFix: { javascript: 'CANONICAL_SOLUTION_SECRET' },
    imposterExpectedFix: { javascript: 'IMPOSTER_SOLUTION_SECRET' },
    imposterObjective: 'Always return empty',
    crewmateObjective: 'Fix it',
    currentCode: { javascript: 'function twoSum(){}' },
    lockedBy: null,
    completed: false,
    isCorrupted: false,
    type: 'function',
    functionName: 'twoSum',
    executableLanguages: ['javascript'],
    testCases: [
        { input: '[[2,7,11,15],9]', expectedOutput: '[0,1]', hidden: false },
        { input: '[[3,3],6]', expectedOutput: 'HIDDEN_EXPECTED_SECRET', hidden: true }
    ]
};

test('the client view strips canonical solutions and hidden test data', () => {
    const view = toClientTask(TASK);
    const serialized = JSON.stringify(view);

    assert.strictEqual(view.expectedFix, undefined);
    assert.strictEqual(view.imposterExpectedFix, undefined);
    assert.strictEqual(view.testCases, undefined);

    assert.ok(!serialized.includes('CANONICAL_SOLUTION_SECRET'));
    assert.ok(!serialized.includes('IMPOSTER_SOLUTION_SECRET'));
    assert.ok(!serialized.includes('HIDDEN_EXPECTED_SECRET'));
    assert.ok(!serialized.includes('[[3,3],6]'), 'hidden inputs must not ship either');
});

test('the client view keeps everything the UI needs', () => {
    const view = toClientTask(TASK);

    assert.strictEqual(view.id, TASK.id);
    assert.strictEqual(view.title, TASK.title);
    assert.strictEqual(view.imposterObjective, TASK.imposterObjective);
    assert.deepStrictEqual(view.currentCode, TASK.currentCode);
    assert.strictEqual(view.completed, false);
});

test('the client view advertises execution support and visible samples', () => {
    const view = toClientTask(TASK);

    assert.strictEqual(view.execution.supported, true);
    assert.strictEqual(view.execution.functionName, 'twoSum');
    assert.deepStrictEqual(view.execution.languages, ['javascript']);
    assert.strictEqual(view.execution.hiddenTestCount, 1);
    assert.strictEqual(view.execution.sampleTests.length, 1);
    assert.strictEqual(view.execution.sampleTests[0].input, '[[2,7,11,15],9]');
    assert.strictEqual(view.execution.sampleTests[0].expectedOutput, '[0,1]');
    assert.ok(Array.isArray(view.execution.sampleTests[0].args));
    assert.ok(view.execution.sampleTests[0].expected);
});

test('a task without test cases reports execution as unsupported', () => {
    const view = toClientTask({ id: 'sql_1', title: 'Query', expectedFix: 'SECRET' });

    assert.strictEqual(view.execution.supported, false);
    assert.deepStrictEqual(view.execution.sampleTests, []);
    assert.strictEqual(view.expectedFix, undefined);
});

test('the room view sanitizes every task and the meeting crisis', () => {
    const room = {
        id: 'ABC12',
        players: [{ id: 's1', username: 'a', role: 'imposter' }],
        tasks: [TASK, { ...TASK, id: 'other' }],
        meetingCrisis: {
            task: { title: 'Crisis', description: 'fix', expectedFix: 'CRISIS_ANSWER_SECRET' },
            code: '// here',
            solved: false
        }
    };

    const serialized = JSON.stringify(toClientRoom(room));

    assert.ok(!serialized.includes('CANONICAL_SOLUTION_SECRET'));
    assert.ok(!serialized.includes('HIDDEN_EXPECTED_SECRET'));
    assert.ok(!serialized.includes('CRISIS_ANSWER_SECRET'));
    assert.ok(serialized.includes('Crisis'), 'crisis title still reaches the client');
});

test('sanitizing does not mutate the server-side room', () => {
    const room = { id: 'ABC12', tasks: [TASK] };
    toClientRoom(room);

    assert.ok(room.tasks[0].testCases, 'server keeps its test cases');
    assert.ok(room.tasks[0].expectedFix, 'server keeps its canonical solution');
});
