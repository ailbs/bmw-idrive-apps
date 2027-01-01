'use strict';
const assert = require('assert');
const path = require('path');
const net = require('net');
const EventEmitter = require('events');
const { mosaic, idle } = require('./camera-fixture');
const flush = () => new Promise(resolve => setImmediate(resolve));

module.exports = async function driving(root) {
    const { background } = require(path.join(root, 'session'));
    const cases = {
        'cold start': {},
        'video socket retries during turn': { service: 'retry' },
        'decoder ready after 3.2 seconds': { service: 'slow' },
        'video startup is bounded': { service: 'missing' },
        'late startup rechecks camera state': { service: 'stale' },
        'parking wins during video startup': { service: 'parking' },
        'cancel during video startup': { service: 'cancelled' },
        'side change waits for release retry': { retryRelease: true },
        'no fresh camera state': { silent: true },
        'read failure while visible': { liveReadFailure: 'once' },
        'persistent read failure': { liveReadFailure: 'persistent' },
        'failed warm-up': { failures: 1 },
        'warm-up failed after signalling': { lateFailure: true },
        'new turn after failed registration': { failures: 2 },
        'missed parking exit': { cachedParking: true },
        'parking still active': { cachedParking: true, stillParked: true },
        'parking read failed': { cachedParking: true, readFailed: true },
        'cancel during check': { cachedParking: true, cancel: true },
    };
    const failures = [];
    for (const [scenario, input] of Object.entries(cases)) {
        try { await drive(background, input); }
        catch (error) { failures.push(scenario + ': ' + error.stack); }
    }
    if (failures.length) throw new Error(failures.join('\n'));
    console.log('OK: ' + Object.keys(cases).length + ' cold video, camera warm-up and parking recovery scenarios');
};

