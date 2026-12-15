'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const EventEmitter = require('events');

const flush = () => new Promise(resolve => setImmediate(resolve));

// Run the bundled reader with the native proxy boundary simulated. The getter
// may complete after a notification, a disconnect or a complete shutdown.
async function readerTest(kit) {
    let notify, availability, poll;
    const reads = [], values = [];
    const proxy = {
        async init() {},
        isAvailable: () => true,
        subscribeToAvailability(fn) { availability = fn; },
        subscribe({ onReceive }) { notify = onReceive; },
        getValue() { return new Promise(resolve => reads.push(resolve)); },
    };
    const modules = {
        path, someip: { buildProxy: async () => proxy },
        fs: { readFileSync(file) {
            if (file.endsWith('missing.json')) throw Object.assign(new Error(), { code: 'ENOENT' });
            if (file.endsWith('broken.json')) return '{';
            return JSON.stringify({ fields: { CurrentState: { getter: true } } });
        } },
    };
    const context = { __dirname: kit, module: {}, require: name => modules[name], setImmediate,
        setInterval(fn) { poll = fn; return 1; }, clearInterval() { poll = null; } };
    vm.runInNewContext(fs.readFileSync(path.join(kit, 'signals.js'), 'utf8'), context);
    const { watch } = context.module.exports;
    assert((await watch('missing', '1', {})).missing);
    assert(!(await watch('broken', '1', {})).missing);
    const sub = await watch('XView3D', '1', { CurrentState: v => values.push(v) }, console, { pollMs: 1000 });
    notify('RFK');
    reads.shift()('OFF');
    await flush();
    assert.deepStrictEqual(values, ['RFK']);
    poll();
    await flush();
    availability(false);
    availability(true);
    await flush();
    reads.shift()('OFF');
    reads.shift()('DR_ACTIVE');
    await flush();
    assert.deepStrictEqual(values, ['RFK', 'DR_ACTIVE']);
    poll();
    await flush();
    await sub.shutdown();
    reads.shift()('OFF');
    notify('RFK');
    await flush();
    assert.strictEqual(poll, null);
    assert.deepStrictEqual(values, ['RFK', 'DR_ACTIVE']);
}

module.exports = async function lifecycleTest(root) {
    await readerTest(path.join(root, 'kit'));
    const { background } = require(path.join(root, 'session'));
    const events = {}, calls = [], commands = [], warnings = [];
    const app = new EventEmitter();
    const config = { enabled: true, screen: 'centre', centreCorner: 'topLeft', sides: 'both', hideDelay: 1 };
    const link = { status: 'ready', send(c) { commands.push(c); }, tick() {} };
    let failRelease = false, closed = 0;
    const session = await background({
        app, log: { warn: msg => warnings.push(msg) }, onPanic() {},
        settings: { get: key => config[key], onChange() {} },
        signals: {
            async watch(name, instance, handlers) {
                Object.assign(events, handlers);
                const missing = name.endsWith('XView3D');
                return { available: !missing, missing, proxy: missing ? null : {}, shutdown() { closed++; } };
            },
            async call(proxy, method, args) {
                calls.push(method);
                if (method === 'clientDetach') {
                    assert.strictEqual(args.cookie, 41);
                    if (failRelease) { failRelease = false; throw new Error('transient'); }
                }
                return 41;
            },
        },
    }, link);
    const turn = events.StatusFunctionsIndicators;
    const gear = value => events.DataPowerTrain2({ statusGearSelectionDrive: value });
    const idle = () => events.currentState({ application: 'OFF' });
    async function show() {
        turn(0); idle(); await flush();
        turn(7); await flush();
        events.currentState({ application: 'DR_ACTIVE', perspective: 3 });
        assert.strictEqual(commands.pop(), 'HL');
    }
    try {
        idle(); turn(7); await flush();
        assert.deepStrictEqual(calls, [], 'startup without a gear sample');
        gear('R'); gear(255); turn(8); await flush();
        assert.deepStrictEqual(calls, [], 'invalid sample cannot clear reverse');
        gear('NP');
        await show();
        link.status = 'visible';
        turn(0);
        assert.strictEqual(session.snapshot().status, 'Closing soon');
        events.powerStateDetailed('SHUTDOWN_MODE_USER_OFF');
        assert.strictEqual(commands.pop(), '0');
        await flush();
        const before = calls.length;
        turn(7); idle(); await flush();
        assert.strictEqual(calls.length, before);
        events.powerStateDetailed('FULL_ON_USER_ON');
        await flush();
        assert.strictEqual(session.snapshot().turn, null);
        await show();
        gear(255);
        assert.strictEqual(commands.pop(), '0');
        await flush();
        gear('P');
        await show();
        failRelease = true;
        turn(6);
        await flush();
        assert.deepStrictEqual(warnings, ['clientDetach: transient']);
        app.emit('shutdown');
        await session.stop();
        assert.deepStrictEqual(calls.slice(-2), ['clientDetach', 'clientDetach']);
        assert.strictEqual(closed, 7); // four vehicle watches and three turns
        assert.deepStrictEqual(commands, ['0']);
    } finally { await session.stop(); }

    const causes = ['reverse', 'invalid', 'hazards', 'opposite', 'panic', 'disable', 'sleep', 'shutdown', 'parking'];
    let total = 0;
    for (const screen of ['cluster', 'centre']) {
        for (const side of [7, 8]) {
            for (const phase of ['checking', 'requesting', 'live', 'delay']) {
                for (const cause of causes) {
                    try { await interruption(background, screen, side, phase, cause); }
                    catch (e) { e.message = [screen, side, phase, cause, e.message].join(' '); throw e; }
                    total++;
                }
            }
        }
    }
    console.log('OK: ' + total + ' camera interruption scenarios');
};

