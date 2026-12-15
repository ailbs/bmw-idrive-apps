'use strict';
const { turnOf } = require('./indicators');
const { Camera, mode } = require('./camera');
const { Link } = require('./link');
const { selectionOf } = require('./kit/car');
const { watchPower } = require('./kit/condition');

const ICAM = 'de.bmw.infotainment.video.cameraproxy.ICAM2Proxy';
async function background({ app, signals, settings, onPanic, log }, link = new Link(log)) {
    let state, turn = null, since = 0, reverse = false, panic = false, power = true, stopped = false;
    const watches = [];
    const camera = new Camera((method, args) => signals.call(icam.proxy, method, args, 2500),
        (command) => link.send(command), log);
    let status = 'Off', hold = null;
    function endHold() {
        if (!hold) return;
        clearTimeout(hold.timer);
        hold = null;
    }
    function signal(v) {
        const next = turnOf(v);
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
        const online = watches.every((s) => s.available);
        if (!icam.available) state = null;
        const ready = link.status === 'ready' || link.status === 'visible';
        const sides = settings.get('sides');
        if (!online || !enabled || reverse || now - since > 45000) {
            turn = null;
            endHold();
        }
        if (hold && link.status !== 'visible') endHold();
        const direction = hold ? hold.side : turn;
        const side = direction !== 'both' && (sides === 'both' || sides === direction) ? direction : null;
        camera.update(enabled && online && ready && !reverse, side, settings.get('screen'), state, now);
        if (camera.output === '0') endHold();
        status = !enabled ? 'Off' : !online ? 'Vehicle signal unavailable' : reverse ? 'Reverse gear' :
            !ready ? 'Waiting for video service' : camera.failed ? 'Camera unavailable' :
            turn === 'both' ? 'Hazard lights' : mode(state) === 'busy' ||
            (mode(state) === 'active' && !camera.request) ? 'Camera in use' :
            hold ? 'Closing soon' : camera.output !== '0' && link.status === 'visible' ? 'Live video' :
            side || camera.cookie === null ? 'Waiting for camera' : 'Ready';
    }
    const [icam, light, gear, lifecycle] = await Promise.all([
        signals.watch(ICAM, '1', { currentState(v) { state = v; refresh(); } }, log, { pollMs: 1000 }),
        signals.watch('de.bmw.body.Light', '1', { StatusFunctionsIndicators: signal }, log),
        signals.watch('de.bmw.infrastructure.VehicleInformation', '1', { DataPowerTrain2(v) {
            const selection = selectionOf(v.statusGearSelectionDrive);
            const next = !!selection && selection.stage === 'R';
            if (next !== reverse) { reverse = next; refresh(); }
        } }, log),
        watchPower(signals, log, (on) => { power = on; refresh(); }),
    ]);
    watches.push(icam, light, gear);
    onPanic((on) => { panic = on; refresh(); });
    settings.onChange((key) => {
        if (key === 'hideDelay' || key === 'screen') endHold();
        refresh();
    });
    const tick = () => {
        refresh();
        link.tick(settings.get('enabled') && !panic && power, Date.now());
    };
    const timer = setInterval(tick, 200);
    tick();
    async function stop() {
        if (stopped) return;
        stopped = true;
        clearInterval(timer);
        endHold();
        link.tick(false);
        await camera.pending;
        camera.update(false, null, null, state, Date.now());
        await camera.pending;
        if (lifecycle) watches.push(lifecycle);
        await Promise.all(watches.map((sub) => sub.shutdown()));
    }
    app.on('shutdown', stop);
    process.once('SIGTERM', () => stop().then(() => process.exit(0)));
    return { snapshot: () => ({ turn, status }) };
}
module.exports = { background };
