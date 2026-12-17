'use strict';
// The application owns the camera session. Simulate only the vehicle and display endpoints.
const { Route } = require('../tools/turn-view-assist-service/bridge');
const { centreLayout } = require('../tools/turn-view-assist-service/screens');

const area = { x: 108, y: 82, w: 1790, h: 638 };
const perspectives = { 3: 'left', 4: 'right' };

async function attach(hu, impl, publish) {
    const ctx = hu.ctx;
    const state = value => hu.feed('de.bmw.infotainment.video.cameraproxy.ICAM2Proxy', 'currentState', value);
    const turn = value => hu.feed('de.bmw.body.Light', 'StatusFunctionsIndicators', value);
    const gear = value => hu.feed('de.bmw.infrastructure.VehicleInformation', 'DataPowerTrain2',
        { statusGearSelectionDrive: value });
    const diagnostic = require('./blindspot').install(hu);
    const { geometry, centreGeometry } = require('../tools/turn-view-assist-service/warning');
    let side, cameraTimer;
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
            side = perspectives[args.desiredState.perspective];
            if (!side) throw new Error('Unsupported camera perspective');
            clearTimeout(cameraTimer);
            cameraTimer = setTimeout(() => state(args.desiredState), 30);
            break;
        case 'clientDetach':
            clearTimeout(cameraTimer);
            cameraTimer = setTimeout(() => state({ application: 'OFF' }), 10);
            break;
        default: throw new Error('Unsupported camera method ' + method);
        }
    };

    // HL/HR select a corner. The camera perspective supplies the side even during delayed hide.
    const route = new Route(cmd => ({
        frame(atlas, lamp, brightness) {
            if (this.visible && lamp === this.lamp && brightness === this.brightness) return;
            this.lamp = lamp;
            this.brightness = brightness;
            this.visible = true;
            const box = cmd[0] === 'H' ? centreLayout(area, cmd === 'HL') : null;
            const edge = !lamp ? null : box
                ? centreGeometry(lamp === 'L')
                : geometry(lamp === 'L', 480 / 408);
            publish({ t: 'tvaview', cmd, side, box, edge, brightness });
        },
        close() { publish({ t: 'tvaview', cmd: '0' }); },
    }), Date.now);
    route.connect(id => { if (id < 0) route.prepared(-id); });
    // Synthetic frames travel through the same readiness and expiry checks as decoded frames.
    let timer;
    function frame() {
        route.expire();
        route.frame(route.request, null);
    }
    const link = {
        prepare(side) {
            this.send(side === 'left' ? 'PL' : 'PR');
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
