'use strict';

/**
 * Client-facing projection of a room.
 *
 * The server broadcasts the whole room object on every change. Anything present
 * on that object is visible in the browser devtools of every player, so judging
 * data has to be removed before it leaves the process.
 *
 * Stripped here:
 *   - task.testCases           hidden inputs and expected outputs
 *   - task.expectedFix         canonical solution
 *   - task.imposterExpectedFix canonical sabotage solution
 *   - task.buggyCode           near-complete implementation (one edit from the
 *                              answer). The editor is seeded from starterCode
 *                              via task.currentCode, so the client has no use
 *                              for it and shipping it would undo that.
 *   - task.starterCode         already baked into task.currentCode
 *   - meetingCrisis.task.expectedFix   crisis answer
 *
 * Replaced with a safe summary:
 *   - task.execution = { supported, functionName, signature, parameters,
 *                        returnType, languages, hiddenTestCount, sampleTests }
 *     sampleTests are the tests explicitly marked visible in the bank, in the
 *     display form built by judge/testCaseView (labelled per parameter). They
 *     are meant to be shown to the player. Hidden tests cannot reach this list:
 *     formatSampleTests() reads getVisibleTests() only.
 *
 * NOT addressed here (pre-existing, tracked separately): player `role` is still
 * broadcast to everyone. Fixing that needs per-socket projection rather than one
 * shared payload, which is a bigger change than this slice.
 */

const {
    getExecutionSpec,
    getVisibleTests,
    getHiddenTests,
    resolveParameters,
    buildFunctionSignature,
    getReturnType
} = require('../judge/problemSpec');
const { formatSampleTests } = require('../judge/testCaseView');

function toClientTask(task) {
    if (!task || typeof task !== 'object') return task;

    const view = { ...task };

    delete view.expectedFix;
    delete view.imposterExpectedFix;
    delete view._imposterOutputs;
    delete view.testCases;
    delete view.buggyCode;
    delete view.starterCode;

    const spec = getExecutionSpec(task);

    if (spec) {
        view.execution = {
            supported: true,
            type: spec.type,
            functionName: spec.functionName,
            signature: buildFunctionSignature(task),
            parameters: resolveParameters(task),
            returnType: getReturnType(task),
            languages: spec.languages,
            hiddenTestCount: getHiddenTests(task).length,
            sampleTestCount: getVisibleTests(task).length,
            sampleTests: formatSampleTests(task)
        };
    } else {
        view.execution = { supported: false, languages: [], sampleTests: [], hiddenTestCount: 0 };
    }

    return view;
}

function toClientMeetingCrisis(crisis) {
    if (!crisis || typeof crisis !== 'object') return crisis;

    const view = { ...crisis };
    if (view.task && typeof view.task === 'object') {
        view.task = { ...view.task };
        delete view.task.expectedFix;
        delete view.task.testCases;
    }
    return view;
}

/** Build the payload for a `room_update` broadcast. */
function toClientRoom(room) {
    if (!room || typeof room !== 'object') return room;

    const view = { ...room };

    if (Array.isArray(room.tasks)) view.tasks = room.tasks.map(toClientTask);
    if (room.meetingCrisis) view.meetingCrisis = toClientMeetingCrisis(room.meetingCrisis);

    return view;
}

module.exports = { toClientRoom, toClientTask };
