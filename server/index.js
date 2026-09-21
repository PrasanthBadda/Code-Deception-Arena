const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const cors = require('cors');
const fs = require('fs');
const path = require('path');

// Loads .env and centralises settings. Required first so every later module
// sees the resolved configuration.
const { config, describe, corsOrigin } = require('./config/env');
const { judgeService } = require('./judge/judgeService');

const handleSocketEvents = require('./socket/handlers');

const app = express();

// One resolved origin list, shared by the REST API and the Socket.IO handshake.
// They must agree: a browser that can POST /api/auth/login but is refused at the
// websocket handshake looks exactly like a broken game.
const allowedOrigin = corsOrigin();

// ✅ Middleware
app.use(cors({
    origin: allowedOrigin,
    methods: ["GET", "POST"]
}));
app.use(express.json());

// ✅ Root route (fixes "Cannot GET /")
app.get("/", (req, res) => {
    res.send("🚀 AmongUsForCoders Backend is running");
});

// ✅ Judge health probe. Reports whether the code execution backend is reachable.
// Never returns the API key. The backend URL is withheld in production.
app.get('/api/health/judge', async (req, res) => {
    const health = await judgeService.healthCheck();
    res.json({
        provider: judgeService.provider.name,
        ok: health.ok,
        detail: health.detail,
        authConfigured: Boolean(config.judge0.apiKey),
        supportedLanguages: judgeService.supportedLanguages,
        ...(config.env === 'production' ? {} : { apiUrl: config.judge0.apiUrl })
    });
});

// 📁 Users file setup
const usersFilePath = path.join(__dirname, 'users.json');

// Create file if not exists
if (!fs.existsSync(usersFilePath)) {
    fs.writeFileSync(usersFilePath, JSON.stringify({}));
}

// ================= AUTH ROUTES =================

// ✅ Register
app.post('/api/auth/register', (req, res) => {
    const { username, password } = req.body;

    if (!username || !password) {
        return res.status(400).json({ error: "Username and password required" });
    }

    const users = JSON.parse(fs.readFileSync(usersFilePath, 'utf8'));
    const lowerUser = username.toLowerCase();

    if (users[lowerUser]) {
        return res.status(400).json({ error: "Username already exists" });
    }

    const initialAnalytics = {
        gamesWon: 0,
        roleWins: { crewmate: 0, imposter: 0 },
        taskTimes: {
            easy: { count: 0, totalMs: 0 },
            medium: { count: 0, totalMs: 0 },
            hard: { count: 0, totalMs: 0 }
        }
    };

    users[lowerUser] = {
        username,
        password,
        analytics: initialAnalytics
    };

    fs.writeFileSync(usersFilePath, JSON.stringify(users, null, 2));

    res.json({ success: true, username });
});

// ✅ Get user
app.get('/api/user/:username', (req, res) => {
    const username = req.params.username;

    if (!username) {
        return res.status(400).json({ error: "Username required" });
    }

    const users = JSON.parse(fs.readFileSync(usersFilePath, 'utf8'));
    const lowerUser = username.toLowerCase();

    if (!users[lowerUser]) {
        return res.status(404).json({ error: "User not found" });
    }

    let analytics = users[lowerUser].analytics;

    if (!analytics) {
        analytics = {
            gamesWon: 0,
            roleWins: { crewmate: 0, imposter: 0 },
            taskTimes: {
                easy: { count: 0, totalMs: 0 },
                medium: { count: 0, totalMs: 0 },
                hard: { count: 0, totalMs: 0 }
            }
        };

        users[lowerUser].analytics = analytics;
        fs.writeFileSync(usersFilePath, JSON.stringify(users, null, 2));
    }

    res.json({
        success: true,
        username: users[lowerUser].username,
        analytics
    });
});

// ✅ Login
app.post('/api/auth/login', (req, res) => {
    const { username, password } = req.body;

    if (!username || !password) {
        return res.status(400).json({ error: "Username and password required" });
    }

    const users = JSON.parse(fs.readFileSync(usersFilePath, 'utf8'));
    const lowerUser = username.toLowerCase();

    if (!users[lowerUser] || users[lowerUser].password !== password) {
        return res.status(401).json({ error: "Invalid username or password" });
    }

    res.json({ success: true, username: users[lowerUser].username });
});

// ================= SOCKET SETUP =================

// One HTTP server. Express serves the REST API on it and Socket.IO attaches to
// the same instance, so both are reachable on a single port. Do not create a
// second http.createServer() or call io.listen() with its own port.
const server = http.createServer(app);

const io = new Server(server, {
    cors: {
        origin: allowedOrigin,
        methods: ["GET", "POST"]
    }
});

// ✅ Debug connections. Keep these: they are how you tell a handshake that never
// arrived (wrong port / blocked origin) from one that arrived and then dropped.
io.on("connection", (socket) => {
    console.log(
        `🔌 socket connected: ${socket.id} ` +
        `(transport=${socket.conn.transport.name}, origin=${socket.handshake.headers.origin || 'none'})`
    );

    socket.conn.on('upgrade', (transport) => {
        console.log(`⬆️  socket ${socket.id} upgraded to ${transport.name}`);
    });

    socket.on('disconnect', (reason) => {
        console.log(`🔌 socket disconnected: ${socket.id} (${reason})`);
    });
});

io.engine.on('connection_error', (err) => {
    // Fires when the handshake itself fails, before any socket exists. The usual
    // causes are a rejected origin and a wrong path.
    console.error(
        `⚠️  socket handshake failed: code=${err.code} message=${err.message} ` +
        `url=${err.req && err.req.url} origin=${(err.req && err.req.headers.origin) || 'none'}`
    );
});

// ✅ Your socket handlers
handleSocketEvents(io);

// ================= START SERVER =================

// The single resolved port: config.port already reads process.env.PORT, so a real
// environment variable still wins. Never hardcode a port literal here — doing so
// is what previously made the server listen on 3001 while logging 10000 and
// while the Socket.IO client dialled 10000.
const PORT = config.port;

server.on('error', (err) => {
    if (err.code === 'EADDRINUSE') {
        console.error(
            `❌ Port ${PORT} is already in use. Another server instance is probably ` +
            `still running — stop it, or set PORT to a free port.`
        );
        process.exit(1);
    }
    throw err;
});

server.listen(PORT, () => {
    console.log(`🚀 Server running on port ${PORT}`);
    console.log(`   REST API : http://localhost:${PORT}/api`);
    console.log(`   Socket.IO: http://localhost:${PORT} (path /socket.io)`);
    console.log(`   CORS     : ${Array.isArray(allowedOrigin) ? allowedOrigin.join(', ') : allowedOrigin}`);
    console.log('⚙️  config:', describe());
});