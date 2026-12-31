'use strict';
const assert = require('assert');
const path = require('path');
const EventEmitter = require('events');
const { mosaic, idle } = require('./camera-fixture');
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
            if (iface === 'de.bmw.body.Light') assert.deepStrictEqual(Object.keys(handlers), ['StatusFunctionsIndicators']);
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
        late({ controlIndicateDirection: 1 });
        assert.strictEqual(session.snapshot().turn, null);
        active.get('DataPowerTrain2')({ statusGearSelectionDrive: 'P' });
        active.get('currentState')({ application: 'OFF' });
        await flush();
        assert.deepStrictEqual(calls, [], 'idle enable must not attach the camera');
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
    const timeout = global.setTimeout, cancel = global.clearTimeout;
    const alarms = new Set(), releases = [], warnings = [];
    let change;
    let now = clock(), beats = 0, connected = false, readers = 0, client = 0, failRelease = false;
    const events = {}, reads = [], calls = [];
    async function advance(ms) {
        now += ms;
        for (const alarm of alarms) {
            if (alarm.at > now) continue;
            alarms.delete(alarm);
            alarm.fn();
        }
        await flush();
    }
    const settings = { enabled: true, sides: 'left', screen: 'cluster', hideDelay: 2 };
    const link = {
        status: 'offline',
        tick(on) {
            connected = on;
            if (on) { beats++; this.status = 'ready'; }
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
        async call(proxy, method, args) {
            calls.push(method);
            if (method === 'clientAttach') return ++client;
            if (method === 'clientDetach') {
                releases.push(args.cookie);
                if (failRelease) { failRelease = false; throw new Error('transient'); }
            }
        },
    };
    const session = await background({
        signals, app: new EventEmitter(), onPanic() {}, log: { info() {}, warn: message => warnings.push(message) },
        settings: { get: k => settings[k], onChange(fn) { change = fn; } },
    }, link);
    const gear = value => events.DataPowerTrain2({ statusGearSelectionDrive: value });
    const turn = value => events.StatusFunctionsIndicators(value);
    const quiet = () => {
        assert.strictEqual(timers.size, 0);
        assert.strictEqual(readers, 0);
        assert.strictEqual(connected, settings.enabled);
    };
    try {
        Date.now = () => now;
        global.setTimeout = (fn, ms) => {
            const alarm = { fn, at: now + ms };
            alarms.add(alarm);
            return alarm;
        };
        global.clearTimeout = id => alarms.delete(id);
        gear('P');
        events.currentState(idle);
        await flush();
        assert.strictEqual(session.snapshot().status, 'Ready');
        assert.deepStrictEqual(calls, [], 'idle service warm-up must not attach the camera');
        turn(7);
        await flush();
        assert.deepStrictEqual(calls, ['clientAttach']);
        // A failed release must finish once, even with no more vehicle events.
        failRelease = true;
        gear('R');
        await flush();
        await advance(500);
        gear('P');
        await advance(2499);
        quiet();
        assert.strictEqual(alarms.size, 1);
        assert.deepStrictEqual(releases, [1]);
        assert.strictEqual(client, 1);
        await advance(1);
        quiet();
        assert.deepStrictEqual(releases, [1, 1]);
        assert.strictEqual(client, 1);
        assert.strictEqual(session.snapshot().status, 'Ready');
        assert.strictEqual(alarms.size, 0);
        assert.deepStrictEqual(warnings, ['clientDetach: transient']);
        warnings.length = 0;
        // Reconnect the camera only for a real new turn before testing final
        // shutdown release. Idle service warm-up never creates this client.
        turn(7);
        await flush();
        assert.strictEqual(client, 2);
        // Disabling with a failed final detach must leave no background retry.
        failRelease = true;
        settings.enabled = false;
        change('enabled');
        await flush();
        await advance(3000);
        quiet();
        assert.strictEqual(alarms.size, 0);
        assert.deepStrictEqual(releases, [1, 1, 2]);
        assert.deepStrictEqual(warnings, ['Final clientDetach failed on shutdown, camera release unconfirmed: transient']);
        warnings.length = 0;
        settings.enabled = true;
        change('enabled');
        await flush();
        gear('P');
        events.currentState(idle);
        await flush();
        for (const application of [
            'TOPREARVIEW', 1, '1', 'SIDEVIEW', 2, '2', 'RFK', 3, '3',
            'OFFROAD', 20, '20', 'REMOTE360', 60, '60',
        ]) {
            events.currentState({ application });
            turn(7);
            assert.strictEqual(session.snapshot().status, 'Camera in use');
            await flush();
            quiet();
            events.currentState(idle);
            turn(7);
            turn({ controlIndicateDirection: '3' });
            turn({ activeFunctionIndicateDirection: 7, controlIndicateDirection: 0 });
            await flush();
            quiet();
            assert(connected, 'enabled session keeps video service warm');
            assert(!calls.includes('changeState'));
            assert.strictEqual(calls.filter(method => method === 'clientAttach').length, 2,
                'busy camera samples must not add an idle camera client');
            turn(0);
            await flush();
        }
        turn(8); turn(6); turn(0);
        turn({ controlIndicateDirection: 4 }); // Only left turns are enabled.
        turn({ activeFunctionIndicateDirection: 1, controlIndicateDirection: 3 });
        gear('R'); turn(7);
        turn({ controlIndicateDirection: 3 });
        await flush();
        quiet();
        assert(connected, 'enabled session keeps video service warm');
        assert.strictEqual(calls.filter(method => method === 'clientAttach').length, 2);
        gear('P');
        await flush();
        reads.length = 0;
        turn(7); turn(7);
        await flush();
        assert.strictEqual(timers.size, 1);
        assert.strictEqual(readers, 1);
        assert(connected, 'first turn reuses the warm video service');
        assert.deepStrictEqual(reads, [{ fresh: true }]);
        const tick = [...timers][0];
        link.status = 'ready';
        for (let i = 0; i < 4; i++) { now += 200; tick(); }
        assert.strictEqual(reads.length, 1);
        assert(!calls.includes('changeState'), 'cached idle cannot approve a new view');
        events.currentState(idle);
        await flush();
        assert.strictEqual(calls.pop(), 'changeState');
        assert.deepStrictEqual(reads, [{ fresh: true }, { fresh: true }]);
        now++;
        events.currentState(mosaic);
        turn(0);
        assert.strictEqual(session.snapshot().status, 'Closing soon');
        now += 200; tick();
        assert.strictEqual(reads.length, 2);
        assert(connected);
        gear('R');
        await flush();
        quiet();
        assert.strictEqual(calls.pop(), 'clientDetach');
        now += 30000; tick();
        assert.strictEqual(reads.length, 2);
        assert(connected);
        events.currentState(idle);
        gear('P');
        await flush();
        turn(7);
        assert(connected);
        assert.strictEqual(reads.length, 3);
        link.status = 'ready';
        await flush();
        events.currentState(idle);
        await flush();
        now++;
        events.currentState(mosaic);
        turn(0);
        assert.strictEqual(session.snapshot().status, 'Closing soon');
        events.currentState({ application: 'TOPREARVIEW' });
        await flush();
        quiet();
        events.currentState(idle);
        await flush();
        turn(7);
        assert(connected, 'parking during delayed hide must not stop the video service');
        turn(0);
        await flush();
        quiet();
        // An unresponsive parking check must not reopen video on a late OFF.
        events.currentState({ application: 'RFK' });
        await flush();
        now += 10000;
        const before = reads.length;
        turn(7);
        await flush();
        quiet();
        assert.strictEqual(reads.length, before + 1, 'verify an old parking report exactly once');
        now += 3100;
        events.currentState(idle);
        turn(7);
        await flush();
        quiet();
        assert.strictEqual(reads.length, before + 1);
        turn(0);
        turn(7);
        assert(connected, 'new turn after a timed out parking check');
        turn(0);
        await flush();
        quiet();
        // Timeout without a reply must end verification without a polling loop.
        events.currentState({ application: 'RFK' });
        await flush();
        now += 10000;
        const initialReads = reads.length;
        turn(7);
        assert.strictEqual(alarms.size, 1);
        await advance(2999);
        assert.strictEqual(alarms.size, 1);
        await advance(1);
        assert.strictEqual(alarms.size, 0);
        quiet();
        // A timed-out turn stays blocked even if its trigger setting changes
        // before the first camera reply. A still-pending check would restart.
        settings.sides = 'right'; change('sides');
        settings.sides = 'left'; change('sides');
        assert.strictEqual(reads.length, initialReads + 1);
        assert.strictEqual(alarms.size, 0);
        assert.strictEqual(session.snapshot().status, 'Camera in use');
        events.currentState(idle);
        assert.strictEqual(session.snapshot().status, 'Camera in use');
        quiet();
        turn(0);
        await flush();
        // XView3D can report an occupied side view while ICAM still reports idle.
        turn(7);
        await flush();
        events.CurrentState({ application: 2 });
        await flush();
        quiet();
        const requests = calls.length;
        events.CurrentState(idle);
        events.currentState(idle);
        turn(7);
        await flush();
        quiet();
        assert.strictEqual(calls.length, requests);
        assert.strictEqual(session.snapshot().status, 'Camera in use');
        turn(0);
        await flush();
        failRelease = true;
        gear('R');
        await flush();
        // The occupied XView3D sample prevented a camera attach, so there is
        // no client release to retry in this branch.
        assert.strictEqual(alarms.size, 0);
        const count = releases.length;
        await session.stop();
        assert.strictEqual(alarms.size, 0, 'shutdown cancels all retry alarms');
        await advance(3000);
        assert.strictEqual(releases.length, count);
        assert.deepStrictEqual(warnings, []);
        console.log('OK: standby release retry, parking timeout, cold video start, polling, hold and reverse cleanup');
    } finally {
        Date.now = clock;
        global.setTimeout = timeout;
        global.clearTimeout = cancel;
        await session.stop();
    }
}
