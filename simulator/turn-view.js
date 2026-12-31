'use strict';
// The application owns the camera session. Simulate only the vehicle and display endpoints.
const { prepareCommand } = require('../apps/turn_view_assist/link');
const { Route } = require('../tools/turn-view-assist-service/bridge');
const { centreLayout } = require('../tools/turn-view-assist-service/screens');
const { W, H } = require('../tools/turn-view-assist-service/frames');

const area = { x: 108, y: 82, w: 1790, h: 638 };
const sides = { L: 'left', R: 'right' };

async function attach(hu, impl, publish) {
    const ctx = hu.ctx;
    const state = value => hu.feed('de.bmw.infotainment.video.cameraproxy.ICAM2Proxy', 'currentState', value);
    const turn = value => hu.feed('de.bmw.body.Light', 'StatusFunctionsIndicators', value);
    const gear = value => hu.feed('de.bmw.infrastructure.VehicleInformation', 'DataPowerTrain2',
        { statusGearSelectionDrive: value });
    const diagnostic = require('./blindspot').install(hu);
    const { geometry, centreGeometry, pulse } = require('../tools/turn-view-assist-service/warning');
    let cameraTimer;
    ctx.signals.call = async (proxy, method, args, timeout, whenIdle, canDispatch) => {
        if (whenIdle && !whenIdle()) return 'BUSY';
        if (canDispatch) {
            await Promise.resolve();
            if (!canDispatch()) return;
        }
        switch (method) {
        case 'sendTasuRequest': return diagnostic(args);
        case 'clientAttach': return 11;
        case 'changeState':
            if (args.desiredState.perspective !== 7) throw new Error('Unsupported camera perspective');
            clearTimeout(cameraTimer);
            // The simulator has no proxy refresh. Keep the grant fresh until detach.
            cameraTimer = setTimeout(function confirm() {
                cameraTimer = setTimeout(confirm, 1000);
                state(args.desiredState);
            }, 30);
            break;
        case 'clientDetach':
            clearTimeout(cameraTimer);
            cameraTimer = setTimeout(() => state({ application: 'OFF' }), 10);
            break;
        default: throw new Error('Unsupported camera method ' + method);
        }
    };

    // The decoder command selects the preview side. HL/HR only select a corner.
    let side, warning = '', started;
    const route = new Route(cmd => ({
        frame() {
            const brightness = !warning ? 0 : warning[1] === '1' ? 1 : pulse(Date.now() - started);
            const lamp = brightness ? warning[0] : '';
            if (this.visible && lamp === this.lamp && brightness === this.brightness) return;
            this.lamp = lamp;
            this.brightness = brightness;
            this.visible = true;
            const box = cmd[0] === 'H' ? centreLayout(area, cmd[1] === 'L', ({ '1': 'small', '2': 'medium', '3': 'large' })[cmd[2]]) : null;
            const edge = !lamp ? null : box
                ? centreGeometry(lamp === 'L')
                : geometry(lamp === 'L', 480 / H);
            publish({ t: 'tvaview', cmd, side, box, edge, brightness, width: W, height: H });
        },
        close() { publish({ t: 'tvaview', cmd: '0' }); },
    }), Date.now);
    // The simulated decoder receives the same warning level and phase as the native one.
    route.connect((id, command, lamp, phase, fusion) => {
        side = sides[fusion];
        warning = lamp;
        started = Date.now() - phase;
        if (id < 0) route.prepared(-id);
    });
    // Synthetic frames travel through the same readiness and expiry checks as decoded frames.
    let timer;
    function frame() {
        route.expire();
        route.frame(route.request, null);
    }
    const link = {
        prepare(side) {
            this.send(prepareCommand(side));
            return route.armed;
        },
        status: 'ready',
        tick(enabled) { this.send(enabled ? route.command : '0'); },
        warning(code) { if (route.command !== '0') route.select(route.command, code); },
        send(cmd) {
            if (cmd === '0') {
                clearInterval(timer);
                timer = null;
            } else if (!timer) {
                timer = setInterval(frame, 33);
                timer.unref();
            }
            this.status = route.select(cmd, cmd === route.command ? route.lamp : '') === 'V' ? 'visible' : 'ready';
        },
    };
    ctx.background = await impl.background(ctx, link);
    hu.simulate = value => {
        if (value === 'R') { turn(0); gear('R'); }
        else { gear('P'); turn(Number(value)); }
        hu.log.info('Simulated signal ' + value);
    };
    state({ application: 'OFF' });
    hu.simulate('0');
}

module.exports = { attach };
