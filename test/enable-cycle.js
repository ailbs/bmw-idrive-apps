'use strict';
const assert = require('assert');
const path = require('path');
const EventEmitter = require('events');
const flush = () => new Promise(resolve => setImmediate(resolve));

module.exports = async function enableCycle(root) {
    const { background } = require(path.join(root, 'session'));
    const app = new EventEmitter(), active = new Map(), timers = new Set(), calls = [];
    const config = { enabled: false, screen: 'cluster', sides: 'both', hideDelay: 2 };
    const interval = global.setInterval, clear = global.clearInterval;
    let change, panic, resumeWatch, finishAttach, pause = false;
    const link = {
        status: 'ready', ticks: 0, tick(on) { if (on) this.ticks++; },
        prepare: () => true, send(cmd) { assert.strictEqual(cmd, '0'); },
    };
    const settings = {
        get: key => config[key],
        onChange(fn) { assert(!change); change = fn; },
    };
    const enable = value => { config.enabled = value; change('enabled'); };
    const signals = {
        async watch(iface, instance, handlers) {
            const key = Object.keys(handlers)[0];
            assert(!active.has(key), 'overlap ' + key);
            active.set(key, handlers[key]);
            if (pause && key === 'currentState') {
                pause = false;
                await new Promise(resolve => { resumeWatch = resolve; });
            }
            return { available: true, proxy: {}, shutdown() { assert(active.delete(key)); } };
        },
        async call(proxy, method, args) {
            calls.push(method);
            if (method === 'clientAttach') return new Promise(resolve => { finishAttach = resolve; });
            assert.strictEqual(method, 'clientDetach');
            assert.strictEqual(args.cookie, 41);
        },
    };
    global.setInterval = (fn, ms) => { assert.strictEqual(ms, 200); timers.add(fn); return fn; };
    global.clearInterval = id => timers.delete(id);
    let session;
    try {
        session = await background({ app, signals, settings, log: console,
            onPanic(fn) { assert(!panic); panic = fn; } }, link);
        const off = () => {
            assert.strictEqual(active.size, 0);
            assert.strictEqual(timers.size, 0);
            assert.strictEqual(session.snapshot().status, 'Off');
            assert.strictEqual(session.snapshot().turn, null);
        };
        off();
        change('screen');
        panic(true); panic(false);
        off();
        assert.strictEqual(link.ticks, 0);
        pause = true;
        enable(true);
        await flush();
        const late = active.get('StatusFunctionsIndicators');
        enable(false);
        enable(true);
        enable(false);
        resumeWatch();
        await flush();
        off();
        assert.strictEqual(link.ticks, 0);
        enable(true);
        await flush();
        assert.strictEqual(active.size, 4);
        assert.strictEqual(timers.size, 0);
        late(7);
        assert.strictEqual(session.snapshot().turn, null);
        active.get('DataPowerTrain2')({ statusGearSelectionDrive: 'P' });
        active.get('currentState')({ application: 'OFF' });
        await flush();
        assert.deepStrictEqual(calls, ['clientAttach']);
        active.get('StatusFunctionsIndicators')(7);
        assert.strictEqual(timers.size, 1);
        const oldTick = [...timers][0];
        enable(false);
        assert.strictEqual(timers.size, 0);
        const ticks = link.ticks;
        oldTick();
        assert.strictEqual(link.ticks, ticks);
        enable(true);
        await flush();
        assert.strictEqual(timers.size, 0);
        finishAttach(41);
        await flush();
        assert.deepStrictEqual(calls, ['clientAttach', 'clientDetach']);
        assert.strictEqual(active.size, 4);
        assert.strictEqual(timers.size, 0);
        assert.strictEqual(session.snapshot().turn, null);
        for (let i = 0; i < 4; ++i) {
            enable(false);
            await flush();
            off();
            enable(true);
            await flush();
            assert.strictEqual(active.size, 4);
            assert.strictEqual(timers.size, 0);
        }
        assert.strictEqual(app.listenerCount('shutdown'), 1);
        assert.deepStrictEqual(calls, ['clientAttach', 'clientDetach']);
        enable(false); enable(true);
        await session.stop();
        enable(true);
        await flush();
        off();
        await standby(background, timers);
        console.log('OK: disabled boot, rapid toggles, late watch/attach, timer and subscription cleanup');
    } finally {
        if (session) await session.stop();
        global.setInterval = interval;
        global.clearInterval = clear;
    }
};

