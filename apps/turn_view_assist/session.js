'use strict';
const { turnOf } = require('./indicators');
const { Camera, mode, cameraState } = require('./camera');
const { createMonitor } = require('./blindspot');
const { Link } = require('./link');
const { selectionOf } = require('./kit/car');
const { watchPower } = require('./kit/condition');

const VIDEO_TIMEOUT_MS = 3000;
const ICAM = 'de.bmw.infotainment.video.cameraproxy.ICAM2Proxy';
async function background({ app, signals, settings, onPanic, log }, link) {
    if (!link) link = new Link(log, refresh, refresh);
    const blindSpot = createMonitor(signals, link, log);
    let primary, primaryAt = 0, deniedSide = null, waitingForLight = false;
    let video = null, blockedSide = null;
    let xview = null, viewTask = Promise.resolve();
    let turn = null, since = 0, reverse, panic = false, power = true, stopped = false;
    const watches = [];
    log.info('Session start enabled=' + settings.get('enabled') + ' display=' + settings.get('screen'));
    let lastStage;
    const describe = v => v ? v.application + (v.perspective === undefined ? '' : '/' + v.perspective) : '-';
    const camera = new Camera((method, args, valid) => {
        // Availability, link state and sample age can change without a notification.
        const canDispatch = valid && (() => {
            refresh();
            return valid();
        });
        return signals.call(icam.proxy, method, args, 2500, undefined, canDispatch);
    }, command => link.send(command), log, side => link.prepare(side));
    let status = 'Off', hold = null;
    // Keep the auxiliary reader only for this request. Invalidate its callbacks
    // immediately, even when watch() is still starting up during a side switch.
    function watchSide(side) {
        if (side === (xview && xview.side)) return;
        const previous = xview;
        const next = side ? { side } : null;
        xview = next;
        viewTask = viewTask.then(async () => {
            if (previous && previous.sub) await previous.sub.shutdown();
            if (!next || next !== xview) return;
            next.sub = await signals.watch('de.bmw.dass.XView3D', '1', { CurrentState(v) {
                if (next !== xview) return;
                next.disconnected = false;
                next.state = v;
                next.at = Date.now();
                if (next.sub) refresh();
            } }, log, { pollMs: 1000, onDisconnect() {
                if (next !== xview) return;
                next.state = null;
                next.disconnected = true;
                if (next.sub) refresh();
            } });
            if (next === xview) refresh();
        });
    }
    function endHold() {
        if (!hold) return;
        clearTimeout(hold.timer);
        hold = null;
    }
    function signal(v) {
        if (stopped) return;
        waitingForLight = false;
        const next = turnOf(v);
        if (next !== blockedSide) blockedSide = null;
        if (next !== turn) {
            endHold();
            const seconds = settings.get('hideDelay');
            // Only continue an already visible feed. Never open a camera after cancellation.
            if (!next && turn && turn !== 'both' && camera.output !== '0' &&
                link.status === 'visible' && seconds > 0) {
                hold = { side: turn, timer: setTimeout(() => { hold = null; refresh(); }, seconds * 1000) };
            }
            since = Date.now();
            turn = next;
        }
        refresh();
    }
    function refresh() {
        if (stopped || !watches.length) return;
        const now = Date.now();
        const enabled = settings.get('enabled') && !panic && power;
        if (!gear.available) reverse = undefined;
        const online = !waitingForLight && reverse !== undefined && watches.every((s) => s.available);
        if (!icam.available) primary = null;
        const ready = ['ready', 'visible', 'clusterFull', 'clusterUnavailable'].includes(link.status);
        const sides = settings.get('sides');
        if (!online || !enabled || reverse || now - since > 45000) {
            turn = null;
            endHold();
        }
        if (hold && link.status !== 'visible') endHold();
        const direction = hold ? hold.side : turn;
        const side = direction !== 'both' && (sides === 'both' || sides === direction) ? direction : null;
        const screen = settings.get('screen');
        // Withdrawing video makes the bridge ready again. Do not reopen the
        // refused display on that acknowledgement during the same signal.
        if (screen !== 'cluster' || side !== deniedSide) deniedSide = null;
        if (screen === 'cluster' && side === camera.request && camera.output[0] === 'C' &&
            link.status === 'clusterUnavailable') deniedSide = side;

        const target = screen === 'centre' ? settings.get('centreCorner') : 'cluster';
        // Reconnecting a service must not restart the same turn's timeout.
        if (video && (video.side !== side || video.target !== target || deniedSide)) video = null;
        if (video) {
            // Capacity refusal means frames are arriving. Allow the renderer's five-second retry.
            if (link.status === 'clusterFull') video.deadline = now + VIDEO_TIMEOUT_MS;
            else if (video.deadline !== null && now >= video.deadline) {
                blockedSide = side;
                video = null;
                log.warn('No video confirmation within ' + VIDEO_TIMEOUT_MS + ' ms: ' + side + ' ' + target + ' service=' + link.status);
            } else if (link.status === 'visible') video.deadline = null;
            else if (video.deadline === null) video.deadline = now + VIDEO_TIMEOUT_MS;
        }
        // Preparation belongs to the indicator, not the lifetime of a socket.
        // The camera confirmation deadline takes over once changeState is queued.
        const preparing = camera.preparation && camera.preparation.side === side;
        if (preparing && !ready) {
            blockedSide = side;
            log.warn('Video preparation interrupted ' + side + ' service=' + link.status);
        } else if (preparing && !camera.request && now - camera.preparation.start >= VIDEO_TIMEOUT_MS) {
            blockedSide = side;
            log.warn('Video preparation timeout ' + side + ' after ' + VIDEO_TIMEOUT_MS + ' ms');
        }
        const allowed = enabled && online && ready && !reverse && !deniedSide && !blockedSide;
        // Only a missing interface can skip the check. A configured proxy
        // may still be starting or reconnecting to an occupied camera.
        const sub = xview && xview.side === side && xview.sub;
        if (sub && (!sub.available || now - xview.at >= 2000)) xview.state = null;
        const secondary = sub && xview.state;
        const state = cameraState(primary, secondary);
        const checked = !!(sub && (sub.missing || (sub.available && xview.state)));
        // Keep the reader alive while waiting for its first post-reconnect sample.
        const reconnecting = xview && xview.side === side && xview.disconnected;
        // Both providers must have reported again since the first call returned.
        let sampledAt = 0;
        if (checked && primary && primary.perspective !== 255 &&
            (sub.missing || (mode(secondary) === 'idle' && secondary.perspective !== 255))) {
            sampledAt = sub.missing ? primaryAt : Math.min(primaryAt, xview.at);
        }
        camera.update(allowed && !reconnecting, side, target, state, now, checked, sampledAt);
        if (preparing && camera.failed) blockedSide = side;
        if (camera.failed) video = null;
        if (!video && camera.output !== '0') video = { side, target, deadline: now + VIDEO_TIMEOUT_MS };
        watchSide(allowed && !camera.failed ? side : null);
        if (camera.output === '0') endHold();
        blindSpot.select(settings.get('blindSpot') && camera.output !== '0' &&
            link.status === 'visible' ? side : null);
        const cluster = camera.output[0] === 'C';
        status = !enabled ? 'Off' : !online ? 'Vehicle signal unavailable' : reverse ? 'Reverse gear' :
            deniedSide ? 'Cluster display unavailable' :
            !ready ? 'Waiting for video service' : blockedSide || camera.failed ? 'Camera unavailable' :
            turn === 'both' ? 'Hazard lights' : mode(state) === 'busy' ||
            (mode(state) === 'active' && !camera.request) ? 'Camera in use' :
            cluster && link.status === 'clusterFull' ? 'Cluster video busy' :
            hold ? 'Closing soon' : camera.output !== '0' && link.status === 'visible' ? 'Live video' :
            side || camera.cookie === null ? 'Waiting for camera' : 'Ready';
        // Log transitions, never heartbeat ticks, image data or client cookies.
        const stage = status + ' side=' + (side || '-') + ' display=' + target +
            ' output=' + camera.output + ' service=' + link.status +
            (online ? '' : ' icamUp=' + icam.available + ' lightUp=' + (light.available && !waitingForLight) +
                ' gearUp=' + (gear.available && reverse !== undefined)) +
            (side && allowed && !camera.failed && !checked ? ' awaiting=XView3D' : '');
        if (stage !== lastStage) {
            lastStage = stage;
            log.info('Session ' + stage + ' icam=' + describe(primary) + ' xv=' +
                (sub && sub.missing ? 'missing' : describe(secondary)) +
                ' attached=' + (camera.cookie !== null) + ' request=' + (camera.request || '-'));
        }
    }
    const [icam, light, gear, lifecycle] = await Promise.all([
        signals.watch(ICAM, '1', { currentState(v) {
            // A prior ECU sample must not prolong a view the proxy just lost.
            if (xview && mode(primary) === 'active' && mode(v) === 'idle' && mode(xview.state) === 'active') {
                xview.state = null;
            }
            primaryAt = Date.now();
            primary = v;
            refresh();
        } }, log, { pollMs: 1000, onDisconnect() { primary = null; refresh(); } }),
        signals.watch('de.bmw.body.Light', '1', { StatusFunctionsIndicators: signal }, log, {
            onDisconnect() { waitingForLight = true; turn = null; endHold(); refresh(); },
        }),
        signals.watch('de.bmw.infrastructure.VehicleInformation', '1', { DataPowerTrain2(v) {
            const selection = selectionOf(v.statusGearSelectionDrive);
            const next = selection && selection.stage === 'R';
            if (next !== reverse) { reverse = next; refresh(); }
        } }, log, { onDisconnect() { reverse = undefined; refresh(); } }),
        watchPower(signals, log, (on) => { power = on; refresh(); }),
    ]);
    watches.push(icam, light, gear);
    onPanic((on) => { panic = on; refresh(); });
    settings.onChange((key) => {
        const moving = key === 'screen' || (key === 'centreCorner' && settings.get('screen') === 'centre');
        if (key === 'hideDelay' || moving) endHold();
        refresh();
    });
    const tick = () => {
        refresh();
        link.tick(settings.get('enabled') && !panic && power, Date.now());
    };
    const timer = setInterval(tick, 200);
    tick();
    let stopping;
    function stop() {
        if (!stopping) stopping = shutdown();
        return stopping;
    }
    async function shutdown() {
        stopped = true;
        clearInterval(timer);
        endHold();
        watchSide(null);
        const closing = blindSpot.close();
        link.tick(false);
        await camera.shutdown();
        if (lifecycle) watches.push(lifecycle);
        await Promise.all([closing, viewTask, ...watches.map((sub) => sub.shutdown())]);
        process.removeListener('SIGTERM', terminate);
    }
    function terminate() { stop().then(() => process.exit(0)); }
    app.on('shutdown', stop);
    process.once('SIGTERM', terminate);
    return { snapshot: () => ({ turn, status, blindSpot: blindSpot.current }), stop };
}
module.exports = { background };
