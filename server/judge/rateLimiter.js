'use strict';

/**
 * Per-player throttling for judge requests.
 *
 * Two independent guards:
 *   - a minimum interval between requests (stops button mashing)
 *   - a concurrency cap (stops one player queueing many submissions at once)
 *
 * In-memory and per-process, which matches the current single-process server.
 * A multi-instance deployment would need to move this to Redis.
 */

class RateLimiter {
    constructor({ minIntervalMs = 1500, maxConcurrent = 1 } = {}) {
        this.minIntervalMs = minIntervalMs;
        this.maxConcurrent = maxConcurrent;
        this.lastRequestAt = new Map(); // key -> timestamp
        this.inFlight = new Map(); // key -> count
    }

    /**
     * @returns {{ok: true, release: Function} | {ok: false, reason: string, retryAfterMs: number}}
     */
    acquire(key) {
        const now = Date.now();
        const active = this.inFlight.get(key) || 0;

        if (active >= this.maxConcurrent) {
            return {
                ok: false,
                reason: 'A previous submission is still running.',
                retryAfterMs: this.minIntervalMs
            };
        }

        const last = this.lastRequestAt.get(key) || 0;
        const elapsed = now - last;
        if (elapsed < this.minIntervalMs) {
            return {
                ok: false,
                reason: 'Too many submissions. Wait a moment and try again.',
                retryAfterMs: this.minIntervalMs - elapsed
            };
        }

        this.lastRequestAt.set(key, now);
        this.inFlight.set(key, active + 1);

        let released = false;
        const release = () => {
            if (released) return;
            released = true;
            const count = (this.inFlight.get(key) || 1) - 1;
            if (count <= 0) this.inFlight.delete(key);
            else this.inFlight.set(key, count);
            this.lastRequestAt.set(key, Date.now());
        };

        return { ok: true, release };
    }

    /** Drop bookkeeping for a disconnected player. */
    forget(key) {
        this.lastRequestAt.delete(key);
        this.inFlight.delete(key);
    }
}

module.exports = { RateLimiter };
