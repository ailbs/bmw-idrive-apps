'use strict';

const MAX_AGE_MS = 2000;
const MOSAIC_REQUEST = Object.freeze({ application: 'DR_ACTIVE', mode: 'MODE_MOSAIK', perspective: 7 });
// Both state providers may report the requested all-camera perspective
// or one of its alternating views. Only 7 is sent to changeState.
const MOSAIC_VIEWS = new Set([MOSAIC_REQUEST.perspective, 9, 10]);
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
    if (a === MOSAIC_REQUEST.application || a === 51) return 'active';
    if (a === 'OFF' || a === 0 || a === 'DR_STANDBY' || a === 50) return 'idle';
    return 'busy';
}

function isMosaic(state) {
    return (state.mode === MOSAIC_REQUEST.mode || state.mode === 50) && MOSAIC_VIEWS.has(state.perspective);
}

// Occupancy is independent of which views this app can use. Keep an
// external DR_ACTIVE visible as occupied even when it is not a mosaic.
function cameraState(primary, secondary) {
    const current = mode(primary);
    if (current === 'busy' || current === 'unknown') return primary;
    const other = mode(secondary);
    return other === 'busy' || (current === 'idle' && other === 'active') ? secondary : primary;
}

// Only a fresh ICAM report after changeState can confirm a request.
// XView3D may veto the grant or signal that confirmation is pending.
function grantFor(sample, accepted) {
    const status = mode(sample.state);
    if (status !== 'active') return status;
    if (!isMosaic(sample.state) || (mode(sample.secondary) === 'active' && !isMosaic(sample.secondary))) return 'busy';
    // Only primary notifications and getter results advance the sequence.
    // Use time for expiry and the sequence to order same-ms events.
    if (!accepted || sample.sequence <= accepted.sequence || sample.activeAt === null ||
        sample.activeAt < accepted.at) return 'pending';
    return sample.checked ? 'confirmed' : 'awaitingSecondary';
}

class CameraState {
    constructor(signals, log, refresh) {
        this.signals = signals;
        this.log = log;
        this.refresh = refresh;
        this.primary = null;
        this.sequence = 0;
        this.reader = null;
        this.task = Promise.resolve();
    }
    receive(value, now) {
        // An old ECU sample cannot prolong a view that the proxy just lost.
        if (this.reader && mode(this.primary) === 'active' && mode(value) === 'idle' &&
            mode(this.reader.state) === 'active') this.reader.state = null;
        this.sequence++;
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
        const fresh = now - this.at < MAX_AGE_MS;
        const idleChecked = fresh && checked && mode(state) === 'idle';
        let sampledAt = 0;
        if (idleChecked && primary.perspective !== 255 && (sub.missing || secondary.perspective !== 255)) {
            sampledAt = sub.missing ? this.at : Math.min(this.at, reader.at);
        }
        return {
            state, checked, idleChecked, sampledAt, secondary, missing: sub && sub.missing,
            // Fusion requires a positive proxy confirmation even if XView3D
            // goes active first. Its timestamp is distinct from idle retry data.
            sequence: this.sequence,
            activeAt: fresh && mode(primary) === 'active' ? this.at : null,
            disconnected: reader && reader.disconnected,
            parking: isParkingView(primary) || isParkingView(secondary),
        };
    }
}
module.exports = { CameraState, MOSAIC_REQUEST, MAX_AGE_MS, mode, cameraState, grantFor, isParkingView };
