'use strict';

const MAX_AGE_MS = 2000;
const VIEW = { left: 3, right: 4 };
// ICAM2Proxy and XView3D can report the application by name or wire value.
const PARKING_VIEWS = new Set([
    'TOPREARVIEW', '1', 'SIDEVIEW', '2', 'RFK', '3', 'OFFROAD', '20', 'REMOTE360', '60',
]);

function isParkingView(state) {
    return !!state && PARKING_VIEWS.has(String(state.application));
}
function mode(state) {
    if (!state) return 'unknown';
    const a = state.application;
    if (a === 'DR_ACTIVE' || a === 51) return 'active';
    if (a === 'OFF' || a === 0 || a === 'DR_STANDBY' || a === 50) return 'idle';
    return 'busy';
}

// XView3D may confirm an active view while ICAM still reads OFF.
// Conflicting active perspectives never authorize a picture.
function cameraState(primary, secondary) {
    const current = mode(primary);
    if (!secondary || current === 'busy' || current === 'unknown') return primary;
    const other = mode(secondary);
    if (other === 'busy') return secondary;
    if (other !== 'active') return primary;
    if (current === 'active' && primary.perspective !== secondary.perspective) return null;
    return secondary;
}

class CameraState {
    constructor(signals, log, refresh) {
        this.signals = signals;
        this.log = log;
        this.refresh = refresh;
        this.primary = null;
        this.reader = null;
        this.task = Promise.resolve();
    }
    receive(value, now) {
        // An old ECU sample cannot prolong a view that the proxy just lost.
        if (this.reader && mode(this.primary) === 'active' && mode(value) === 'idle' &&
            mode(this.reader.state) === 'active') this.reader.state = null;
        this.primary = value;
        this.at = now;
    }
    // Invalidate callbacks synchronously. Serialize subscription setup and
    // teardown even if another signal arrives while watch() is pending.
    watch(turn) {
        const previous = this.reader;
        if (turn === (previous && previous.turn)) return this.task;
        const next = this.reader = turn ? { turn } : null;
        this.task = this.task.then(async () => {
            if (previous && previous.sub) await previous.sub.shutdown();
            if (!next || next !== this.reader) return;
            const sample = value => {
                if (next !== this.reader) return;
                next.state = value;
                next.at = Date.now();
                next.disconnected = !value;
                if (next.sub) this.refresh();
            };
            next.sub = await this.signals.watch('de.bmw.dass.XView3D', '1', { CurrentState: sample },
                this.log, { pollMs: 1000, onDisconnect: () => sample(null) });
            if (next === this.reader) this.refresh();
        });
        return this.task;
    }
    snapshot(turn, now) {
        const primary = this.primary;
        const reader = this.reader && this.reader.turn === turn ? this.reader : null;
        const sub = reader && reader.sub;
        if (sub && (!sub.available || now - reader.at >= MAX_AGE_MS)) reader.state = null;
        const secondary = sub && reader.state;
        const state = cameraState(primary, secondary);
        // Only an absent optional interface can skip the secondary check.
        const checked = !!(sub && (sub.missing || secondary));
        let sampledAt = 0;
        if (checked && primary && primary.perspective !== 255 &&
            (sub.missing || (mode(secondary) === 'idle' && secondary.perspective !== 255))) {
            sampledAt = sub.missing ? this.at : Math.min(this.at, reader.at);
        }
        return {
            state, checked, sampledAt, secondary, missing: sub && sub.missing,
            disconnected: reader && reader.disconnected,
            parking: isParkingView(primary) || isParkingView(secondary),
        };
    }
}
module.exports = { CameraState, VIEW, MAX_AGE_MS, mode, cameraState, isParkingView };
