'use strict';

/**
 * Local connectivity check: frontend origin -> REST API -> Socket.IO -> Judge0.
 *
 *   npm run check:connectivity
 *
 * Unlike scripts/acceptance-socket.js (which boots its own throwaway server),
 * this runs against the server you are actually developing against, using the
 * same origin a browser would send. It answers one question: can the app at
 * CORS_ORIGINS reach every part of the backend on config.port?
 *
 * Start the backend first, then run this. Two clients are used, because a
 * multiplayer bug only shows up with more than one.
 *
 * socket.io-client is not a server dependency, so it is resolved from the
 * client workspace.
 */

const path = require('path');
const { once } = require('events');

const { config, corsOrigin } = require('../config/env');

const CLIENT_MODULES = path.join(__dirname, '..', '..', 'client', 'node_modules');

let io;
try {
    io = require(path.join(CLIENT_MODULES, 'socket.io-client')).io;
} catch (err) {
    console.error('socket.io-client not found. Run `npm install` in the client workspace first.');
    process.exit(1);
}

const PORT = config.port;
const BASE = `http://localhost:${PORT}`;

// The origin a browser would send. Uses the first configured origin so this
// check follows the real CORS configuration rather than a guess.
const resolved = corsOrigin();
const ORIGIN = resolved === '*' ? 'http://localhost:5173' : resolved[0];

let passed = 0;
let failed = 0;

function report(name, ok, detail) {
    if (ok) passed++;
    else failed++;
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  — ${detail}` : ''}`);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** A socket that identifies itself as the browser origin, websocket first. */
function connect(label) {
    const socket = io(BASE, {
        transports: ['websocket', 'polling'],
        extraHeaders: { Origin: ORIGIN },
        reconnection: false
    });
    socket.__label = label;
    socket.__room = null;
    socket.on('room_update', (room) => {
        socket.__room = room;
    });
    return socket;
}

/** Wait until this socket's latest room_update satisfies `predicate`. */
function waitForRoom(socket, predicate, timeoutMs = 15000) {
    if (socket.__room && predicate(socket.__room)) return Promise.resolve(socket.__room);
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
            socket.off('room_update', onUpdate);
            reject(new Error(`${socket.__label}: timed out waiting for room state`));
        }, timeoutMs);
        function onUpdate(room) {
            if (!predicate(room)) return;
            clearTimeout(timer);
            socket.off('room_update', onUpdate);
            resolve(room);
        }
        socket.on('room_update', onUpdate);
    });
}