async function drive(background, { service, retryRelease, silent, failures = 0, lateFailure, cachedParking, stillParked, readFailed, cancel, liveReadFailure }) {
    const connect = net.createConnection;
    const clock = Date.now, interval = global.setInterval, clear = global.clearInterval;
    let rejectWarmup, change, onReadError, now = clock(), opens = 0, connected = false, attempts = 0, reads = 0;
    const ticks = new Set(), events = {}, requests = [], pictures = [], released = [];
    const parking = { application: 'TOPREARVIEW' };
    const settings = { enabled: true, screen: 'cluster', sides: 'both', hideDelay: 2 };
    const link = {
        status: 'offline',
        tick(on) {
            if (on && !connected) opens++;
            connected = on;
            if (!on) this.status = 'offline';
        },
        prepare() { return connected && this.status === 'ready'; },
        send(command) {
            if (command !== '0') pictures.push(command);
            this.status = command === '0' ? 'ready' : 'visible';
        },
    };
    const signals = {
        async watch(name, instance, handlers, log, options) {
            Object.assign(events, handlers);
            const sub = { available: true, shutdown() {} };
            if (handlers.currentState) {
                sub.refresh = () => { reads++; };
                onReadError = options.onReadError;
            }
            if (handlers.CurrentState) handlers.CurrentState(idle);
            return sub;
        },
        async call(proxy, method, args, timeout, whenIdle, canDispatch) {
            await Promise.resolve();
            if (canDispatch && !canDispatch()) return;
            if (method === 'clientAttach') {
                attempts++;
                if (lateFailure && attempts === 1) return new Promise((resolve, reject) => { rejectWarmup = reject; });
                if (attempts <= failures) throw new Error('starting up');
                return attempts;
            }
            if (method === 'clientDetach') {
                released.push(args.cookie);
                if (retryRelease && released.length === 1) throw new Error('transient');
            }
            if (method === 'changeState') requests.push(args.desiredState);
        },
    };
    async function step() {
        now += 200;
        for (const tick of [...ticks]) tick();
        await flush();
    }
    async function waitWithSamples(state, steps) {
        for (let i = 0; i < steps; ++i) {
            if (!(i % 5)) {
                events.currentState(state);
                events.CurrentState(idle);
            }
            await step();
        }
    }
    let session;
    try {
        Date.now = () => now;
        global.setInterval = fn => { ticks.add(fn); return fn; };
        global.clearInterval = fn => ticks.delete(fn);
        if (service) {
            // Use Link's real reconnect schedule. Simulate only the bridge socket.
            const readyAt = now + 100 + 3200; // First signal is at +100 ms.
            net.createConnection = (path, subscribe) => {
                if (subscribe) return Object.assign(new EventEmitter(), { destroy() {} });
                const socket = new EventEmitter();
                const failed = ++opens === 1 && service === 'retry';
                socket.destroy = () => {};
                socket.write = command => {
                    const ready = service === 'retry' || (service !== 'missing' && now >= readyAt);
                    const reply = !ready ? 'W' : command[0] === '0' ? 'R' : command[0] === 'P' ? 'P' : 'V';
                    Promise.resolve().then(() => socket.emit('data', Buffer.from(reply)));
                };
                Promise.resolve().then(() => socket.emit(failed ? 'close' : 'connect'));
                return socket;
            };
        }
        session = await background({
            signals, app: new EventEmitter(), onPanic() {}, log: { info() {}, warn() {} },
            settings: { get: key => settings[key], onChange(fn) { change = fn; } },
        }, service ? undefined : link);
        const turn = events.StatusFunctionsIndicators;
        events.DataPowerTrain2({ statusGearSelectionDrive: '_1' });
        events.currentState(cachedParking ? parking : idle);
        await flush();
        now += cachedParking ? 10000 : 100;
        assert.strictEqual(attempts, 0, 'idle service warm-up must not attach the camera');
        assert.strictEqual(opens, 1, 'enabled session opens one warm video service lease');
        assert.strictEqual(reads, 0);
        turn(7);
        await flush();
        if (service) {
            await waitWithSamples(idle, 15);
            assert.strictEqual(opens, service === 'retry' ? 2 : 1);
            if (service !== 'retry') {
                assert.strictEqual(session.snapshot().status, 'Waiting for video service');
                if (service === 'parking') events.currentState(parking);
                if (service === 'cancelled') turn(0);
                if (service === 'stale') {
                    // The decoder starts while the primary sample has expired.
                    now += 800;
                    events.CurrentState(idle);
                    await step();
                    assert.deepStrictEqual(requests, []);
                    events.currentState(idle);
                    await flush();
                } else await waitWithSamples(idle, service === 'missing' ? 15 : 1);
            }
            const stopped = { missing: 'Camera unavailable', parking: 'Camera in use', cancelled: 'Ready' };
            if (stopped[service]) {
                assert.strictEqual(session.snapshot().status, stopped[service]);
                assert.deepStrictEqual(requests, []);
                assert.deepStrictEqual(released, [1]);
                assert.strictEqual(ticks.size, 0);
                return;
            }
            assert.deepStrictEqual(requests, [mosaic]);
            events.currentState(mosaic);
            await flush();
            assert.strictEqual(session.snapshot().status, 'Live video');
            return;
        }
        if (silent) {
            link.status = 'ready';
            for (let i = 1; i <= 15; i++) {
                if (i % 5 === 0) events.CurrentState(idle);
                await step();
            }
            assert.strictEqual(ticks.size, 0);
            assert.strictEqual(session.snapshot().status, 'Camera unavailable');
            assert.deepStrictEqual(released, [1]);
            events.currentState(idle); // A late response cannot restart this signal.
            turn(7);
            await flush();
            assert.strictEqual(attempts, 1);
            assert.deepStrictEqual(requests, []);
            return;
        }
        if (lateFailure) {
            if (!rejectWarmup) await step();
            assert(rejectWarmup, 'late warm-up must issue one demand-driven attach');
            rejectWarmup(new Error('starting up'));
            await flush();
        }
        if (cachedParking) {
            assert.strictEqual(ticks.size, 0, 'no heartbeat during parking recheck');
            assert.strictEqual(opens, 1, 'warm service lease exists before parking is checked');
            assert.strictEqual(reads, 1, 'stale parking must be checked on a new turn');
        }
        let expected = 'CLFL';
        if (stillParked || readFailed || cancel) {
            if (!cancel) {
                if (readFailed) onReadError('currentState');
                else events.currentState(parking);
                await flush();
                events.currentState(idle);
                turn(7); // Duplicate signal after parking exits cannot revive this turn.
                await step();
                settings.sides = 'right'; change('sides');
                settings.sides = 'both'; change('sides');
                assert.strictEqual(opens, 1, 'settings cannot restart the warm service lease');
                turn(0);
            } else {
                turn(0);
                events.currentState(idle); // Reply to the cancelled check.
            }
            await step();
            assert.strictEqual(opens, 1);
            assert.deepStrictEqual(requests, []);
            assert.strictEqual(ticks.size, 0);
            expected = 'CRFR';
            turn(8);
        }
        if (failures || lateFailure) {
            // A failed attach belongs to the current signal. A fresh OFF/ON
            // pair grants a new demand-driven camera request.
            const retries = failures + Number(!!lateFailure);
            for (let i = 0; i < retries; i++) {
                turn(0);
                await flush();
                turn(7);
                await step();
            }
        }
        events.currentState(idle);
        await flush();
        await step(); // The video service has not answered yet.
        assert(connected, 'first eligible turn must start video');
        assert.deepStrictEqual(requests, []);
        link.status = 'ready';
        await step();
        await step();
        assert.strictEqual(attempts, 1 + failures + Number(!!lateFailure));
        assert.deepStrictEqual(requests, [mosaic]);
        assert.deepStrictEqual(pictures, []);
        events.currentState(mosaic);
        await step();
        assert.deepStrictEqual(pictures, [expected]);
        assert.strictEqual(session.snapshot().status, 'Live video');
        if (retryRelease) {
            turn(8);
            await flush();
            await waitWithSamples(mosaic, 15);
            assert.deepStrictEqual(released, [1, 1]);
            assert.deepStrictEqual(requests, [mosaic]);
            events.currentState(idle);
            await flush();
            assert.deepStrictEqual(requests, [mosaic, mosaic]);
            events.currentState(mosaic);
            await flush();
            assert.deepStrictEqual(pictures, ['CLFL', 'CRFR']);
            assert.strictEqual(session.snapshot().status, 'Live video');
            return;
        }
        if (liveReadFailure) {
            assert.strictEqual(reads, 2, 'initial and post-acceptance camera reads');
            for (let i = 0; i < 3; i++) await step();
            assert.strictEqual(reads, 3, 'first periodic read after the camera request');
            events.CurrentState(idle); // keep the secondary fresh throughout this check
            onReadError('currentState');
            await step();
            assert.strictEqual(reads, 4, 'one early retry on the next heartbeat');
            if (liveReadFailure === 'once') events.currentState(mosaic);
            else onReadError('currentState');
            for (let i = 0; i < 4; i++) await step();
            assert.strictEqual(reads, 4, 'no retry loop');
            assert.strictEqual(session.snapshot().status, 'Live video');
            await step(); // two seconds after the original authorization
            assert.strictEqual(requests.length, 1, 'a read retry never reacquires the camera');
            if (liveReadFailure === 'persistent') {
                assert.strictEqual(session.snapshot().status, 'Camera unavailable');
                assert.deepStrictEqual(released, [attempts]);
                assert.strictEqual(ticks.size, 0);
                return;
            }
            assert.strictEqual(session.snapshot().status, 'Live video');
            assert.deepStrictEqual(released, []);
            assert(connected);
        }
        turn(0);
        events.DataPowerTrain2({ statusGearSelectionDrive: 'R' });
        await flush();
        assert(connected, 'reverse releases the camera but keeps the enabled video service warm');
        assert.deepStrictEqual(released, [attempts], 'reverse must release only the registered client');
        assert.strictEqual(ticks.size, 0);
    } finally {
        net.createConnection = connect;
        Date.now = clock;
        global.setInterval = interval;
        global.clearInterval = clear;
        if (session) await session.stop();
    }
}
