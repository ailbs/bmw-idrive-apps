'use strict';
const { turnOf } = require('./indicators');
const { Camera, mode, cameraState, isParkingView } = require('./camera');
const { decode } = require('./blindspot/decoder');
const { createMonitor } = require('./blindspot');
const { Link } = require('./link');
const { selectionOf } = require('./kit/car');
const { watchPower } = require('./kit/condition');

const VIDEO_TIMEOUT_MS = 3000;
const ICAM = 'de.bmw.infotainment.video.cameraproxy.ICAM2Proxy';
// The app owns the settings and lifecycle listeners. Each enabled period owns
// its own vehicle connections, timers and camera state.
async function background(ctx, link) {
    const { app, settings, onPanic, log } = ctx;
    let active = null, closing = null, stopped = false, panic = false;
    function reconcile(key) {
        if (stopped || !settings.get('enabled')) {
            if (active) {
                const previous = active;
                active = null;
                closing = previous.stop().then(() => {
                    closing = null;
                    if (!stopped && settings.get('enabled')) return reconcile();
                });
            }
            return closing;
        }
        if (closing) return closing;
        if (active) return active.change(key);
        active = startSession(ctx, link, panic);
        return active.ready;
    }
    function stop() {
        if (!stopped) {
            stopped = true;
            process.removeListener('SIGTERM', terminate);
            app.removeListener('shutdown', stop);
            reconcile();
        }
        return closing || Promise.resolve();
    }
    function terminate() { stop().then(() => process.exit(0)); }
    app.on('shutdown', stop);
    process.once('SIGTERM', terminate);
    onPanic(on => {
        panic = on;
        if (active) active.setPanic(on);
    });
    settings.onChange(key => {
        const task = reconcile(key);
        if (task) task.catch(e => log.error('Session transition: ' + e.message));
    });
    await reconcile();
    return {
        snapshot: () => active ? active.snapshot() : { turn: null, status: 'Off', blindSpot: decode() },
        stop,
    };
}

