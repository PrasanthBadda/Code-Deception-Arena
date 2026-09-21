/**
 * The single source of truth for where the backend lives.
 *
 * Every REST call and the Socket.IO client read from here. Do not write
 * `http://localhost:...` anywhere else in the client — that is precisely how the
 * auth calls ended up on one port while the socket dialled another.
 *
 * Configure with Vite environment variables in `client/.env` (see .env.example):
 *
 *   VITE_API_URL=http://localhost:3001
 *   VITE_SOCKET_URL=http://localhost:3001   # optional, defaults to VITE_API_URL
 *
 * Only `VITE_`-prefixed variables are exposed to the browser by Vite. Nothing
 * here is secret: these values ship in the bundle by design.
 */

const DEFAULT_BACKEND = 'http://localhost:3001';

/** Drop any trailing slash so `${base}/api/...` never produces a double slash. */
const trim = (url) => String(url || '').trim().replace(/\/+$/, '');

/** Base URL of the backend REST API. */
export const API_URL = trim(import.meta.env.VITE_API_URL) || DEFAULT_BACKEND;

/**
 * Base URL of the Socket.IO server. Derived from API_URL unless explicitly
 * overridden, because in this app they are the same origin: one HTTP server
 * hosts both Express and Socket.IO.
 */
export const SOCKET_URL = trim(import.meta.env.VITE_SOCKET_URL) || API_URL;

/**
 * Build an absolute backend URL from an API path.
 *
 *   apiUrl('/api/auth/login') -> 'http://localhost:3001/api/auth/login'
 */
export function apiUrl(path = '') {
    const suffix = String(path);
    return `${API_URL}${suffix.startsWith('/') ? '' : '/'}${suffix}`;
}

export default { API_URL, SOCKET_URL, apiUrl };
