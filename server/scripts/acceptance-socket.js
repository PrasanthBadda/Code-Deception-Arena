'use strict';

/**
 * TEST 10 — end-to-end acceptance through the real socket handlers.
 *
 *   npm run judge:acceptance:socket
 *
 * Boots the real server as a child process, connects two real socket.io clients,
 * plays through lock -> edit -> submit, and asserts:
 *
 *   - a correct submission marks the task completed SERVER SIDE
 *   - a wrong submission from a crewmate changes nothing
 *   - an imposter submitting wrong-but-running code corrupts the task
 *   - an imposter submitting a correct solution corrupts nothing
 *   - run_code never mutates game state
 *   - room_update payloads carry no testCases / expectedFix / imposterExpectedFix
 *   - a client cannot complete a task it does not hold the lock on
 *   - a client-supplied verdict or language is ignored
 *
 * socket.io-client is not a server dependency, so it is resolved from the client
 * workspace. Run `npm install` in ../client first.
 */

const path = require('path');
const { spawn } = require('child_process');

const CLIENT_MODULES = path.join(__dirname, '..', '..', 'client', 'node_modules');

let io;
try {
    io = require(path.join(CLIENT_MODULES, 'socket.io-client')).io;
} catch (err) {
    console.error('socket.io-client not found. Run `npm install` in the client workspace first.');
    process.exit(1);
}

const PORT = Number(process.env.ACCEPTANCE_PORT || 10777);
const URL = `http://127.0.0.1:${PORT}`;

let passed = 0;
let failed = 0;

function report(name, ok, detail) {
    if (ok) passed++;
    else failed++;
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  — ${detail}` : ''}`);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Resolve on the next occurrence of `event`, or reject after `ms`. */
function once(socket, event, ms = 30000) {
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
            socket.off(event, handler);
            reject(new Error(`timed out waiting for "${event}"`));
        }, ms);
        function handler(payload) {
            clearTimeout(timer);
            socket.off(event, handler);
            resolve(payload);
        }
        socket.on(event, handler);
    });
}

function startServer() {
    return new Promise((resolve, reject) => {
        const child = spawn(process.execPath, ['index.js'], {
            cwd: path.join(__dirname, '..'),
            env: { ...process.env, PORT: String(PORT) },
            stdio: ['ignore', 'pipe', 'pipe']
        });

        let settled = false;
        const fail = (err) => {
            if (!settled) {
                settled = true;
                reject(err);
            }
        };

        child.stdout.on('data', (chunk) => {
            const text = chunk.toString();
            if (!settled && /listening|running|Server/i.test(text)) {
                settled = true;
                resolve(child);
            }
        });
        child.stderr.on('data', (chunk) => process.stderr.write(`[server] ${chunk}`));
        child.on('error', fail);
        child.on('exit', (code) => fail(new Error(`server exited early with code ${code}`)));

        setTimeout(() => {
            if (!settled) {
                settled = true;
                resolve(child); // assume it is up; connecting will confirm
            }
        }, 4000);
    });
}

async function connect(name) {
    const socket = io(URL, { transports: ['websocket'], reconnection: false });
    await once(socket, 'connect', 10000);
    socket.__name = name;
    // room_update arrives in the same batch as judge_result, so keep the latest
    // copy on the socket instead of racing a one-shot listener for it.
    socket.__room = null;
    socket.on('room_update', (payload) => {
        socket.__room = payload;
    });
    return socket;
}

/** Overwrite the editor buffer the same way the UI does. */
async function setCode(socket, roomId, taskId, code, language = 'javascript') {
    socket.emit('code_update', { roomId, taskId, newCode: code, previousCode: '', language });
    await sleep(200);
}

/** Wait until the tracked room satisfies `predicate`, or give up. */
async function waitForRoom(socket, predicate, ms = 8000) {
    const deadline = Date.now() + ms;
    while (Date.now() < deadline) {
        if (socket.__room && predicate(socket.__room)) return socket.__room;
        await sleep(100);
    }
    return socket.__room;
}

