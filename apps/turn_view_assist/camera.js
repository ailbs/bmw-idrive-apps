'use strict';

// ICAM2Proxy.currentState. A parking view, another recorder or an unknown
// application owns the camera until it explicitly returns to idle.
const VIEW = { left: 3, right: 4 };
const CENTRE = { topLeft: 'HL', topRight: 'HR' };
function mode(state) {
    if (!state) return 'unknown';
    const a = state.application;
    if (a === 'DR_ACTIVE' || a === 51) return 'active';
    if (a === 'OFF' || a === 0 || a === 'DR_STANDBY' || a === 50) return 'idle';
    return 'busy';
}

// ICAM2Proxy owns the client. XView3D can report an applied view while
// ICAM2Proxy still reads OFF. A conflicting view must never authorize video.
function cameraState(primary, secondary) {
    const current = mode(primary);
    if (!secondary || current === 'busy' || current === 'unknown') return primary;
    const other = mode(secondary);
    if (other === 'busy') return secondary;
    if (other !== 'active') return primary;
    if (current === 'active' && primary.perspective !== secondary.perspective) return null;
    return secondary;
}

class Camera {
    constructor(call, display, log) {
        this.call = call;
        this.display = display;
        this.log = log;
        this.cookie = null;
        this.request = null;
        this.pending = null;
        this.queued = null;
        this.failed = false;
        this.confirmed = false;
        this.retiring = false;
        this.output = '0';
    }

    // Called on signal changes, camera notifications and the watchdog tick.
    // Hide synchronously, even if an old attach or changeState is in flight.
    update(enabled, side, target, state, now, checked = true) {
        if (side !== this.side || enabled !== this.enabled) this.failed = false;
        this.enabled = enabled;
        this.side = side;
        this.now = now;
        const status = mode(state);
        const match = status === 'active' && this.request && state.perspective === VIEW[this.request];
        // OFF can arrive before clientDetach completes. Once a request is
        // ending, its state and timeout no longer belong to the next turn.
        if (this.request && (!enabled || side !== this.request)) this.retiring = true;
        if (this.request && !this.retiring && (status === 'busy' || (this.confirmed && !match) ||
            (!match && now - this.since >= 3000))) this.failed = true;
        this.allowed = enabled && !this.retiring && !this.failed && (status === 'idle' || !!match);
        this.wanted = this.allowed ? side : null;
        // Once invalid, a queued operation stays cancelled even if the same side returns.
        // Registration also runs at idle, but a view needs a fresh secondary check.
        const queued = this.queued;
        if (queued && (!this.allowed || status !== 'idle' || queued.side !== side ||
            (queued.method === 'changeState' && !checked))) this.queued = null;
        const live = match && this.request === this.wanted && !this.pending;
        if (live) this.confirmed = true;
        // Only the camera perspective follows the signal on the centre screen.
        const command = !live ? '0' : target === 'cluster' ? (side === 'left' ? 'CL' : 'CR') : CENTRE[target];
        if (command !== this.output) {
            this.output = command;
            this.display(command);
        }
        if (this.pending || (this.releaseFailed && now < this.releaseFailed)) return;
        // Detach only our own client. Never write OFF to the shared camera.
        if (this.cookie !== null && !this.allowed) {
            this.retiring = true;
            const cookie = this.cookie;
            this.issue('clientDetach', { cookie }, () => {
                this.cookie = this.request = this.releaseFailed = null;
                this.confirmed = this.retiring = false;
            });
        } else if (this.allowed && this.cookie === null) {
            // Warm up the indirect client before the first turn.
            this.issue('clientAttach', { type: 'CLIENT_INDIRECT' }, (result) => {
                const cookie = typeof result === 'object' ? result.cookie : result;
                if (!Number.isInteger(cookie)) throw new Error('Invalid camera cookie');
                this.cookie = cookie;
            });
        } else if (this.wanted && !this.request && checked) {
            const desiredState = { application: 'DR_ACTIVE', mode: 'MODE_MOSAIK', perspective: VIEW[side] };
            this.request = side;
            this.since = now;
            this.issue('changeState', { cookie: this.cookie, desiredState }, () => {});
        }
    }

    async shutdown() {
        // After the watchdog stops there is no later tick to retry a failed
        // detach. Finish the in-flight call and release our remaining cookie.
        this.queued = null;
        await this.pending;
        this.releaseFailed = null;
        this.update(false, null, null, null, Date.now());
        await this.pending;
    }

    issue(method, params, accept) {
        let skipped = false;
        this.queued = method === 'clientDetach' ? null : { method, side: this.side };
        const valid = this.queued && (() => {
            skipped = !this.queued;
            this.queued = null; // Once dispatched, even a late registration must return its cookie.
            return !skipped;
        });
        this.pending = this.call(method, params, valid).then(result => {
            if (!skipped) accept(result);
            else if (method === 'changeState') {
                this.request = null;
                this.retiring = true;
            }
        }).catch((err) => {
            this.log.warn(method + ': ' + err.message);
            if (method === 'clientDetach') this.releaseFailed = this.now + 3000;
            else if (!this.retiring) this.failed = true;
        }).then(() => { this.queued = this.pending = null; });
    }
}

module.exports = { Camera, mode, cameraState };
