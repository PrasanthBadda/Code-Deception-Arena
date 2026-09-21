const { getRoom, createRoom, taskBanks, rooms } = require('../models/gameState');
const fs = require('fs');
const path = require('path');

const { config } = require('../config/env');
const { toClientRoom } = require('../game/roomView');
const { buildInitialCode } = require('../game/starterCode');
const { judgeService, MODE } = require('../judge/judgeService');
const { VERDICT, VERDICT_LABEL, isAccepted, didExecuteCleanly } = require('../judge/verdicts');
const { matchesExpected } = require('../judge/outputCompare');
const { isExecutable, isExecutableIn, SUPPORTED_LANGUAGES } = require('../judge/problemSpec');
const { RateLimiter } = require('../judge/rateLimiter');

const usersFilePath = path.join(__dirname, '../../server/users.json');

/**
 * Broadcast room state. Always goes through the sanitizer so hidden tests,
 * expected outputs and canonical solutions never reach a browser.
 */
function emitRoomUpdate(io, room) {
    if (!room) return;
    io.to(room.id).emit('room_update', toClientRoom(room));
}

const judgeRateLimiter = new RateLimiter({
    minIntervalMs: config.limits.minMsBetweenRequests,
    maxConcurrent: config.limits.maxConcurrentPerPlayer
});

function updatePlayerAnalytics(username, updateFn) {
    if (!username) return;
    try {
        if (!fs.existsSync(usersFilePath)) return;
        const users = JSON.parse(fs.readFileSync(usersFilePath, 'utf8'));
        const lowerUser = username.toLowerCase();
        if (users[lowerUser] && users[lowerUser].analytics) {
            updateFn(users[lowerUser].analytics);
            fs.writeFileSync(usersFilePath, JSON.stringify(users, null, 2));
        }
    } catch (e) {
        console.error("Failed to update analytics for", username, e);
    }
}

const meetingIntervals = new Map();

/**
 * LEGACY correctness check — normalized source-text comparison.
 *
 * This used to decide every submission, which is why "correct" solutions were
 * sometimes rejected: it only ever accepted the one stored canonical fix.
 *
 * It is now confined to problems that have NO executable test cases:
 *   - SQL mode tasks
 *   - meeting crisis problems
 *
 * Any problem carrying `type: "function"` + `testCases` is judged by real
 * execution through the judge service instead. Do not extend this function.
 */
