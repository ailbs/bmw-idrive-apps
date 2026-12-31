'use strict';
const assert = require('assert');
const path = require('path');
const EventEmitter = require('events');
const { mosaic, idle } = require('./camera-fixture');
const flush = () => new Promise(resolve => setImmediate(resolve));

module.exports = async function driving(root) {
    const { background } = require(path.join(root, 'session'));
    const cases = {
        'cold start': {},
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

async function drive(background, { failures = 0, lateFailure, cachedParking, stillParked, readFailed, cancel, liveReadFailure }) {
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
            if (method === 'clientDetach') released.push(args.cookie);
            if (method === 'changeState') requests.push(args.desiredState);
        },
    };
    async function step() {
        now += 200;
        for (const tick of [...ticks]) tick();
        await flush();
    }
    let session;
    try {
        Date.now = () => now;
        global.setInterval = fn => { ticks.add(fn); return fn; };
        global.clearInterval = fn => ticks.delete(fn);
        session = await background({
            signals, app: new EventEmitter(), onPanic() {}, log: { info() {}, warn() {} },
            settings: { get: key => settings[key], onChange(fn) { change = fn; } },
        }, link);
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
        Date.now = clock;
        global.setInterval = interval;
        global.clearInterval = clear;
        if (session) await session.stop();
    }
}
