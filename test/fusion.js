'use strict';
const assert = require('assert');
const path = require('path');
const EventEmitter = require('events');

const settle = () => new Promise(resolve => setImmediate(resolve));
const { active, idle, mosaic } = require('./camera-fixture');

// Exercise the session with real Turn and Camera ownership. No test image is
// substituted for a native frame here; only the display lease is acknowledged.
module.exports = async function fusion(root) {
    const { background } = require(path.join(root, 'session'));
    const { prepareCommand } = require(path.join(root, 'link'));
    const clock = Date.now;
    let now = clock(), change;
    const config = { enabled: true, screen: 'centre', centreCorner: 'topRight', centreSize: 'medium',
        sides: 'both', hideDelay: 1 };
    const events = {}, views = [], commands = [];
    let attached = false, observed = idle;
    const reads = [];
    const link = {
        status: 'ready', tick() {},
        prepare(side) { this.send(prepareCommand(side)); return true; },
        send(command) {
            commands.push(command);
            this.status = /^[CH]/.test(command) ? 'visible' : 'ready';
        },
    };
    const session = await background({
        app: new EventEmitter(), log: { info() {}, warn() {} }, onPanic() {},
        settings: {
            get(key) {
                assert(!['fusion', 'cameraView'].includes(key), 'camera input is not configurable');
                return config[key];
            },
            onChange(fn) { change = fn; },
        },
        signals: {
            async watch(name, instance, handlers) {
                Object.assign(events, handlers);
                if (name.endsWith('XView3D')) handlers.CurrentState(idle);
                const sub = { available: true, shutdown() {} };
                if (name.endsWith('.ICAM2Proxy')) {
                    sub.refresh = options => {
                        reads.push(options);
                        Promise.resolve().then(() => handlers.currentState(observed));
                    };
                }
                return sub;
            },
            async call(proxy, method, args, timeout, whenIdle, valid) {
                await Promise.resolve(); // dispatch on the native queue
                if (valid && !valid()) return;
                if (method === 'clientAttach') {
                    assert.strictEqual(attached, false);
                    attached = true;
                    return 21;
                }
                assert.strictEqual(args.cookie, 21);
                assert(attached);
                if (method === 'changeState') views.push(args.desiredState);
                if (method === 'clientDetach') attached = false;
            },
        },
    }, link);
    const set = (key, value) => { config[key] = value; change(key); };
    const gear = value => events.DataPowerTrain2({ statusGearSelectionDrive: value });
    const turn = events.StatusFunctionsIndicators;
    const camera = state => { ++now; observed = state; events.currentState(state); };
    const last = () => commands.at(-1);
    async function request(side) {
        turn(0);
        camera(idle);
        turn(side);
        await settle();
    }
    async function withdrawn() {
        assert.strictEqual(last(), '0');
        await settle();
        assert(!attached);
    }
    try {
        Date.now = () => now;
        camera(idle);
        for (const stage of ['R', 2, undefined]) {
            gear(stage);
            turn(7);
            await settle();
            assert(!attached);
            assert.strictEqual(views.length, 0);
        }
        gear('_1');
        turn(7);
        await settle();
        assert.deepStrictEqual(views, [mosaic]);
        assert.deepStrictEqual(reads, [{ fresh: true }, { fresh: true }]);
        assert.strictEqual(last(), 'PLF');
        events.CurrentState(active(9)); // XView3D alone cannot grant fusion
        assert.strictEqual(last(), 'PLF');
        // The post-acceptance notification is fresh even in the same millisecond.
        events.currentState({ application: 51, mode: 50, perspective: 10 });
        assert.strictEqual(last(), 'HR2FL');
        for (const perspective of [7, 9, 10]) {
            camera(active(perspective));
            for (const other of [7, 9, 10]) {
                events.CurrentState(active(other));
                assert.strictEqual(session.snapshot().status, 'Live video');
            }
        }
        assert.strictEqual(reads.length, 2, 'no extra reads on notifications');
        assert.deepStrictEqual(commands, ['PLF', 'HR2FL']);
        turn(8);
        assert.strictEqual(last(), '0');
        camera(idle);
        await settle();
        assert.deepStrictEqual(views, [mosaic, mosaic]);
        assert.strictEqual(last(), 'PRF');
        camera(active(9));
        assert.strictEqual(last(), 'HR2FR');
        set('screen', 'cluster');
        assert.strictEqual(last(), 'CRFR');
        for (const stage of ['N', 'NP', 4, 3, 'P']) {
            gear(stage);
            assert.strictEqual(last(), 'CRFR');
        }
        turn(0);
        gear('R');
        await withdrawn();

        gear('_1');
        for (const state of [active(3), active(4), active(8),
            { ...mosaic, mode: 'MODE_OFFROAD' }, { application: 'DR_ACTIVE', perspective: 9 }]) {
            await request(7);
            assert.strictEqual(last(), 'PLF');
            events.CurrentState(mosaic);
            camera(state);
            await withdrawn();
            assert.strictEqual(session.snapshot().status, 'Camera unavailable');
            await request(7);
            camera(mosaic);
            events.CurrentState(state);
            await withdrawn();
        }
        assert(views.every(view => view.perspective === 7));
        await request(7);
        camera(mosaic);
        assert.strictEqual(last(), 'CLFL');
        now += 2000;
        events.CurrentState(mosaic); // stale proxy cannot renew a grant
        await withdrawn();

        // A different client already owns a single camera. No preemption,
        // even if its perspective belongs to a previous app version.
        turn(0);
        camera(active(3));
        assert.strictEqual(session.snapshot().status, 'Camera in use');
        const owned = views.length;
        turn(7);
        await settle();
        assert.strictEqual(session.snapshot().status, 'Camera in use');
        assert.strictEqual(views.length, owned);
        assert(!attached);

        // No intervening tick between the deadline and the first valid grant.
        await request(7);
        now += 1800;
        events.CurrentState(mosaic);
        now += 1210;
        events.currentState(mosaic);
        await withdrawn();
        assert.strictEqual(session.snapshot().status, 'Camera unavailable');

        // Neither a setting change nor a new sample can undo a parking takeover.
        await request(7);
        camera(mosaic);
        events.CurrentState({ application: 'RFK' });
        await withdrawn();
        const blocked = views.length;
        camera(idle);
        set('sides', 'left');
        turn(7);
        await settle();
        assert.strictEqual(session.snapshot().status, 'Camera in use');
        assert.strictEqual(views.length, blocked);
        assert(!attached);

        set('sides', 'both');
        await request(8);
        assert.deepStrictEqual(views.at(-1), mosaic);
        camera(active(10));
        assert.strictEqual(last(), 'CRFR');
        turn(0);
        assert.strictEqual(last(), 'CRFR');
        const held = views.length;
        turn(8);
        assert.strictEqual(views.length, held);
        assert.strictEqual(last(), 'CRFR');

        // A cluster refusal can switch displays without changing the view.
        link.status = 'clusterUnavailable';
        turn(8);
        await withdrawn();
        camera(idle);
        set('screen', 'centre');
        await settle();
        assert.strictEqual(last(), 'PRF');
        camera(mosaic);
        assert.strictEqual(last(), 'HR2FR');
        gear(undefined);
        await withdrawn();

        gear('_1');
        await request(7);
        assert.strictEqual(last(), 'PLF');
        camera({ application: 'RFK' });
        await withdrawn();
        assert.strictEqual(session.snapshot().status, 'Camera in use');
        for (const request of views) assert.deepStrictEqual(request, mosaic);
    } finally {
        Date.now = clock;
        await session.stop();
    }
};
