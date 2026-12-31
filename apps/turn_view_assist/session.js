'use strict';
const { turnOf, describeIndicators } = require('./indicators');
const { Camera } = require('./camera');
const { CameraState, mode } = require('./camera-state');
const { Turn } = require('./turn');
const { decode } = require('./blindspot/decoder');
const { createMonitor } = require('./blindspot');
const { Link } = require('./link');
const { selectionOf } = require('./kit/car');
const { watchPower } = require('./kit/condition');

const BLOCKED_STATUS = { cluster: 'Cluster display unavailable', parking: 'Camera in use', camera: 'Camera unavailable' };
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
    const samples = new CameraState(signals, log, refresh);
    const camera = new Camera((method, args, valid) => {
        // Re-evaluate subscriptions, deadlines and ownership at actual dispatch.
        const canDispatch = valid && (() => { refresh(); return valid(); });
        return signals.call(icam.proxy, method, args, 2500, undefined, canDispatch);
    }, log, samples);
    let icam, light, gear, lifecycle;
    camera.onChange = refresh;
    let stopped = false, power = true, reverse, waitingForLight = false;
    let signalSide = null, since = 0, current = null;
    let timer, lastStage, lastIndicator, status = 'Off';
    log.info('Session start enabled=true display=' + settings.get('screen'));

    function finish() {
        if (current) current.withdraw();
        current = null;
    }
    function signal(value) {
        if (stopped) return;
        waitingForLight = false;
        const next = turnOf(value);
        // Log the first sample and direction changes only. Gear and power
        // can clear signalSide independently of the incoming light signal.
        if (next !== lastIndicator) {
            lastIndicator = next;
            log.info('Indicators ' + describeIndicators(value) + ' side=' + (next || '-'));
        }
        if (next !== signalSide) {
            since = Date.now();
            signalSide = next;
            if (current && !next) {
                const retained = current;
                if (!current.hold(settings.get('hideDelay'), () => {
                    if (current === retained) { finish(); refresh(); }
                })) finish();
            } else if (current && current.side === next && current.phase === 'holding') {
                current.resume();
            }
        }
        refresh();
    }
    function selectTurn(side, now, target) {
        if (current && current.skipped(signalSide, target)) return;
        if (current && (current.side !== side || current.phase === 'blocked')) finish();
        if (!side || current) return;
        const size = settings.get('screen') === 'centre' ? settings.get('centreSize') : undefined;
        current = new Turn(side, link, log, size);
        current.start(samples, icam, now, refresh);
    }
    function refresh() {
        if (stopped || !icam) return;
        const now = Date.now();
        const enabled = settings.get('enabled') && !panic && power;
        if (!gear.available) reverse = undefined;
        if (!icam.available) samples.receive(null, now);
        const online = !waitingForLight && reverse !== undefined && gear.available && icam.available && light.available;
        const allowed = enabled && online && !reverse;
        if (!allowed || now - since > 45000) {
            signalSide = null;
            finish();
        }
        if (current && current.phase === 'holding' && !current.visible) finish();
        const direction = signalSide || (current && current.phase === 'holding' ? current.side : null);
        const sides = settings.get('sides');
        const side = direction !== 'both' && (sides === 'both' || sides === direction) ? direction : null;
        const centre = settings.get('screen') === 'centre';
        const target = centre ? settings.get('centreCorner') : 'cluster';
        selectTurn(side, now, target);
        if (current) current.setDisplay(target, centre ? settings.get('centreSize') : undefined);

        const sample = samples.snapshot(current, now);
        if (current && current.running) {
            if (!timer) link.tick(true, now);
            current.update(camera, sample, target, now);
            // A takeover during delayed hide belongs to the completed signal.
            if (!signalSide && !current.visible) finish();
        }
        const active = current && current.running ? current : null;
        if (!active) camera.standby(now, refresh);
        samples.watch(active);
        schedule(active, enabled);
        blindSpot.select(settings.get('blindSpot') && active && active.visible ? active.side : null);
        report(enabled, online, sample, target);
    }

    function schedule(active, keepService) {
        if (active) {
            if (!timer) timer = setInterval(tick, 200);
            return;
        }
        if (timer) {
            clearInterval(timer);
            timer = null;
        }
        // Keep only the bridge and decoder lease while the feature is enabled.
        // Camera ownership remains tied to an active Turn.
        link.tick(keepService, Date.now());
    }
    function tick() {
        if (stopped || !timer) return;
        refresh();
        if (timer) current.poll(Date.now());
    }
    function change(key) {
        const moving = key === 'screen' ||
            ((key === 'centreCorner' || key === 'centreSize') && settings.get('screen') === 'centre');
        if ((key === 'hideDelay' || moving) && current && current.phase === 'holding') finish();
        refresh();
    }
    function describeStatus(enabled, online, state) {
        if (!enabled) return 'Off';
        if (!online) return 'Vehicle signal unavailable';
        if (reverse) return 'Reverse gear';
        if (current && current.reason) return BLOCKED_STATUS[current.reason];
        if (signalSide === 'both') return 'Hazard lights';
        if (mode(state) === 'busy' || (mode(state) === 'active' && !camera.requestedSide)) return 'Camera in use';
        if (!current) {
            if (camera.failed(null)) return 'Camera unavailable';
            return link.status === 'ready' ? 'Ready' : 'Waiting for video service';
        }
        if (link.status === 'offline' || link.status === 'waiting') return 'Waiting for video service';
        if (current.output[0] === 'C' && link.status === 'clusterFull') return 'Cluster video busy';
        if (current.phase === 'holding') return 'Closing soon';
        return current.visible ? 'Live video' : 'Waiting for camera';
    }
    const describe = v => v ? v.application + (v.perspective === undefined ? '' : '/' + v.perspective) +
        (v.mode !== undefined ? '/' + v.mode : '') : '-';
    function report(enabled, online, sample, target) {
        status = describeStatus(enabled, online, sample.state);
        const stage = status + ' side=' + (current ? current.side : '-') + ' display=' + target +
            ' output=' + (current ? current.output : '0') + ' service=' + link.status +
            (online ? '' : ' icamUp=' + icam.available + ' lightUp=' + (light.available && !waitingForLight) +
                ' gearUp=' + (gear.available && reverse !== undefined)) +
            (current && current.running && !sample.checked ? ' awaiting=XView3D' : '');
        if (stage === lastStage) return;
        lastStage = stage;
        log.info('Session ' + stage + ' icam=' + describe(samples.primary) + ' xv=' +
            (sample.missing ? 'missing' : describe(sample.secondary)) +
            ' attached=' + camera.attached + ' request=' + (camera.requestedSide || '-'));
    }
    const ready = Promise.all([
        signals.watch(ICAM, '1', { currentState(value) {
            const now = Date.now();
            samples.receive(value, now);
            if (current) current.received(value, now);
            refresh();
        } }, log, {
            onDisconnect() { samples.receive(null, Date.now()); refresh(); },
            onReadError() { if (current) current.onReadError(refresh); },
        }),
        signals.watch('de.bmw.body.Light', '1', { StatusFunctionsIndicators: signal }, log, {
            onDisconnect() { waitingForLight = true; refresh(); },
        }),
        signals.watch('de.bmw.infrastructure.VehicleInformation', '1', { DataPowerTrain2(v) {
            const selection = selectionOf(v.statusGearSelectionDrive);
            const next = selection && selection.stage === 'R';
            if (next !== reverse) { reverse = next; refresh(); }
        } }, log, { onDisconnect() { reverse = undefined; refresh(); } }),
        watchPower(signals, log, on => { power = on; refresh(); }),
    ]).then(subscriptions => {
        [icam, light, gear, lifecycle] = subscriptions;
        refresh();
    });
    async function stop() {
        stopped = true;
        finish();
        clearInterval(timer);
        const auxiliary = samples.watch(null);
        const closing = blindSpot.close();
        link.tick(false);
        const release = camera.shutdown();
        await ready;
        // Keep the proxy alive until a late registration has also been released.
        await Promise.all([closing, auxiliary, release.then(() => icam.shutdown()),
            light.shutdown(), gear.shutdown(), lifecycle && lifecycle.shutdown()]);
    }
    return {
        ready, change, stop,
        setPanic(on) { panic = on; refresh(); },
        snapshot: () => ({ turn: signalSide, status, blindSpot: blindSpot.current }),
    };
}
module.exports = { background };
