import { io } from "socket.io-client";
import { SOCKET_URL } from "./config";

/**
 * The one and only Socket.IO client for the whole app.
 *
 * This module is imported (not called) by App/Lobby/Game/Meeting/Result, so the
 * connection is created once when the bundle loads and survives every page
 * transition — login -> arena -> lobby -> game -> meeting. Never call io() in a
 * component: that would create a second, competing connection with a different
 * socket.id, and the server keys all room membership by socket.id.
 *
 * The URL comes from src/config.js. It must match the port the backend listens
 * on, or every emit is silently buffered and nothing works.
 */
export const socket = io(SOCKET_URL, {
  transports: ["websocket", "polling"],
  autoConnect: true,
});

// Development diagnostics. These are the fastest way to tell "wrong port /
// blocked origin" apart from "connected then dropped", so keep them.
console.log(`[socket] URL: ${SOCKET_URL}`);

socket.on("connect", () => {
  console.log(
    `[socket] connected — id: ${socket.id}, transport: ${socket.io.engine.transport.name}`
  );
});

socket.io.engine?.on?.("upgrade", (transport) => {
  console.log(`[socket] upgraded to ${transport.name}`);
});

socket.on("disconnect", (reason) => {
  console.warn(`[socket] disconnected — reason: ${reason}`);
});

socket.on("connect_error", (err) => {
  console.error(
    `[socket] connection error — ${err.message}\n` +
      `         target: ${SOCKET_URL}\n` +
      `         Check that the backend is running there and that its CORS ` +
      `origin list includes ${window.location.origin}.`
  );
});

export { SOCKET_URL };