function startSession({ signals, settings, log }, link, panic) {
    if (!link) link = new Link(log, refresh, refresh);
    const blindSpot = createMonitor(signals, link, log);
    let primary, primaryAt = 0, deniedSide = null, waitingForLight = false;
    let video = null, blockedSide = null;
    let xview = null, viewTask = Promise.resolve();
    let turn = null, since = 0, reverse, power = true, stopped = false;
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
    let monitoring = null, nextRead = 0, awaitingPrimary = false;
    function monitor(side, now) {
        if (side === monitoring) return;
        const wasActive = !!monitoring;
        monitoring = side;
        awaitingPrimary = !!(side && icam.refresh);
        if (awaitingPrimary) {
            nextRead = now + 1000;
            icam.refresh({ fresh: true });
        }
        if (wasActive !== !!side) link.tick(!!side, now);
    }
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
        // Only a missing interface can skip the check. A configured proxy
        // may still be starting or reconnecting to an occupied camera.
        const sub = xview && xview.side === side && xview.sub;
        if (sub && (!sub.available || now - xview.at >= 2000)) xview.state = null;
        const secondary = sub && xview.state;
        const state = cameraState(primary, secondary);
        // A parking view owns this turn even if it closes before the signal ends.
        const parking = isParkingView(primary) || isParkingView(secondary);
        if (side && parking) blockedSide = side;
        const eligible = enabled && online && !reverse && !deniedSide && !blockedSide;
        if (eligible && side) monitor(side, now);
        // An intentionally disconnected video bridge must not release a warm client.
        const allowed = eligible && (ready || (!camera.request && !camera.preparation));
        const checked = !awaitingPrimary && !!(sub && (sub.missing || (sub.available && xview.state)));
        // Keep the reader alive while waiting for its first post-reconnect sample.
        const reconnecting = xview && xview.side === side && xview.disconnected;
        // Both providers must have reported again since the first call returned.
        let sampledAt = 0;
        if (checked && primary && primary.perspective !== 255 &&
            (sub.missing || (mode(secondary) === 'idle' && secondary.perspective !== 255))) {
            sampledAt = sub.missing ? primaryAt : Math.min(primaryAt, xview.at);
        }
        camera.update(allowed && !reconnecting, ready ? side : null, target, state, now, checked, sampledAt);
        if (side && camera.failed) blockedSide = side;
        if (camera.failed) video = null;
        if (!video && camera.output !== '0') video = { side, target, deadline: now + VIDEO_TIMEOUT_MS };
        if (hold && camera.output === '0') {
            // The indicator is already off. A takeover ends only the retained view.
            endHold();
            blockedSide = null;
        }
        if (!eligible || !side || (!turn && !hold) || camera.failed) monitor(null, now);
        watchSide(allowed ? monitoring : null);
        schedule();
        blindSpot.select(settings.get('blindSpot') && camera.output !== '0' &&
            link.status === 'visible' ? side : null);
        const cluster = camera.output[0] === 'C';
        status = !enabled ? 'Off' : !online ? 'Vehicle signal unavailable' : reverse ? 'Reverse gear' :
            parking && side ? 'Camera in use' : deniedSide ? 'Cluster display unavailable' :
            monitoring && !ready ? 'Waiting for video service' : blockedSide || camera.failed ? 'Camera unavailable' :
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
    let icam, light, gear, lifecycle, timer, observed, retryRelease;
    const ready = Promise.all([
        signals.watch(ICAM, '1', { currentState(v) {
            // A prior ECU sample must not prolong a view the proxy just lost.
            if (xview && mode(primary) === 'active' && mode(v) === 'idle' && mode(xview.state) === 'active') {
                xview.state = null;
            }
            awaitingPrimary = false;
            primaryAt = Date.now();
            primary = v;
            refresh();
        } }, log, { onDisconnect() { primary = null; refresh(); } }),
        signals.watch('de.bmw.body.Light', '1', { StatusFunctionsIndicators: signal }, log, {
            onDisconnect() { waitingForLight = true; turn = null; endHold(); refresh(); },
        }),
        signals.watch('de.bmw.infrastructure.VehicleInformation', '1', { DataPowerTrain2(v) {
            const selection = selectionOf(v.statusGearSelectionDrive);
            const next = selection && selection.stage === 'R';
            if (next !== reverse) { reverse = next; refresh(); }
        } }, log, { onDisconnect() { reverse = undefined; refresh(); } }),
        watchPower(signals, log, (on) => { power = on; refresh(); }),
    ]).then(subscriptions => {
        [icam, light, gear, lifecycle] = subscriptions;
        watches.push(icam, light, gear);
        if (stopped) return;
        refresh();
    });
    function change(key) {
        const moving = key === 'screen' || (key === 'centreCorner' && settings.get('screen') === 'centre');
        if (key === 'hideDelay' || moving) endHold();
        refresh();
    }
    function schedule() {
        clearTimeout(retryRelease);
        if (monitoring) {
            if (!timer) timer = setInterval(tick, 200);
            return;
        }
        clearInterval(timer);
        timer = null;
        // Idle has no heartbeat. Finish warm-up and any late release on completion.
        if (camera.pending) {
            if (observed === camera.pending) return;
            const releasing = camera.retiring;
            observed = camera.pending;
            observed.then(() => {
                if (!monitoring && (releasing || camera.cookie !== null || camera.failed)) refresh();
            });
        } else if (camera.releaseFailed) {
            retryRelease = setTimeout(refresh, camera.releaseFailed - Date.now());
        }
    }
    function tick() {
        if (stopped || !timer) return;
        refresh();
        if (!monitoring) return;
        const now = Date.now();
        if (icam.refresh && now >= nextRead) {
            nextRead = now + 1000;
            icam.refresh();
        }
        link.tick(true, now);
    }
    async function stop() {
        // Withdraw the picture synchronously on disable, including a delayed hide.
        if (!settings.get('enabled')) refresh();
        stopped = true;
        clearInterval(timer);
        clearTimeout(retryRelease);
        endHold();
        watchSide(null);
        const closing = blindSpot.close();
        link.tick(false);
        const release = camera.shutdown();
        await ready;
        // The ICAM proxy must remain usable through any late attach and detach.
        await Promise.all([closing, viewTask, release.then(() => icam.shutdown()),
            light.shutdown(), gear.shutdown(), lifecycle && lifecycle.shutdown()]);
    }
    return {
        ready, change, stop,
        setPanic(on) { panic = on; refresh(); },
        snapshot: () => ({ turn, status, blindSpot: blindSpot.current }),
    };
}
module.exports = { background };