// Both displays and directions, before and after a camera grant. Deliver a
// stale confirmation from the original reader after every interruption.
async function interruption(background, screen, side, phase, cause) {
    const events = {}, commands = [], clients = new Set();
    const app = new EventEmitter(), config = { screen, centreCorner: 'topRight', enabled: true, hideDelay: 2, sides: 'both' };
    const link = { status: 'ready', send(c) { commands.push(c); }, tick() {} };
    const perspective = side === 7 ? 3 : 4;
    let change, panic, complete, readers = 0, cookie = 0, requests = 0;
    const session = await background({
        app, log: console, onPanic(fn) { panic = fn; },
        settings: { get: key => config[key], onChange(fn) { change = fn; } },
        signals: {
            async watch(name, instance, handlers) {
                Object.assign(events, handlers);
                if (!name.endsWith('XView3D')) return { proxy: {}, available: true, shutdown() {} };
                assert.strictEqual(++readers, 1);
                if (phase !== 'checking') handlers.CurrentState({ application: 'OFF' });
                return { available: true, shutdown() { readers--; } };
            },
            async call(proxy, method, args) {
                if (method === 'clientAttach') {
                    assert.strictEqual(clients.size, 0);
                    clients.add(++cookie);
                    return cookie;
                }
                assert(clients.has(args.cookie));
                if (method === 'clientDetach') return clients.delete(args.cookie);
                assert.strictEqual(method, 'changeState');
                assert.strictEqual(args.desiredState.perspective, perspective);
                requests++;
                if (phase === 'requesting') return new Promise(resolve => { complete = resolve; });
            },
        },
    }, link);
    const turn = events.StatusFunctionsIndicators;
    const gear = value => events.DataPowerTrain2({ statusGearSelectionDrive: value });
    const active = { application: 'DR_ACTIVE', perspective };
    const idle = { application: 'OFF' };
    const cancel = {
        reverse: () => gear('R'), invalid: () => gear(255),
        hazards: () => turn(6), opposite: () => turn(side === 7 ? 8 : 7),
        panic: () => panic(true), disable: () => { config.enabled = false; change('enabled'); },
        sleep: () => events.powerStateDetailed('SHUTDOWN_MODE_USER_OFF'),
        shutdown: () => app.emit('shutdown'), parking: () => events.currentState({ application: 'RFK' }),
    };
    try {
        gear('P');
        events.currentState(idle);
        await flush();
        turn(side);
        await flush();
        const late = events.CurrentState;
        const shown = phase === 'live' || phase === 'delay';
        if (shown) {
            events.currentState(active);
            link.status = 'visible';
            if (phase === 'delay') turn(0);
        }
        cancel[cause]();
        if (complete) complete();
        await flush();
        late(active);
        await flush();
        if (cause !== 'shutdown' && cause !== 'parking') events.currentState(idle);
        await flush();
        const expected = screen === 'cluster' ? (side === 7 ? 'CL' : 'CR') : 'HR';
        assert.strictEqual(requests, phase === 'checking' ? 0 : 1);
        assert.deepStrictEqual(commands, shown ? [expected, '0'] : []);
    } finally { await session.stop(); }
    assert.strictEqual(clients.size, 0);
    assert.strictEqual(readers, 0);
}
