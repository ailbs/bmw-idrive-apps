'use strict';
const assert = require('assert');
const path = require('path');
const EventEmitter = require('events');
const { Route } = require('../tools/turn-view-assist-service/bridge');
const { active, idle, mosaic } = require('./camera-fixture');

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
    const expectedCentre = (side = 'L') => 'H' + (config.centreCorner === 'topLeft' ? 'L' : 'R') +
        ({ small: '1', medium: '2', large: '3' }[config.centreSize] || '') + 'F' + side;
    const events = {}, calls = [], warnings = [], logs = [];
    let primary = idle, pendingState;
    function report(state) {
        primary = state;
        events.currentState(state);
    }
    const route = new Route(() => ({
        frame() { this.visible = !full; this.problem = full ? 'full' : null; },
        close() {},
    }), () => now);
    const connect = () => route.connect(id => { if (id < 0 && !scenario.startsWith('prepare')) route.prepared(-id); });
    connect();
    const link = {
        prepare(side) {
            this.send(side === 'left' ? 'PLF' : 'PRF');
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
                if (scenario === 'staleDispatch' && method === 'changeState') {
                    await new Promise(resolve => { dispatch = resolve; });
                    if (!valid()) return;
                }
                if (retryCase && method === 'changeState') {
                    await Promise.resolve(); // Dispatch on the next native queue turn.
                    assert.deepStrictEqual(args.desiredState, mosaic);
                    if (++attempts === 2 && scenario.startsWith('retryQueued')) {
                        await new Promise(resolve => { dispatch = resolve; });
                    }
                    if (!valid()) return;
                    calls.push(method);
                    if (attempts === 1 && scenario === 'retryConflict') {
                        await new Promise(resolve => { dispatch = resolve; });
                    }
                    if (attempts === 2 && scenario === 'retrySuccess')
                        pendingState = args.desiredState;
                    return;
                }
                calls.push(method);
                if (method === 'clientAttach') return 42;
                assert.strictEqual(args.cookie, 42);
                if (method === 'clientDetach') {
                    pendingState = null;
                    setImmediate(() => report(idle));
                } else if (scenario === 'sameClock') {
                    await Promise.resolve();
                    assert(valid());
                    report(mosaic); // inside changeState, before the reply
                } else pendingState = args.desiredState;
            },
        },
    }, link);
    const gear = stage => events.DataPowerTrain2({ statusGearSelectionDrive: stage });
    const turn = events.StatusFunctionsIndicators;
    async function step(frames = false) {
        now += 200;
        // A new state sample arrives after the response, on a later clock tick.
        if (pendingState) {
            report(pendingState);
            pendingState = null;
        }
        route.expire();
        if (frames) route.frame(route.request, null);
        tick();
        if ((now - start) % 1000 === 0) {
            if (!scenario.startsWith('secondary')) events.CurrentState(idle);
            if (primary.application === 'DR_ACTIVE') report(primary);
        }
        await flush();
    }
    async function advance(count, frames) {
        for (let i = 0; i < count; i++) await step(frames);
    }
    try {
        Date.now = () => now;
        gear('_1');
        report(idle);
        await flush();
        turn(scenario === 'dualField' ? { controlIndicateDirection: '1' } : 7);
        assert.strictEqual(session.snapshot().turn, 'left');
        await flush();
        if (scenario === 'staleDispatch') {
            // Queueing passed on a fresh idle sample. Dispatch must check again,
            // even with no heartbeat between the expiry and the SDK call.
            now += 1000;
            events.CurrentState(idle);
            now += 1000;
            dispatch();
            await flush();
            assert.deepStrictEqual(calls, ['clientAttach', 'clientDetach']);
            assert.strictEqual(route.command, '0');
            return;
        }
        if (scenario === 'sameClock') {
            assert.deepStrictEqual(calls, ['clientAttach', 'changeState']);
            assert.strictEqual(route.command, 'PLF', 'the pre-reply sample must not authorize a frame');
            events.CurrentState(mosaic);
            assert.strictEqual(route.command, 'PLF', 'secondary activity cannot renew an old primary sample');
            report(mosaic);
            assert.strictEqual(route.command, screen === 'cluster' ? 'CLFL' : expectedCentre());
            assert.strictEqual(now, start);
            assert(logs.includes('Camera left changeState returned, attempt=1 perspective=7'));
            return;
        }
        if (scenario.startsWith('prepare')) {
            await advance(3, true);
            const previous = route.request;
            assert.strictEqual(route.command, 'PLF');
            assert.strictEqual(route.screen, null);
            assert.deepStrictEqual(calls, ['clientAttach']);
            if (scenario === 'prepareStale') {
                await advance(8); // 2200 ms. Only the secondary has newer samples.
                route.prepared(previous);
                tick();
                await flush();
                assert.deepStrictEqual(calls, ['clientAttach']);
                report(idle);
                await flush();
                assert.deepStrictEqual(calls, ['clientAttach', 'changeState']);
                await advance(3, true);
                assert.strictEqual(session.snapshot().status, 'Live video');
                return;
            }
            if (['prepareRestart', 'prepareExpiredRestart', 'prepareParkingRestart'].includes(scenario)) {
                if (scenario === 'prepareExpiredRestart') {
                    await advance(12);
                    assert.strictEqual(warnings.filter(s => s.includes('preparation timeout')).length, 1);
                }
                if (scenario === 'prepareParkingRestart') report({ application: 'RFK' });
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
                report(idle); // The previous turn's idle sample has expired.
                await advance(3);
                assert.strictEqual(route.command, opposite ? 'PRF' : 'PLF');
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
                assert.strictEqual(route.command, 'PRF');
                route.prepared(previous);
                await step(true);
                assert(!calls.includes('changeState'));
                route.prepared(route.request);
                await advance(4, true);
                assert.strictEqual(route.command, screen === 'cluster' ? 'CRFR' : expectedCentre('R'));
                assert.strictEqual(session.snapshot().status, 'Live video');
                return;
            } else if (scenario === 'prepareReverse') gear('R');
            else if (scenario === 'prepareParking') report({ application: 'RFK' });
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
                report(mosaic);
                events.CurrentState(active(4));
                dispatch();
                await flush();
                await advance(6);
                report(idle);
                events.CurrentState(idle);
                turn(7);
                await advance(6, true);
                assert.deepStrictEqual(calls, original.concat('clientDetach'));
                assert.strictEqual(route.command, '0');
                return;
            }
            if (scenario === 'retryZero') {
                report(active(0));
                await advance(20);
                assert.deepStrictEqual(calls, original.concat('clientDetach'));
                assert(logs.some(s => s.includes('icam=DR_ACTIVE/0')));
                return;
            }
            if (scenario !== 'retryStale') report(idle);
            await Promise.resolve();
            if (scenario.startsWith('retryQueued')) {
                assert(dispatch);
                if (scenario === 'retryQueuedMatch') report({ application: 51, mode: 50, perspective: 9 });
                else if (scenario === 'retryQueuedCancel') turn(0);
                else if (scenario === 'retryQueuedHazard') turn(1);
                else if (scenario === 'retryQueuedParking') events.CurrentState({ application: 'TOPREARVIEW' });
                else gear('R');
                dispatch();
                await flush();
                await advance(4, true);
                assert.strictEqual(calls.filter(c => c === 'changeState').length, 1);
                assert.strictEqual(route.command, scenario === 'retryQueuedMatch' ? (screen === 'cluster' ? 'CLFL' : expectedCentre()) : '0');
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
        assert.strictEqual(route.command, screen === 'cluster' ? 'CLFL' : expectedCentre());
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
            if (scenario.startsWith('secondary')) {
                const first = route.request;
                await advance(7, true); // 2000 ms. ICAM still confirms the same request.
                assert.strictEqual(now - start, 2000);
                assert.strictEqual(route.command, '0');
                assert.strictEqual(route.screen, null);
                assert.deepStrictEqual(calls, ['clientAttach', 'changeState']);
                if (scenario === 'secondaryLate') {
                    now++;
                    events.CurrentState(mosaic);
                    assert.notStrictEqual(route.request, first);
                    assert.strictEqual(route.command, screen === 'cluster' ? 'CLFL' : expectedCentre());
                    now += 150;
                    route.frame(first, null);
                    assert(!route.screen);
                    await advance(2, true);
                    assert.strictEqual(session.snapshot().status, 'Live video');
                    assert.deepStrictEqual(calls, ['clientAttach', 'changeState']);
                    return;
                }
                if (scenario === 'secondaryPreparing') {
                    route.connect(() => {}); // Resume awaits a new receiver acknowledgement.
                    events.CurrentState(mosaic);
                    assert.strictEqual(route.command, 'PLF');
                    const resume = route.request;
                    events.CurrentState({ application: 'RFK' });
                    route.prepared(resume);
                }
                if (scenario === 'secondaryTimeout') await advance(5, true);
                if (scenario === 'secondaryParking') events.CurrentState({ application: 'RFK' });
                if (scenario === 'secondaryRelease') report(idle);
                events.CurrentState(mosaic);
                turn(7);
                await flush();
                assert.deepStrictEqual(calls, ['clientAttach', 'changeState', 'clientDetach']);
                assert.strictEqual(route.command, '0');
                return;
            }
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
                report({ application: 'TOPREARVIEW' });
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
                assert.strictEqual(route.command, screen === 'cluster' ? 'CRFR' : expectedCentre('R'));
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
                if (screen === 'cluster') assert.strictEqual(route.command, 'HL3FL');
                return;
            }
            if (scenario === 'cornerSize') {
                if (screen !== 'centre') return;
                config.centreSize = 'small';
                change('centreSize');
                await step(true);
                assert.strictEqual(route.command, 'HL3FL');
                config.centreCorner = 'topRight';
                change('centreCorner');
                await step(true);
                assert.strictEqual(route.command, 'HR3FL');
                return;
            }
            if (scenario === 'reverse') {
                gear('R');
                report({ application: 'RFK' });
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
        report(idle); // The previous turn's idle sample has expired.
        await advance(4, true);
        assert.strictEqual(session.snapshot().status, 'Live video');
        assert.strictEqual(route.command, screen === 'cluster' ? 'CRFR' : expectedCentre('R'));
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
            'staleDispatch', 'prepareStale', 'secondaryLate', 'secondaryParking', 'secondaryPreparing', 'secondaryTimeout', 'secondaryRelease',
            'prepareTimeout', 'prepareOpposite', 'prepareReverse', 'prepareParking', 'prepareCancel',
            'sameClock', 'dualField', 'largeWindow', 'sameSideResume', 'longSignal', 'restart', 'stall', 'recover', 'reverse', 'switch', 'switchSize', 'cornerSize', 'parking', 'opposite',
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