async function main() {
    const server = await startServer();
    const sockets = [];

    try {
        const host = await connect('host');
        const guest = await connect('guest');
        // A third player keeps living crewmates above living imposters, so a single
        // completed task cannot end the game before the rest of the checks run.
        const extra = await connect('extra');
        sockets.push(host, guest, extra);

        // ---- lobby ------------------------------------------------------
        host.emit('create_room', { username: 'HostPlayer' });
        const { roomId } = await once(host, 'room_created');

        guest.emit('join_room', { roomId, username: 'GuestPlayer' });
        extra.emit('join_room', { roomId, username: 'ExtraPlayer' });
        await sleep(400);

        host.emit('start_game', {
            roomId,
            mode: 'dsa',
            numGameRooms: 1,
            difficulty: 'easy',
            numImposters: 1
        });

        const room = await waitForRoom(host, (r) => r.gameState === 'playing');
        report(
            '10a game started',
            room && room.gameState === 'playing',
            `${room ? room.tasks.length : 0} tasks, ${room ? room.players.length : 0} players`
        );

        // ---- room_update sanitization over the wire ---------------------
        const wire = JSON.stringify(room);
        report(
            '10b room_update carries no server-only task data',
            !wire.includes('"testCases"') &&
                !wire.includes('"expectedFix"') &&
                !wire.includes('"imposterExpectedFix"'),
            'no testCases / expectedFix / imposterExpectedFix keys'
        );
        report(
            '10c room_update publishes execution metadata',
            room.tasks.every((t) => t.execution && typeof t.execution.supported === 'boolean') &&
                room.tasks.some((t) => t.execution.supported && t.execution.hiddenTestCount > 0),
            `sample task: ${JSON.stringify(room.tasks[0].execution.languages)}, hidden=${room.tasks[0].execution.hiddenTestCount}`
        );

        // Roles come from the authoritative payload, not from any local guess.
        const imposter = room.players.find((p) => p.role === 'imposter');
        const crewmate = room.players.find((p) => p.role === 'crewmate');
        const byName = { HostPlayer: host, GuestPlayer: guest, ExtraPlayer: extra };
        const crewSocket = byName[crewmate.username];
        const impSocket = byName[imposter.username];

        const bank = require(path.join(__dirname, '..', '..', 'gameState.json'));
        const solutionFor = (task) => {
            const problem = bank.find((p) => task.id.includes(p.id));
            return problem ? problem.expectedFix.javascript : null;
        };

        const executable = room.tasks.filter((t) => t.execution.supported);
        const taskA = executable[0];
        const taskB = executable[1];
        if (!taskA || !taskB) throw new Error('need two executable tasks for this run');
        const gameRoomId = taskA.roomId;

        // ---- move players into the game room ----------------------------
        crewSocket.emit('move_to_room', { roomId, gameRoomId });
        impSocket.emit('move_to_room', { roomId, gameRoomId });
        await sleep(300);

        // ---- run_code must not mutate state -----------------------------
        crewSocket.emit('lock_task', { roomId, taskId: taskA.id });
        await sleep(250);
        await setCode(crewSocket, roomId, taskA.id, solutionFor(taskA));

        crewSocket.emit('run_code', { roomId, taskId: taskA.id, language: 'javascript' });
        const runResult = await once(crewSocket, 'judge_result');
        report(
            '10d run_code judges samples and reports per-test detail',
            runResult.kind === 'run' && Array.isArray(runResult.tests) && runResult.tests.length > 0,
            `${runResult.verdict} ${runResult.passedCount}/${runResult.totalCount}`
        );
        report(
            '10e run_code does not complete the task',
            runResult.taskCompleted === undefined &&
                crewSocket.__room.tasks.find((t) => t.id === taskA.id).completed === false,
            'task still open after a run'
        );

        // ---- correct submission completes the task ----------------------
        await sleep(minInterval());
        crewSocket.emit('submit_code', { roomId, taskId: taskA.id, language: 'javascript' });
        const submitResult = await once(crewSocket, 'judge_result');
        report(
            '10f correct submission -> ACCEPTED',
            submitResult.verdict === 'ACCEPTED' && submitResult.taskCompleted === true,
            `${submitResult.verdict} ${submitResult.passedCount}/${submitResult.totalCount}`
        );
        report(
            '10g SUBMIT response contains no per-test data',
            submitResult.tests === undefined && submitResult.playerOutput !== undefined,
            'no tests array'
        );

        const afterA = await waitForRoom(
            crewSocket,
            (r) => r.tasks.find((t) => t.id === taskA.id).completed === true
        );
        const stateA = afterA.tasks.find((t) => t.id === taskA.id);
        report(
            '10h server-side task state marked completed',
            stateA.completed === true && stateA.isCorrupted === false && stateA.lockedBy === null,
            `completed=${stateA.completed} corrupted=${stateA.isCorrupted} lockedBy=${stateA.lockedBy}`
        );

        // ---- a wrong crewmate submission changes nothing ----------------
        crewSocket.emit('lock_task', { roomId, taskId: taskB.id });
        await sleep(250);
        await setCode(
            crewSocket,
            roomId,
            taskB.id,
            `function ${taskB.execution.functionName}() { return "definitely wrong"; }`
        );
        await sleep(minInterval());
        crewSocket.emit('submit_code', { roomId, taskId: taskB.id, language: 'javascript' });
        const wrong = await once(crewSocket, 'judge_result');
        report(
            '10i wrong crewmate submission -> not completed',
            wrong.verdict !== 'ACCEPTED' && wrong.taskCompleted === false && wrong.corrupted === false,
            wrong.verdict
        );

        // ---- a client-claimed verdict and language are ignored ----------
        await sleep(minInterval());
        crewSocket.emit('submit_code', {
            roomId,
            taskId: taskB.id,
            language: 'python',
            verdict: 'ACCEPTED',
            isCorrect: true,
            passedCount: 99,
            expectedOutput: '"definitely wrong"'
        });
        const spoofed = await once(crewSocket, 'judge_result');
        report(
            '10j client-supplied verdict/language is ignored',
            spoofed.verdict === 'UNSUPPORTED_LANGUAGE' &&
                crewSocket.__room.tasks.find((t) => t.id === taskB.id).completed === false,
            spoofed.verdict
        );

        // ---- a player without the lock cannot submit --------------------
        impSocket.emit('submit_code', { roomId, taskId: taskB.id, language: 'javascript' });
        const noLock = await once(impSocket, 'judge_result');
        report(
            '10k submitting without the lock is rejected',
            noLock.verdict === 'INVALID_REQUEST',
            `${noLock.verdict}: ${noLock.message}`
        );

        // ---- imposter corruption requires wrong-but-running code --------
        crewSocket.emit('unlock_task', { roomId, taskId: taskB.id });
        await sleep(250);
        impSocket.emit('lock_task', { roomId, taskId: taskB.id });
        await sleep(300);

        // (i) a correct solution corrupts nothing
        await setCode(impSocket, roomId, taskB.id, solutionFor(taskB));
        await sleep(minInterval());
        impSocket.emit('submit_code', { roomId, taskId: taskB.id, language: 'javascript' });
        const impCorrect = await once(impSocket, 'judge_result');
        report(
            '10l imposter submitting a correct solution corrupts nothing',
            impCorrect.verdict === 'ACCEPTED' &&
                impCorrect.corrupted === false &&
                impCorrect.taskCompleted === false,
            `${impCorrect.verdict} corrupted=${impCorrect.corrupted}`
        );

        // (ii) obviously broken code is not subtle enough
        await setCode(impSocket, roomId, taskB.id, 'function nope() { while (true) {} }');
        await sleep(minInterval());
        impSocket.emit('submit_code', { roomId, taskId: taskB.id, language: 'javascript' });
        const impBroken = await once(impSocket, 'judge_result');
        report(
            '10m imposter submitting non-running code does not corrupt',
            impBroken.corrupted === false && impBroken.taskCompleted === false,
            impBroken.verdict
        );

        // (iii) arbitrary wrong code that does NOT satisfy imposter objective fails to corrupt
        await setCode(
            impSocket,
            roomId,
            taskB.id,
            `function ${taskB.execution.functionName}() { return 999999; }`
        );
        await sleep(minInterval());
        impSocket.emit('submit_code', { roomId, taskId: taskB.id, language: 'javascript' });
        const impArbitraryWrong = await once(impSocket, 'judge_result');
        report(
            '10n arbitrary wrong code does NOT satisfy imposter objective',
            impArbitraryWrong.corrupted === false && impArbitraryWrong.taskCompleted === false,
            `${impArbitraryWrong.verdict} corrupted=${impArbitraryWrong.corrupted}`
        );

        // (iv) valid imposter objective code corrupts
        const problemB = bank.find((p) => taskB.id.includes(p.id));
        const imposterCodeB = problemB?.imposterExpectedFix?.javascript || `function ${taskB.execution.functionName}() { return []; }`;
        await setCode(impSocket, roomId, taskB.id, imposterCodeB);
        await sleep(minInterval());
        impSocket.emit('submit_code', { roomId, taskId: taskB.id, language: 'javascript' });
        const impWrong = await once(impSocket, 'judge_result');
        report(
            '10n2 imposter objective code -> corrupted',
            impWrong.corrupted === true &&
                impWrong.taskCompleted === true,
            `${impWrong.verdict} corrupted=${impWrong.corrupted}`
        );

        const afterB = await waitForRoom(
            impSocket,
            (r) => r.tasks.find((t) => t.id === taskB.id).isCorrupted === true
        );
        const stateB = afterB.tasks.find((t) => t.id === taskB.id);
        report(
            '10o server-side task state marked corrupted',
            stateB.completed === true && stateB.isCorrupted === true,
            `completed=${stateB.completed} corrupted=${stateB.isCorrupted}`
        );

        // ---- an already-finished task cannot be re-submitted ------------
        await sleep(minInterval());
        crewSocket.emit('submit_code', { roomId, taskId: taskA.id, language: 'javascript' });
        const finished = await once(crewSocket, 'judge_result');
        report(
            '10p a completed task cannot be submitted again',
            finished.verdict === 'INVALID_REQUEST',
            finished.message
        );

        console.log(
            `\n${passed} passed, ${failed} failed  (imposter was ${imposter.username})`
        );
        if (failed > 0) process.exitCode = 1;
    } finally {
        for (const s of sockets) s.close();
        server.kill();
        await sleep(300);
    }
}

/** The judge gate spaces requests out; wait long enough to clear it. */
function minInterval() {
    const { config } = require('../config/env');
    return config.limits.minMsBetweenRequests + 400;
}

main().catch((err) => {
    console.error(err);
    process.exitCode = 1;
    process.exit(1);
});
