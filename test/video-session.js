'use strict';
const assert = require('assert');
const path = require('path');
const EventEmitter = require('events');
const { Route } = require('../tools/turn-view-assist-service/bridge');

const flush = () => new Promise(resolve => setImmediate(resolve));

// Run the camera session against the real bridge, with simulated vehicle
// notifications, decoder frames and display visibility. Advance the clock
// without sleeping. Each step renews the same command as the 200 ms heartbeat.
async function drive(background, screen, scenario) {
    const clock = Date.now;
    let now = clock(), change, full = false;
    const start = now;
    const config = { enabled: true, screen, centreCorner: 'topLeft',
        centreSize: ['largeWindow', 'switchSize', 'cornerSize'].includes(scenario) ? 'large' : undefined, hideDelay: 2, sides: 'both' };
    const expectedCentre = () => 'H' + (config.centreCorner === 'topLeft' ? 'L' : 'R') +
        ({ small: '1', medium: '2', large: '3' }[config.centreSize] || '');
    const events = {}, calls = [], warnings = [], logs = [];
    const idle = { application: 'OFF' };
    const route = new Route(() => ({
        frame() { this.visible = !full; this.problem = full ? 'full' : null; },
        close() {},
    }), () => now);
    const connect = () => route.connect(id => { if (id < 0 && !scenario.startsWith('prepare')) route.prepared(-id); });
    connect();
    const link = {
        prepare(side) {
            this.send(side === 'left' ? 'PL' : 'PR');
            return route.armed;
        },
        command: '0', status: 'ready',
        send(command) {
            this.command = command;
            this.status = { P: 'ready', V: 'visible', R: 'ready', W: 'waiting', B: 'clusterFull' }[route.select(command)];
        },
        tick(enabled) { this.send(enabled ? this.command : '0'); },
    };
    const interval = global.setInterval;
    let tick;
    global.setInterval = (fn, ms) => {
        assert.strictEqual(ms, 200);
        tick = fn;
        return fn;
    };
    const retryCase = scenario.startsWith('retry');
    let attempts = 0, dispatch;
    const session = await background({
        app: new EventEmitter(), log: { info: msg => logs.push(msg), warn: msg => warnings.push(msg) }, onPanic() {},
        settings: { get: k => config[k], onChange(fn) { change = fn; } },
        signals: {
            async watch(name, instance, handlers) {
                Object.assign(events, handlers);
                if (name.endsWith('XView3D')) handlers.CurrentState(idle);
                return { available: true, shutdown() {} };
            },
            async call(proxy, method, args, timeout, whenIdle, valid) {
                if (retryCase && method === 'changeState') {
                    await Promise.resolve(); // Dispatch on the next native queue turn.
                    assert.strictEqual(args.desiredState.perspective, 3);
                    if (++attempts === 2 && scenario.startsWith('retryQueued')) {
                        await new Promise(resolve => { dispatch = resolve; });
                    }
                    if (!valid()) return;
                    calls.push(method);
                    if (attempts === 1 && scenario === 'retryConflict') {
                        await new Promise(resolve => { dispatch = resolve; });
                    }
                    if (attempts === 2 && scenario === 'retrySuccess')
                        setImmediate(() => events.currentState(args.desiredState));
                    return;
                }
                calls.push(method);
                if (method === 'clientAttach') return 42;
                assert.strictEqual(args.cookie, 42);
                const state = method === 'clientDetach' ? idle : args.desiredState;
                setImmediate(() => events.currentState(state));
            },
        },
    }, link);
    const gear = stage => events.DataPowerTrain2({ statusGearSelectionDrive: stage });
    const turn = events.StatusFunctionsIndicators;
    async function step(frames = false) {
        now += 200;
        route.expire();
        if (frames) route.frame(route.request, null);
        tick();
        if ((now - start) % 1000 === 0) events.CurrentState(idle);
        await flush();
    }
    async function advance(count, frames) {
        for (let i = 0; i < count; i++) await step(frames);
    }
    try {
        Date.now = () => now;
        gear('_1');
        events.currentState(idle);
        await flush();
        turn(scenario === 'dualField' ? { controlIndicateDirection: '1' } : 7);
        assert.strictEqual(session.snapshot().turn, 'left');
        await flush();
        if (scenario.startsWith('prepare')) {
            await advance(3, true);
            const previous = route.request;
            assert.strictEqual(route.command, 'PL');
            assert.strictEqual(route.screen, null);
            assert.deepStrictEqual(calls, ['clientAttach']);
            if (['prepareRestart', 'prepareExpiredRestart', 'prepareParkingRestart'].includes(scenario)) {
                if (scenario === 'prepareExpiredRestart') {
                    await advance(12);
                    assert.strictEqual(warnings.filter(s => s.includes('preparation timeout')).length, 1);
                }
                if (scenario === 'prepareParkingRestart') events.currentState({ application: 'RFK' });
                for (let i = 0; i < 2; ++i) {
                    route.disconnect();
                    await advance(3);
                    connect();
                    turn(7);
                    await advance(6, true);
                }
                assert.deepStrictEqual(calls, ['clientAttach', 'clientDetach']);
                assert.strictEqual(route.command, '0');
                assert.strictEqual(route.screen, null);
                const opposite = scenario === 'prepareRestart';
                if (!opposite) turn(0);
                turn(opposite ? 8 : 7);
                await advance(3);
                assert.strictEqual(route.command, opposite ? 'PR' : 'PL');
                route.prepared(route.request);
                await advance(4, true);
                assert.strictEqual(session.snapshot().status, 'Live video');
                assert.strictEqual(calls.filter(c => c === 'changeState').length, 1);
                return;
            }
            if (scenario === 'prepareTimeout') {
                await advance(18, true);
                assert.strictEqual(warnings.filter(s => s.includes('preparation timeout')).length, 1);
            } else if (scenario === 'prepareOpposite') {
                turn(8);
                await advance(2, true);
                assert.strictEqual(route.command, 'PR');
                route.prepared(previous);
                await step(true);
                assert(!calls.includes('changeState'));
                route.prepared(route.request);
                await advance(4, true);
                assert.strictEqual(route.command, screen === 'cluster' ? 'CR' : expectedCentre());
                assert.strictEqual(session.snapshot().status, 'Live video');
                return;
            } else if (scenario === 'prepareReverse') gear('R');
            else if (scenario === 'prepareParking') events.currentState({ application: 'RFK' });
            else turn(0);
            route.prepared(previous);
            await advance(4, true);
            assert.strictEqual(route.command, '0');
            assert.strictEqual(route.screen, null);
            assert(!calls.includes('changeState'));
            return;
        }
        if (retryCase) {
            const original = ['clientAttach', 'changeState'];
            await advance(4);
            assert.deepStrictEqual(calls, original);
            await step(); // only XView3D refreshed
            assert.deepStrictEqual(calls, original);
            if (scenario === 'retryConflict') {
                // The first call is in flight when the two providers disagree.
                events.currentState({ application: 'DR_ACTIVE', perspective: 3 });
                events.CurrentState({ application: 'DR_ACTIVE', perspective: 4 });
                dispatch();
                await flush();
                await advance(6);
                events.currentState(idle);
                events.CurrentState(idle);
                turn(7);
                await advance(6, true);
                assert.deepStrictEqual(calls, original.concat('clientDetach'));
                assert.strictEqual(route.command, '0');
                return;
            }
            if (scenario === 'retryZero') {
                events.currentState({ application: 'DR_ACTIVE', perspective: 0 });
                await advance(20);
                assert.deepStrictEqual(calls, original.concat('clientDetach'));
                assert(logs.some(s => s.includes('icam=DR_ACTIVE/0')));
                return;
            }
            if (scenario !== 'retryStale') events.currentState(idle);
            await Promise.resolve();
            if (scenario.startsWith('retryQueued')) {
                assert(dispatch);
                if (scenario === 'retryQueuedMatch') events.currentState({ application: 51, perspective: 3 });
                else if (scenario === 'retryQueuedCancel') turn(0);
                else if (scenario === 'retryQueuedHazard') turn(1);
                else if (scenario === 'retryQueuedParking') events.CurrentState({ application: 'TOPREARVIEW' });
                else gear('R');
                dispatch();
                await flush();
                await advance(4, true);
                assert.strictEqual(calls.filter(c => c === 'changeState').length, 1);
                assert.strictEqual(route.command, scenario === 'retryQueuedMatch' ? (screen === 'cluster' ? 'CL' : expectedCentre()) : '0');
                return;
            }
            await flush();
            if (scenario === 'retrySuccess') {
                await advance(6, true);
                assert.strictEqual(session.snapshot().status, 'Live video');
                assert.deepStrictEqual(calls, original.concat('changeState'));
                assert(logs.some(s => s.includes('attempt=2')));
                assert.strictEqual(logs.filter(s => s.includes('Live video')).length, 1);
                return;
            }
            await advance(9);
            assert(!calls.includes('clientDetach'));
            await step();
            assert.deepStrictEqual(calls, original.concat(scenario === 'retryStale' ? [] : ['changeState'], 'clientDetach'));
            assert.strictEqual(warnings.length, 1);
            assert(warnings[0].includes('Camera confirmation timeout'));
            await advance(20);
            assert.strictEqual(attempts, scenario === 'retryStale' ? 1 : 2);
            return;
        }
        await step();
        assert.strictEqual(route.command, screen === 'cluster' ? 'CL' : expectedCentre());
        if (scenario === 'restart') {
            // One continuous signal. Decoder quits before producing a picture.
            for (let i = 0; i < 4; i++) {
                await advance(4);
                route.disconnect();
                await advance(5);
                connect();
                await advance(3);
            }
        } else {
            await advance(2, true);
            assert.strictEqual(session.snapshot().status, 'Live video');
            if (scenario === 'dualField') {
                const id = route.request;
                turn({ activeFunctionIndicateDirection: 9, controlIndicateDirection: 1 });
                turn({ activeFunctionIndicateDirection: 'TIPPBLINKEN_LINKS', controlIndicateDirection: 0 });
                await advance(2, true);
                assert.strictEqual(session.snapshot().status, 'Live video');
                assert.strictEqual(route.request, id);
                assert.deepStrictEqual(calls, ['clientAttach', 'changeState']);
                assert.deepStrictEqual(logs.filter(s => s.startsWith('Indicators ')),
                    ['Indicators active=- control=1 side=left']);
                turn({ activeFunctionIndicateDirection: 0, controlIndicateDirection: 1 });
                assert.strictEqual(session.snapshot().status, 'Closing soon');
                turn({ activeFunctionIndicateDirection: 9, controlIndicateDirection: '8' });
                assert.strictEqual(session.snapshot().status, 'Hazard lights');
                assert(logs.includes('Indicators active=9 control=8 side=both'));
                assert.strictEqual(route.command, '0');
                await flush();
                // Once the camera reports OFF, the client is released and
                // remains detached until a new real turn.
                assert.deepStrictEqual(calls, ['clientAttach', 'changeState', 'clientDetach']);
                return;
            }
            if (scenario === 'sameSideResume') {
                turn(0);
                assert.strictEqual(session.snapshot().status, 'Closing soon');
                const id = route.request;
                turn(7);
                await advance(12, true);
                assert.strictEqual(session.snapshot().status, 'Live video');
                assert.strictEqual(route.request, id);
                assert.deepStrictEqual(calls, ['clientAttach', 'changeState']);
                return;
            }
            if (scenario === 'longSignal') {
                while (now - start < 45000) await step(true);
                assert.strictEqual(session.snapshot().status, 'Live video');
                await step(true);
                assert.strictEqual(session.snapshot().turn, null);
                assert.strictEqual(route.command, '0');
                assert.strictEqual(calls.filter(c => c === 'changeState').length, 1);
                assert(calls.includes('clientDetach'));
                return;
            }
            await advance(3);
            assert.strictEqual(route.screen, null);
            if (scenario === 'parking') {
                events.currentState({ application: 'TOPREARVIEW' });
                await advance(18);
                assert.deepStrictEqual(calls, ['clientAttach', 'changeState', 'clientDetach']);
                assert.strictEqual(route.command, '0');
                assert.deepStrictEqual(warnings, []);
                return;
            }
            if (scenario === 'opposite') {
                await advance(10);
                turn(8);
                await advance(7);
                await advance(3, true);
                assert.strictEqual(session.snapshot().status, 'Live video');
                assert.strictEqual(route.command, screen === 'cluster' ? 'CR' : expectedCentre());
                assert.deepStrictEqual(warnings, []);
                return;
            }
            if (scenario === 'recover') {
                await advance(8);
                await advance(20, true);
                assert.strictEqual(session.snapshot().status, 'Live video');
                assert.deepStrictEqual(calls, ['clientAttach', 'changeState']);
                turn(0);
                gear('R');
                assert.strictEqual(route.command, '0');
                await flush();
                assert.strictEqual(calls.pop(), 'clientDetach');
                assert.deepStrictEqual(warnings, []);
                return;
            }
            if (scenario === 'switch') {
                await advance(10);
                config.screen = screen === 'cluster' ? 'centre' : 'cluster';
                change('screen');
                await advance(7);
                full = config.screen === 'cluster';
                await advance(28, true);
                full = false;
                await advance(2, true);
                assert.strictEqual(session.snapshot().status, 'Live video');
                assert.deepStrictEqual(warnings, []);
                return;
            }
            if (scenario === 'switchSize') {
                await advance(10);
                config.screen = screen === 'cluster' ? 'centre' : 'cluster';
                change('screen');
                await advance(7);
                if (screen === 'cluster') assert.strictEqual(route.command, 'HL3');
                return;
            }
            if (scenario === 'cornerSize') {
                if (screen !== 'centre') return;
                config.centreSize = 'small';
                change('centreSize');
                await step(true);
                assert.strictEqual(route.command, 'HL3');
                config.centreCorner = 'topRight';
                change('centreCorner');
                await step(true);
                assert.strictEqual(route.command, 'HR3');
                return;
            }
            if (scenario === 'reverse') {
                gear('R');
                events.currentState({ application: 'RFK' });
                await advance(20);
                assert.strictEqual(route.command, '0');
                assert.deepStrictEqual(warnings, []);
                assert.deepStrictEqual(calls, ['clientAttach', 'changeState', 'clientDetach']);
                return;
            }
            await advance(16);
        }
        assert.strictEqual(route.command, '0', scenario);
        assert.strictEqual(calls[calls.length - 1], 'clientDetach');
        assert.strictEqual(warnings.length, 1);
        const count = calls.length;
        turn(7);
        await advance(20, true);
        assert.strictEqual(calls.length, count, 'same turn acquired the camera again');
        turn(0);
        await flush();
        turn(8);
        await advance(4, true);
        assert.strictEqual(session.snapshot().status, 'Live video');
        assert.strictEqual(route.command, screen === 'cluster' ? 'CR' : expectedCentre());
    } finally {
        global.setInterval = interval;
        Date.now = clock;
        await session.stop();
    }
}

module.exports = async function videoSession(root) {
    const { background } = require(path.join(root, 'session'));
    const failures = [];
    const scenarios = ['prepareRestart', 'prepareExpiredRestart', 'prepareParkingRestart',
            'prepareTimeout', 'prepareOpposite', 'prepareReverse', 'prepareParking', 'prepareCancel',
            'dualField', 'largeWindow', 'sameSideResume', 'longSignal', 'restart', 'stall', 'recover', 'reverse', 'switch', 'switchSize', 'cornerSize', 'parking', 'opposite',
            'retrySuccess', 'retryStale', 'retryTimeout', 'retryQueuedMatch', 'retryQueuedReverse',
            'retryQueuedCancel', 'retryQueuedHazard', 'retryQueuedParking', 'retryZero', 'retryConflict'];
    for (const screen of ['cluster', 'centre']) {
        for (const scenario of scenarios) {
            try { await drive(background, screen, scenario); }
            catch (e) { failures.push(screen + ' ' + scenario + ': ' + e.stack); }
        }
    }
    if (failures.length) throw new Error(failures.join('\n'));
    console.log('OK: ' + 2 * scenarios.length + ' video session scenarios');
};
