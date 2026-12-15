'use strict';

// ICAM2Proxy.currentState. A parking view, another recorder or an unknown
// application owns the camera until it explicitly returns to idle.
const VIEW = { left: 3, right: 4 };
function mode(state) {
    if (!state) return 'unknown';
    const a = state.application;
    if (a === 'DR_ACTIVE' || a === 51) return 'active';
    if (a === 'OFF' || a === 0 || a === 'DR_STANDBY' || a === 50) return 'idle';
    return 'busy';
}

class Camera {
    constructor(call, display, log) {
        this.call = call;
        this.display = display;
        this.log = log;
        this.cookie = null;
        this.request = null;
        this.pending = null;
        this.failed = false;
        this.confirmed = false;
        this.output = '0';
    }

    // Called on signal changes, camera notifications and the watchdog tick.
    // Hide synchronously, even if an old attach or changeState is in flight.
    update(enabled, side, screen, state, now) {
        if (side !== this.side || enabled !== this.enabled) this.failed = false;
        this.enabled = enabled;
        this.side = side;
        this.now = now;
        const status = mode(state);
        const match = status === 'active' && this.request && state.perspective === VIEW[this.request];
        if (this.request && (status === 'busy' || (this.confirmed && !match) ||
            (!match && now - this.since >= 3000))) this.failed = true;
        this.allowed = enabled && !this.failed && (status === 'idle' || !!match);
        this.wanted = this.allowed ? side : null;
        const live = match && this.request === this.wanted && !this.pending;
        if (live) this.confirmed = true;
        const command = live ? (screen === 'cluster' ? 'C' : 'H') + (side === 'left' ? 'L' : 'R') : '0';
        if (command !== this.output) {
            this.output = command;
            this.display(command);
        }
        if (this.pending || (this.releaseFailed && now < this.releaseFailed)) return;
        // Detach only our own client. Never write OFF to the shared camera.
        if (this.cookie !== null && (!this.allowed || (this.request && this.request !== this.wanted))) {
            const cookie = this.cookie;
            this.issue('clientDetach', { cookie }, () => {
                this.cookie = this.request = this.releaseFailed = null;
                this.confirmed = false;
            });
        } else if (this.allowed && this.cookie === null) {
            // Warm up the indirect client before the first turn.
            this.issue('clientAttach', { type: 'CLIENT_INDIRECT' }, (result) => {
                const cookie = typeof result === 'object' ? result.cookie : result;
                if (!Number.isInteger(cookie)) throw new Error('Invalid camera cookie');
                this.cookie = cookie;
            });
        } else if (this.wanted && !this.request) {
            const desiredState = { application: 'DR_ACTIVE', mode: 'MODE_MOSAIK', perspective: VIEW[side] };
            this.request = side;
            this.since = now;
            this.issue('changeState', { cookie: this.cookie, desiredState }, () => {});
        }
    }

    issue(method, params, accept) {
        this.pending = this.call(method, params).then(accept).catch((err) => {
            this.log.warn(method + ': ' + err.message);
            this.failed = true;
            if (method === 'clientDetach') this.releaseFailed = this.now + 3000;
        }).then(() => { this.pending = null; });
    }
}

module.exports = { Camera, mode };