function normalizeCode(code) {
    if (typeof code !== 'string') return '';
    return code.replace(/\s+/g, '').toLowerCase().replace(/["']/g, "'");
}

function checkWinCondition(room) {
    const living = room.players.filter(p => !p.isDead);
    const livingImps = living.filter(p => p.role === 'imposter').length;
    const livingCrew = living.filter(p => p.role === 'crewmate').length;

    if (livingImps === 0) return 'crewmates';
    if (livingImps >= livingCrew) return 'imposters';

    const allTasksCompleted = room.tasks.every(t => t.completed && !t.isCorrupted);
    if (allTasksCompleted) return 'crewmates';

    const allTasksCorrupted = room.tasks.every(t => t.isCorrupted);
    if (allTasksCorrupted && room.tasks.length > 0) return 'imposters';

    return null;
}

function handleSocketEvents(io) {
    io.on('connection', (socket) => {
        console.log('User connected:', socket.id);

        socket.on('create_room', ({ username }) => {
            const characters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
            let roomId = '';
            for (let i = 0; i < 5; i++) {
                roomId += characters.charAt(Math.floor(Math.random() * characters.length));
            }
            // Simple regen if collision happens
            while (getRoom(roomId)) {
                roomId = '';
                for (let i = 0; i < 5; i++) {
                    roomId += characters.charAt(Math.floor(Math.random() * characters.length));
                }
            }

            const room = createRoom(roomId, socket.id);
            const player = { id: socket.id, username, role: 'crewmate', currentRoom: null, isDead: false, isEjected: false, meetingsLeft: 1, shapeshiftedAs: null, canShapeshift: false, hasShapeshiftedThisRound: false };
            room.players.push(player);
            
            socket.join(roomId);
            socket.emit('room_created', { roomId });
            emitRoomUpdate(io, room);
        });

        socket.on('join_room', ({ roomId, username }) => {
            let room = getRoom(roomId);
            if (!room) {
                socket.emit('join_error', { message: 'Room not found. Check the code and try again.' });
                return;
            }
            if (room.gameState !== 'lobby') {
                socket.emit('join_error', { message: 'Game has already started.' });
                return;
            }
            
            const player = { id: socket.id, username, role: 'crewmate', currentRoom: null, isDead: false, isEjected: false, meetingsLeft: 1, shapeshiftedAs: null, canShapeshift: false, hasShapeshiftedThisRound: false };
            room.players.push(player);
            
            socket.join(roomId);
            emitRoomUpdate(io, room);
        });

        socket.on('start_game', ({ roomId, mode, numGameRooms = 5, difficulty = 'medium', numImposters = 1, shapeshifterEnabled = false, maxMeetings = 1 }) => {
            const room = getRoom(roomId);
            if (!room || room.hostId !== socket.id) return;
            
            room.mode = mode || 'dsa';
            room.difficulty = difficulty;
            room.numGameRooms = parseInt(numGameRooms, 10);
            room.numImposters = parseInt(numImposters, 10);
            room.shapeshifterEnabled = shapeshifterEnabled;
            room.maxMeetings = parseInt(maxMeetings, 10);
            room.winner = null;
            
            const roomNames = ['Electrical', 'Navigation', 'Reactor', 'MedBay', 'Security', 'Admin', 'O2', 'Weapons', 'Shields', 'Cafeteria'];
            const tasksPerRoom = difficulty === 'easy' ? 2 : (difficulty === 'hard' ? 4 : 3);
            
            room.gameRooms = [];
            room.tasks = [];
            
            const availableTasks = taskBanks[room.mode].filter(t => t.difficulty === room.difficulty);
            
            // Fallback if no tasks for selected difficulty
            const finalTasks = availableTasks.length > 0 ? availableTasks : taskBanks[room.mode].filter(t => t.difficulty === 'easy');
            
            finalTasks.sort(() => Math.random() - 0.5);
            let taskIndex = 0;

            for (let i = 0; i < room.numGameRooms; i++) {
                const gameRoomId = roomNames[i % roomNames.length].toLowerCase();
                const gameRoomName = roomNames[i % roomNames.length];
                
                const roomTasks = [];
                for (let j = 0; j < tasksPerRoom; j++) {
                    const t = finalTasks[taskIndex % finalTasks.length];
                    taskIndex++;
                    const instTaskId = `${gameRoomId}_${t.id}_${j}`;
                    
                    const newTask = {
                        id: instTaskId,
                        roomId: gameRoomId,
                        title: t.title,
                        description: t.description || '',
                        buggyCode: t.buggyCode,
                        expectedFix: t.expectedFix,
                        imposterObjective: t.imposterObjective,
                        crewmateObjective: t.crewmateObjective || t.description || '',
                        imposterExpectedFix: t.imposterExpectedFix,

                        // The editor starts from the problem's starter template, NOT
                        // from buggyCode. buggyCode is a near-complete implementation
                        // with one seeded bug; handing it to the player gave away most
                        // of the answer. Legacy problems with no execution metadata
                        // (SQL, crisis) still start from buggyCode — see
                        // game/starterCode.js.
                        starterCode: t.starterCode,
                        currentCode: buildInitialCode(t),
                        lockedBy: null,
                        completed: false,
                        isCorrupted: false,

                        // Execution metadata. Present only on problems authored with
                        // real test cases; absent ones fall back to the legacy check.
                        // testCases stay server-side: emitRoomUpdate strips them.
                        // parameters/returns are display metadata (argument labels);
                        // they must be copied here or the UI cannot label anything.
                        type: t.type || null,
                        functionName: t.functionName || null,
                        parameters: Array.isArray(t.parameters) ? t.parameters.map(p => ({ ...p })) : null,
                        returns: t.returns ? { ...t.returns } : null,
                        executableLanguages: Array.isArray(t.executableLanguages) ? [...t.executableLanguages] : [],
                        testCases: Array.isArray(t.testCases) ? t.testCases.map(tc => ({ ...tc })) : []
                    };
                    roomTasks.push(instTaskId);
                    room.tasks.push(newTask);
                }
                
                room.gameRooms.push({
                    id: gameRoomId,
                    name: gameRoomName,
                    taskIds: roomTasks
                });
            }

            // Assign Imposters
            let impostersToAssign = Math.min(room.numImposters, room.players.length - 1);
            let playerIndices = room.players.map((_, i) => i).sort(() => Math.random() - 0.5);
            const imposterIndices = playerIndices.slice(0, impostersToAssign);

            room.players.forEach((p, idx) => {
                p.role = imposterIndices.includes(idx) ? 'imposter' : 'crewmate';
                p.currentRoom = null;
                p.isDead = false;
                p.isEjected = false;
                p.meetingsLeft = room.maxMeetings;
                p.shapeshiftedAs = null;
                p.canShapeshift = false;
                p.hasShapeshiftedThisRound = false;
            });

            if (room.shapeshifterEnabled && imposterIndices.length > 0) {
                // Give shapeshift to one random imposter
                const ssIdx = imposterIndices[Math.floor(Math.random() * imposterIndices.length)];
                room.players[ssIdx].canShapeshift = true;
            }

            room.gameState = 'playing';
            emitRoomUpdate(io, room);
        });

        socket.on('shapeshift', ({ roomId, targetId }) => {
            const room = getRoom(roomId);
            if (!room || room.gameState !== 'playing') return;
            const player = room.players.find(p => p.id === socket.id);
            if (player && player.role === 'imposter' && player.canShapeshift && !player.isDead && !player.hasShapeshiftedThisRound) {
                if (targetId) {
                    player.shapeshiftedAs = targetId;
                    player.hasShapeshiftedThisRound = true; // Consumed for this round
                    emitRoomUpdate(io, room);
                }
            }
        });

        socket.on('move_to_room', ({ roomId, gameRoomId }) => {
            const room = getRoom(roomId);
            if (!room) return;
            const player = room.players.find(p => p.id === socket.id);
            if (player) {
                player.currentRoom = gameRoomId;
                emitRoomUpdate(io, room);
            }
        });

        socket.on('lock_task', ({ roomId, taskId }) => {
            const room = getRoom(roomId);
            if (!room || room.gameState !== 'playing') return;
            // Removed isDead check; ghosts can lock tasks
            
            const task = room.tasks.find(t => t.id === taskId);
            if (task && (task.lockedBy === null || task.lockedBy === socket.id) && !task.completed) {
                room.tasks.forEach(t => { if (t.lockedBy === socket.id) t.lockedBy = null; });
                task.lockedBy = socket.id;
                task.lockedAt = Date.now();
                emitRoomUpdate(io, room);
            }
        });

        socket.on('unlock_task', ({ roomId, taskId }) => {
            const room = getRoom(roomId);
            if (!room) return;
            
            const task = room.tasks.find(t => t.id === taskId);
            if (task && task.lockedBy === socket.id) {
                task.lockedBy = null;
                emitRoomUpdate(io, room);
            }
        });

        socket.on('code_update', ({ roomId, taskId, newCode, previousCode, language }) => {
            const room = getRoom(roomId);
            if (!room || room.gameState !== 'playing') return;
            
            const task = room.tasks.find(t => t.id === taskId);
            if (task && task.lockedBy === socket.id && !task.completed) {
                task.currentCode[language] = newCode;
                room.editLogs.push({
                    playerId: socket.id,
                    taskId: task.title,
                    previousCode,
                    newCode,
                    timestamp: Date.now()
                });
                socket.to(roomId).emit('code_update_bcast', { taskId, newCode, language });
            }
        });

        // =====================================================================
        // REAL CODE EXECUTION AND JUDGING
        //
        //   run_code    -> visible sample tests. Feedback only, never mutates game state.
        //   submit_code -> hidden tests. Authoritative; may complete or corrupt a task.
        //   submit_task -> deprecated alias for submit_code, kept for older clients.
        //
        // The client sends only { roomId, taskId, language }. It never sends the code
        // being judged (the server uses task.currentCode, kept in sync by code_update),
        // never sends test data, and never sends a verdict. Every decision below is
        // made from server-side state.
        // =====================================================================

        function resolveJudgeContext({ roomId, taskId }) {
            const room = getRoom(roomId);
            if (!room) return { error: 'Room not found.' };
            if (room.gameState !== 'playing') return { error: 'The game is not in progress.' };

            const player = room.players.find(p => p.id === socket.id);
            if (!player) return { error: 'You are not a player in this room.' };

            const task = room.tasks.find(t => t.id === taskId);
            if (!task) return { error: 'That task does not belong to this room.' };
            if (task.lockedBy !== socket.id) return { error: 'You do not have this task open.' };
            if (task.completed) return { error: 'This task has already been finished.' };

            return { room, player, task };
        }

        function emitJudgeRejection(kind, taskId, language, verdict, message) {
            socket.emit('judge_result', {
                kind,
                taskId,
                language,
                verdict,
                label: VERDICT_LABEL[verdict] || verdict,
                message,
                passedCount: 0,
                totalCount: 0,
                executed: false
            });
        }

        /**
         * LEGACY judging path for problems with no executable test cases
         * (SQL mode today). Behaviour is unchanged from before real execution
         * existed, except that empty code can no longer pass by matching an
         * empty expected fix.
         */
        function judgeLegacyStringMatch({ room, player, task, lang }) {
            const taskId = task.id;
            const isImposter = player.role === 'imposter';

            const currentNorm = normalizeCode(task.currentCode?.[lang]);
            const expectedNorm = normalizeCode(task.expectedFix?.[lang]);
            const imposterExpectedRaw = task.imposterExpectedFix?.[lang];
            const imposterExpectedNorm = imposterExpectedRaw ? normalizeCode(imposterExpectedRaw) : null;

            const hasCode = currentNorm.length > 0;
            const matchesExpected = hasCode && expectedNorm.length > 0 && currentNorm === expectedNorm;
            const matchesImposterFix = imposterExpectedNorm
                ? hasCode && currentNorm === imposterExpectedNorm
                : false;

            let verdict = VERDICT.WRONG_ANSWER;
            let corrupted = false;
            let message = 'That does not match the expected solution.';

            if (isImposter && matchesImposterFix) {
                task.completed = true;
                task.isCorrupted = true;
                task.lockedBy = null;
                corrupted = true;
                verdict = VERDICT.ACCEPTED;
                message = 'Corruption applied.';
            } else if (!isImposter && matchesExpected) {
                task.completed = true;
                task.lockedBy = null;
                verdict = VERDICT.ACCEPTED;
                message = 'Solution accepted.';
            }

            socket.emit('judge_result', {
                kind: MODE.SUBMIT,
                taskId,
                language: lang,
                verdict,
                label: VERDICT_LABEL[verdict],
                message,
                legacy: true,
                corrupted,
                passedCount: verdict === VERDICT.ACCEPTED ? 1 : 0,
                totalCount: 1,
                executed: false
            });
            // Backwards-compatible event for any client still listening.
            socket.emit('task_validation_result', {
                taskId,
                isCorrect: verdict === VERDICT.ACCEPTED,
                isCorrupted: corrupted
            });

            if (verdict === VERDICT.ACCEPTED) {
                room.winner = checkWinCondition(room);
                if (room.winner) room.gameState = 'result';
                emitRoomUpdate(io, room);
            }
        }

        async function handleJudgeRequest({ roomId, taskId, language }, mode) {
            // The server normalizes the language up front; a client cannot claim a
            // language the problem does not support in order to dodge the tests.
            const lang = typeof language === 'string' ? language.toLowerCase() : 'javascript';

            const context = resolveJudgeContext({ roomId, taskId });
            if (context.error) {
                emitJudgeRejection(mode, taskId, lang, VERDICT.INVALID_REQUEST, context.error);
                return;
            }

            const { room, player, task } = context;

            if (!isExecutable(task)) {
                // No test cases authored for this problem.
                if (mode === MODE.RUN) {
                    emitJudgeRejection(
                        mode,
                        taskId,
                        lang,
                        VERDICT.INVALID_REQUEST,
                        'This problem has no runnable sample tests yet. Use Submit.'
                    );
                    return;
                }
                judgeLegacyStringMatch({ room, player, task, lang });
                return;
            }

            if (!isExecutableIn(task, lang)) {
                emitJudgeRejection(
                    mode,
                    taskId,
                    lang,
                    VERDICT.UNSUPPORTED_LANGUAGE,
                    `${lang} execution is not available yet. Supported: ${SUPPORTED_LANGUAGES.join(', ')}.`
                );
                return;
            }

            const gate = judgeRateLimiter.acquire(socket.id);
            if (!gate.ok) {
                emitJudgeRejection(mode, taskId, lang, VERDICT.RATE_LIMITED, gate.reason);
                return;
            }

            socket.emit('judge_pending', { taskId, kind: mode, language: lang });

            const code = task.currentCode?.[lang] ?? '';
            let result;

            try {
                result = await judgeService.judge({ task, language: lang, code, mode });
            } catch (err) {
                // A bug in judging must never take the game down.
                console.error('[judge] unexpected failure:', err);
                result = {
                    verdict: VERDICT.SERVICE_ERROR,
                    label: VERDICT_LABEL[VERDICT.SERVICE_ERROR],
                    message: 'Judging failed unexpectedly. Your progress was not changed.',
                    passedCount: 0,
                    totalCount: 0,
                    executed: false
                };
            } finally {
                gate.release();
            }

            const payload = { ...result, kind: mode, taskId, language: lang };

            if (mode === MODE.RUN) {
                // Sample run: report and stop. No game state is touched.
                socket.emit('judge_result', payload);
                return;
            }

            // ---- Authoritative submission ----------------------------------
            // The world may have moved while we were waiting on the judge.
            const stillValid =
                rooms.has(room.id) &&
                room.gameState === 'playing' &&
                room.tasks.includes(task) &&
                !task.completed &&
                task.lockedBy === socket.id;

            const isImposter = player.role === 'imposter';
            let corrupted = false;
            let progressed = false;

            if (!stillValid) {
                payload.message = `${result.message} (Game state changed; nothing was recorded.)`;
            } else if (isImposter) {
                // Imposter evaluation: player code must execute cleanly (no crash/timeout)
                // and its outputs across hidden test cases must match the target behavior
                // produced by imposterExpectedFix.
                if (isAccepted(result.verdict)) {
                    payload.message = 'This passes every hidden test. Nothing was corrupted.';
                } else if (!didExecuteCleanly(result.verdict)) {
                    payload.message =
                        `${result.message} Sabotage failed: broken code is too obvious. ` +
                        'It has to run cleanly and return wrong answers.';
                } else {
                    // Code ran cleanly and failed crewmate tests. Now check imposter objective!
                    const imposterOutputs = await judgeService.getImposterExpectedOutputs({ task, language: lang });
                    const playerOutputs = result.rawResults || [];

                    const satisfiesObjective =
                        imposterOutputs &&
                        playerOutputs.length === imposterOutputs.length &&
                        playerOutputs.every((p, idx) => matchesExpected(p.actualOutput, imposterOutputs[idx]));

                    if (satisfiesObjective) {
                        task.completed = true;
                        task.isCorrupted = true;
                        task.lockedBy = null;
                        corrupted = true;
                        progressed = true;
                        payload.message = 'Corruption successful! Your code fulfills the assigned imposter objective.';
                    } else {
                        payload.message =
                            'Sabotage failed: Your code ran, but it does not satisfy your assigned imposter objective.';
                    }
                }
            } else if (isAccepted(result.verdict)) {
                task.completed = true;
                task.lockedBy = null;
                progressed = true;

                if (task.lockedAt) {
                    const timeTaken = Date.now() - task.lockedAt;
                    updatePlayerAnalytics(player.username, (analytics) => {
                        const diff = room.difficulty || 'medium';
                        if (analytics.taskTimes[diff]) {
                            analytics.taskTimes[diff].count += 1;
                            analytics.taskTimes[diff].totalMs += timeTaken;
                        }
                    });
                }
            }

            payload.corrupted = corrupted;
            payload.taskCompleted = progressed;
            delete payload.rawResults;

            socket.emit('judge_result', payload);
            // Backwards-compatible event for any client still listening.
            socket.emit('task_validation_result', {
                taskId,
                isCorrect: progressed,
                isCorrupted: corrupted
            });

            if (progressed) {
                room.winner = checkWinCondition(room);
                if (room.winner) room.gameState = 'result';
                emitRoomUpdate(io, room);
            }
        }

        socket.on('run_code', (payload = {}) => {
            handleJudgeRequest(payload, MODE.RUN);
        });

        socket.on('submit_code', (payload = {}) => {
            handleJudgeRequest(payload, MODE.SUBMIT);
        });

        // Deprecated: kept so an older client build keeps working.
        socket.on('submit_task', (payload = {}) => {
            handleJudgeRequest(payload, MODE.SUBMIT);
        });

        socket.on('call_meeting', ({ roomId }) => {
            const room = getRoom(roomId);
            if (!room || room.gameState !== 'playing') return;
            const player = room.players.find(p => p.id === socket.id);
            if (!player || player.isDead || player.meetingsLeft <= 0) return;

            player.meetingsLeft--;

            // release all locks and resets disguises
            room.tasks.forEach(t => t.lockedBy = null);
            room.players.forEach(p => {
                p.shapeshiftedAs = null;
                // Leave hasShapeshiftedThisRound untouched until end of meeting
            });

            room.gameState = 'meeting';
            room.chat = [];
            room.votes = {};
            room.reviveVotes = {}; // Reset revival votes
            
            const crisis = taskBanks.crisis[Math.floor(Math.random() * taskBanks.crisis.length)];
            room.meetingCrisis = {
                task: crisis,
                code: '// Write solution here...\n',
                solved: false
            };

            // Start synchronized meeting timer
            if (meetingIntervals.has(roomId)) {
                clearInterval(meetingIntervals.get(roomId));
            }

            room.meetingTimer = 120; // 2 minutes

            const interval = setInterval(() => {
                const r = getRoom(roomId);
                if (!r || r.gameState !== 'meeting') {
                    clearInterval(interval);
                    meetingIntervals.delete(roomId);
                    return;
                }

                if (r.meetingTimer > 0) {
                    r.meetingTimer--;
                }

                // Auto-transition check: Timer is 0 AND Crisis is Solved
                if (r.meetingTimer === 0 && r.meetingCrisis?.solved) {
                    clearInterval(interval);
                    meetingIntervals.delete(roomId);
                    // Trigger the result phase transition automatically
                    handleNextPhase(io, roomId, 'result');
                } else {
                    emitRoomUpdate(io, r);
                }
            }, 1000);

            meetingIntervals.set(roomId, interval);
            emitRoomUpdate(io, room);
        });

        const handleNextPhase = (io, roomId, phase) => {
            // Helper to trigger the next_phase logic from the server
            // We'll reuse the logic in the 'next_phase' listener
            const room = getRoom(roomId);
            if (!room) return;

            if (meetingIntervals.has(roomId)) {
                clearInterval(meetingIntervals.get(roomId));
                meetingIntervals.delete(roomId);
            }

            // Manually trigger the phase change logic
            performPhaseTransition(io, room, phase);
        };

        const performPhaseTransition = (io, room, phase) => {
            if (room.gameState === 'meeting' && phase === 'result') {
                // Tally Ejection Votes
                const voteCounts = {};
                Object.values(room.votes).forEach(vid => {
                    voteCounts[vid] = (voteCounts[vid] || 0) + 1;
                });
                let maxVotes = 0;
                let ejectedId = null;
                let tie = false;
                
                Object.entries(voteCounts).forEach(([vid, count]) => {
                    if (count > maxVotes) {
                        maxVotes = count;
                        ejectedId = vid;
                        tie = false;
                    } else if (count === maxVotes) {
                        tie = true;
                    }
                });

                if (!tie && ejectedId && ejectedId !== 'skip') {
                    const ejectedPlayer = room.players.find(p => p.id === ejectedId);
                    if (ejectedPlayer) {
                        ejectedPlayer.isDead = true;
                        ejectedPlayer.isEjected = true;
                        room.lastEjected = ejectedPlayer;
                    }
                } else {
                    room.lastEjected = null; // Skipped or Tied
                }

                // Tally Revive Votes
                let reviveCounts = {};
                Object.values(room.reviveVotes || {}).forEach(tid => {
                    if (tid !== 'skip') {
                        reviveCounts[tid] = (reviveCounts[tid] || 0) + 1;
                    }
                });
                let maxReviveVotes = 0;
                let revivedTaskId = null;
                let reviveTie = false;
                
                Object.entries(reviveCounts).forEach(([tid, count]) => {
                    if (count > maxReviveVotes) {
                        maxReviveVotes = count;
                        revivedTaskId = tid;
                        reviveTie = false;
                    } else if (count === maxReviveVotes) {
                        reviveTie = true;
                    }
                });

                if (!reviveTie && revivedTaskId) {
                    const revivedTask = room.tasks.find(t => t.id === revivedTaskId);
                    if (revivedTask) {
                        revivedTask.isCorrupted = false;
                        revivedTask.completed = false;
                        revivedTask.currentCode = typeof revivedTask.buggyCode === 'object' ? { ...revivedTask.buggyCode } : { javascript: revivedTask.buggyCode };
                        room.lastRevivedTask = revivedTask;
                    }
                } else {
                    room.lastRevivedTask = null;
                }

                room.players.forEach(p => p.hasShapeshiftedThisRound = false);
                room.winner = checkWinCondition(room);
                if (room.winner) {
                    room.players.forEach(p => {
                        const isWinner = (p.role === 'imposter' && room.winner === 'imposters') || (p.role === 'crewmate' && room.winner === 'crewmates');
                        if (isWinner) {
                            updatePlayerAnalytics(p.username, (analytics) => {
                                analytics.gamesWon += 1;
                                if (analytics.roleWins[p.role] !== undefined) {
                                    analytics.roleWins[p.role] += 1;
                                }
                            });
                        }
                    });
                }
            }

            room.gameState = phase;
            if (phase === 'lobby') {
                room.editLogs = [];
                room.votes = {};
                room.reviveVotes = {};
                room.chat = [];
                room.tasks = [];
                room.gameRooms = [];
                room.winner = null;
                room.meetingCrisis = null;
                room.lastEjected = null;
                room.lastRevivedTask = null;
                room.meetingTimer = 0;
            } else if (phase === 'playing') {
                room.votes = {};
                room.reviveVotes = {};
                room.chat = [];
                room.lastEjected = null;
                room.lastRevivedTask = null;
                room.meetingCrisis = null;
                room.editLogs = [];
                room.meetingTimer = 0;
            }
            emitRoomUpdate(io, room);
        };

        socket.on('meeting_code_update', ({ roomId, code }) => {
            const room = getRoom(roomId);
            if (!room || room.gameState !== 'meeting' || room.meetingCrisis?.solved) return;

            room.meetingCrisis.code = code;
            socket.to(roomId).emit('meeting_code_bcast', { code });
        });
        socket.on('submit_meeting_crisis', ({ roomId }) => {
            const room = getRoom(roomId);
            if (!room || room.gameState !== 'meeting' || room.meetingCrisis?.solved) return;
            
            const isCorrect = normalizeCode(room.meetingCrisis.code) === normalizeCode(room.meetingCrisis.task.expectedFix);
            if (isCorrect) {
                room.meetingCrisis.solved = true;
                if (room.meetingTimer === 0) {
                    handleNextPhase(io, roomId, 'result');
                } else {
                    emitRoomUpdate(io, room);
                }
            } else {
                socket.emit('task_validation_result', { taskId: 'crisis', isCorrect: false });
            }
        });

        socket.on('skip_meeting_crisis', ({ roomId }) => {
            const room = getRoom(roomId);
            if (!room || room.gameState !== 'meeting' || room.hostId !== socket.id) return;
            room.meetingCrisis.solved = true;
            if (room.meetingTimer === 0) {
                handleNextPhase(io, roomId, 'result');
            } else {
                emitRoomUpdate(io, room);
            }
        });

        socket.on('send_message', ({ roomId, message }) => {
            const room = getRoom(roomId);
            if (!room || room.gameState !== 'meeting') return;
            
            const player = room.players.find(p => p.id === socket.id);
            if (player && !player.isDead) { 
                const chatMsg = { sender: player.username, message, timestamp: Date.now() };
                room.chat.push(chatMsg);
                emitRoomUpdate(io, room);
            }
        });

        socket.on('submit_vote', ({ roomId, votedForId }) => {
            const room = getRoom(roomId);
            if (!room || room.gameState !== 'meeting') return;
            const player = room.players.find(p => p.id === socket.id);
            if (player?.isDead) return;
            
            room.votes[socket.id] = votedForId;
            emitRoomUpdate(io, room);
        });

        socket.on('submit_revive_vote', ({ roomId, taskId }) => {
            const room = getRoom(roomId);
            if (!room || room.gameState !== 'meeting') return;
            const player = room.players.find(p => p.id === socket.id);
            if (player?.isDead) return;
            
            if (!room.reviveVotes) room.reviveVotes = {};
            room.reviveVotes[socket.id] = taskId;
            emitRoomUpdate(io, room);
        });

        socket.on('next_phase', ({ roomId, phase }) => {
            const room = getRoom(roomId);
            if (!room || room.hostId !== socket.id) return;
            
            handleNextPhase(io, roomId, phase);
        });

        socket.on('disconnect', () => {
            judgeRateLimiter.forget(socket.id);
            rooms.forEach(room => {
                let changed = false;
                room.tasks?.forEach(t => {
                    if (t.lockedBy === socket.id) {
                        t.lockedBy = null;
                        changed = true;
                    }
                });
                if (changed) {
                    emitRoomUpdate(io, room);
                }
            });
        });
    });
}

module.exports = handleSocketEvents;