async function main() {
    console.log(`Connectivity check\n  backend : ${BASE}\n  origin  : ${ORIGIN}\n`);

    // --- 1. REST reachability -------------------------------------------------
    let root;
    try {
        root = await fetch(`${BASE}/`, { headers: { Origin: ORIGIN } });
    } catch (err) {
        report('1  backend reachable over HTTP', false, `${err.message} — is the server running?`);
        console.log(`\n${passed} passed, ${failed} failed`);
        process.exitCode = 1;
        return;
    }
    report('1  backend reachable over HTTP', root.ok, `GET / -> ${root.status}`);

    // --- 2. CORS allows the frontend origin ----------------------------------
    const allow = root.headers.get('access-control-allow-origin');
    report(
        '2  CORS allows the frontend origin',
        allow === ORIGIN || allow === '*',
        `Access-Control-Allow-Origin: ${allow || '(absent)'}`
    );

    // --- 3. REST auth round trip ---------------------------------------------
    const username = `CONNCHK${Math.abs(process.pid % 1000)}`;
    const post = (route, body) =>
        fetch(`${BASE}${route}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Origin: ORIGIN },
            body: JSON.stringify(body)
        }).then(async (r) => ({ status: r.status, body: await r.json().catch(() => ({})) }));

    const reg = await post('/api/auth/register', { username, password: 'checkpw' });
    report(
        '3  POST /api/auth/register',
        reg.body.success === true || /already exists/i.test(reg.body.error || ''),
        `${reg.status} ${JSON.stringify(reg.body)}`
    );

    const login = await post('/api/auth/login', { username, password: 'checkpw' });
    report('4  POST /api/auth/login', login.body.success === true, `${login.status}`);

    // --- 5. Socket.IO handshake ----------------------------------------------
    const host = connect('host');
    const guest = connect('guest');

    try {
        await Promise.all([once(host, 'connect'), once(guest, 'connect')]);
    } catch (err) {
        report('5  Socket.IO handshake', false, err.message);
        host.close();
        guest.close();
        console.log(`\n${passed} passed, ${failed} failed`);
        process.exitCode = 1;
        return;
    }

    report(
        '5  Socket.IO handshake succeeds for both clients',
        host.connected && guest.connected,
        `host=${host.id} guest=${guest.id}`
    );
    report(
        '6  transport upgraded to websocket',
        host.io.engine.transport.name === 'websocket',
        `transport=${host.io.engine.transport.name}`
    );

    try {
        // --- 7. Room creation ------------------------------------------------
        host.emit('create_room', { username: 'HOSTCHK' });
        const created = await waitForRoom(host, (r) => r && r.id && r.players.length === 1);
        report('7  create_room returns a room to the host', Boolean(created.id), `code=${created.id}`);

        // --- 8. Second player joins -----------------------------------------
        guest.emit('join_room', { roomId: created.id, username: 'GUESTCHK' });
        const [hostSees, guestSees] = await Promise.all([
            waitForRoom(host, (r) => r.players.length === 2),
            waitForRoom(guest, (r) => r.players.length === 2)
        ]);
        report(
            '8  second player joins and both sides see both players',
            hostSees.players.length === 2 && guestSees.players.length === 2,
            `host sees [${hostSees.players.map((p) => p.username)}], ` +
                `guest sees [${guestSees.players.map((p) => p.username)}]`
        );
        report(
            '9  lobby state is identical on both clients',
            hostSees.id === guestSees.id && hostSees.hostId === guestSees.hostId,
            `room=${guestSees.id} host=${guestSees.hostId === host.id ? 'client A' : guestSees.hostId}`
        );

        // --- 10. Game start --------------------------------------------------
        host.emit('start_game', {
            roomId: created.id,
            mode: 'dsa',
            numGameRooms: 1,
            difficulty: 'easy',
            numImposters: 1,
            shapeshifterEnabled: false,
            maxMeetings: 1
        });
        const [hostGame, guestGame] = await Promise.all([
            waitForRoom(host, (r) => r.gameState === 'playing'),
            waitForRoom(guest, (r) => r.gameState === 'playing')
        ]);
        report(
            '10 start_game reaches both clients',
            hostGame.gameState === 'playing' && guestGame.gameState === 'playing',
            `${hostGame.tasks.length} tasks, ${hostGame.gameRooms.length} game room(s)`
        );

        // --- 11. Code synchronisation ---------------------------------------
        const crew = hostGame.players.find((p) => p.role === 'crewmate');
        const driver = crew && crew.id === host.id ? host : guest;
        const observer = driver === host ? guest : host;
        const task = hostGame.tasks[0];

        driver.emit('move_to_room', { roomId: created.id, gameRoomId: task.roomId });
        await sleep(200);
        driver.emit('lock_task', { roomId: created.id, taskId: task.id });
        await waitForRoom(driver, (r) => r.tasks.some((t) => t.id === task.id && t.lockedBy === driver.id));

        const marker = '// connectivity-check sync marker';
        const nextCode = `${task.currentCode.javascript}\n${marker}`;

        // The server relays edits with the lightweight `code_update_bcast` event
        // rather than a full room_update, so listen for what the real client
        // listens for (see Game.jsx handleBcast).
        const relayed = once(observer, 'code_update_bcast');
        driver.emit('code_update', {
            roomId: created.id,
            taskId: task.id,
            newCode: nextCode,
            previousCode: task.currentCode.javascript,
            language: 'javascript'
        });
        const [bcast] = await Promise.race([
            relayed,
            sleep(10000).then(() => {
                throw new Error('code_update_bcast never arrived at the other client');
            })
        ]);
        report(
            '11 code_update synchronises to the other client',
            bcast.taskId === task.id && bcast.newCode.includes(marker),
            `code_update_bcast received: task=${bcast.taskId} language=${bcast.language}`
        );

        // --- 12. run_code (Judge0 through the backend) ----------------------
        driver.emit('run_code', { roomId: created.id, taskId: task.id, language: 'javascript' });
        const [runResult] = await once(driver, 'judge_result');
        report(
            '12 run_code reaches Judge0 via the backend and returns a verdict',
            typeof runResult.verdict === 'string' && runResult.kind === 'run',
            `${runResult.verdict} ${runResult.passedCount}/${runResult.totalCount}`
        );

        // --- 13. submit_code -------------------------------------------------
        await sleep(config.limits.minMsBetweenRequests + 400);
        driver.emit('submit_code', { roomId: created.id, taskId: task.id, language: 'javascript' });
        const [submitResult] = await once(driver, 'judge_result');
        report(
            '13 submit_code returns a server-decided verdict',
            typeof submitResult.verdict === 'string' && submitResult.kind === 'submit',
            `${submitResult.verdict} ${submitResult.passedCount}/${submitResult.totalCount}`
        );

        report(
            '14 both clients stayed connected for the whole flow',
            host.connected && guest.connected,
            `host=${host.connected} guest=${guest.connected}`
        );
    } catch (err) {
        report('flow completed without error', false, err.message);
    } finally {
        host.close();
        guest.close();
    }

    console.log(`\n${passed} passed, ${failed} failed`);
    if (failed > 0) process.exitCode = 1;
}

main().catch((err) => {
    console.error(err);
    process.exitCode = 1;
});