async function standby(background, timers) {
    const clock = Date.now;
    let now = clock(), beats = 0, connected = false, readers = 0;
    const events = {}, reads = [], calls = [];
    const idle = { application: 'OFF' };
    const settings = { enabled: true, sides: 'left', screen: 'cluster', hideDelay: 2 };
    const link = {
        status: 'offline',
        tick(on) {
            connected = on;
            if (on) beats++;
            else this.status = 'offline';
        },
        prepare() { return true; },
        send(command) { this.status = command === '0' ? 'ready' : 'visible'; },
    };
    const signals = {
        async watch(name, instance, handlers, log, opts) {
            Object.assign(events, handlers);
            if (handlers.currentState) {
                assert.strictEqual(opts.pollMs, undefined);
                return { available: true, refresh(options) { reads.push(options); }, shutdown() {} };
            }
            if (handlers.CurrentState) {
                assert.strictEqual(opts.pollMs, 1000);
                readers++;
                handlers.CurrentState(idle);
                return { available: true, shutdown() { readers--; } };
            }
            return { available: true, shutdown() {} };
        },
        async call(proxy, method) { calls.push(method); return 42; },
    };
    const session = await background({
        signals, app: new EventEmitter(), onPanic() {}, log: console,
        settings: { get: k => settings[k], onChange() {} },
    }, link);
    const gear = value => events.DataPowerTrain2({ statusGearSelectionDrive: value });
    const turn = events.StatusFunctionsIndicators;
    const quiet = () => {
        assert.strictEqual(timers.size, 0);
        assert.strictEqual(readers, 0);
        assert.strictEqual(connected, false);
    };
    try {
        Date.now = () => now;
        gear('P');
        events.currentState(idle);
        await flush();
        assert.strictEqual(session.snapshot().status, 'Ready');
        for (const application of ['RFK', 'TOPREARVIEW']) {
            events.currentState({ application });
            turn(7);
            assert.strictEqual(session.snapshot().status, 'Camera in use');
            await flush();
            quiet();
            events.currentState(idle);
            turn(7);
            await flush();
            quiet();
            assert.strictEqual(beats, 0);
            assert.strictEqual(reads.length, 0);
            assert(!calls.includes('changeState'));
            turn(0);
            await flush();
        }
        turn(8); turn(6); turn(0);
        gear('R'); turn(7);
        await flush();
        quiet();
        assert.strictEqual(beats, 0);
        assert.strictEqual(reads.length, 0);
        gear('P');
        await flush();
        turn(7); turn(7);
        await flush();
        assert.strictEqual(timers.size, 1);
        assert.strictEqual(readers, 1);
        assert.strictEqual(beats, 1);
        assert.deepStrictEqual(reads, [{ fresh: true }]);
        const tick = [...timers][0];
        link.status = 'ready';
        for (let i = 0; i < 4; i++) { now += 200; tick(); }
        assert.strictEqual(reads.length, 1);
        assert(!calls.includes('changeState'), 'cached idle cannot approve a new view');
        events.currentState(idle);
        await flush();
        assert.strictEqual(calls.pop(), 'changeState');
        events.currentState({ application: 'DR_ACTIVE', perspective: 3 });
        turn(0);
        assert.strictEqual(session.snapshot().status, 'Closing soon');
        now += 200; tick();
        assert.strictEqual(reads.length, 2);
        assert.strictEqual(beats, 6);
        gear('R');
        await flush();
        quiet();
        assert.strictEqual(calls.pop(), 'clientDetach');
        now += 30000; tick();
        assert.strictEqual(reads.length, 2);
        assert.strictEqual(beats, 6);
        events.currentState(idle);
        gear('P');
        await flush();
        turn(7);
        assert.strictEqual(beats, 7);
        assert.strictEqual(reads.length, 3);
        link.status = 'ready';
        await flush();
        events.currentState(idle);
        await flush();
        events.currentState({ application: 'DR_ACTIVE', perspective: 3 });
        turn(0);
        assert.strictEqual(session.snapshot().status, 'Closing soon');
        events.currentState({ application: 'TOPREARVIEW' });
        await flush();
        quiet();
        events.currentState(idle);
        await flush();
        turn(7);
        assert.strictEqual(beats, 8, 'parking during delayed hide must not block the next turn');
        turn(0);
        await flush();
        quiet();
        console.log('OK: idle, cold video start, fresh camera read, active polling, hold and reverse cleanup');
    } finally {
        Date.now = clock;
        await session.stop();
    }
}
