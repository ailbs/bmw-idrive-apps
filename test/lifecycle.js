'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const EventEmitter = require('events');
const { active, mosaic, idle } = require('./camera-fixture');

const flush = () => new Promise(resolve => setImmediate(resolve));

// Run the bundled reader with the native proxy boundary simulated. The getter
// may complete after a notification, a disconnect or a complete shutdown.
async function readerTest(kit) {
    let notify, availability, poll, losses = 0, failRead;
    const reads = [], values = [];
    const proxy = {
        async init() {},
        isAvailable: () => true,
        subscribeToAvailability(fn) { availability = fn; },
        subscribe({ onReceive }) { notify = onReceive; },
        getValue() { return new Promise((resolve, reject) => { reads.push(resolve); failRead = reject; }); },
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
    const errors = [];
    const sub = await watch('XView3D', '1', { CurrentState: v => values.push(v) }, console, {
        pollMs: 1000, onDisconnect() { losses++; }, onReadError(field) { errors.push(field); },
    });
    notify('RFK');
    reads.shift()('OFF');
    await flush();
    assert.deepStrictEqual(values, ['RFK']);
    poll();
    await flush();
    availability(false);
    assert.strictEqual(losses, 1);
    notify('late');
    availability(true);
    await flush();
    reads.shift()('OFF');
    reads.shift()('DR_ACTIVE');
    await flush();
    assert.deepStrictEqual(values, ['RFK', 'DR_ACTIVE']);
    sub.refresh();
    await flush();
    sub.refresh({ fresh: true });
    await flush();
    assert.strictEqual(reads.length, 1);
    reads.shift()('before turn');
    await flush();
    await flush();
    assert.strictEqual(reads.length, 1);
    assert.deepStrictEqual(values, ['RFK', 'DR_ACTIVE']);
    reads.shift();
    failRead(new Error('read failed'));
    await flush();
    assert.deepStrictEqual(errors, ['CurrentState']);
    sub.refresh();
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
    const link = { prepare: () => true, status: 'ready', send(c) { commands.push(c); }, tick() {} };
    let failRelease = false, closed = 0;
    const session = await background({
        app, log: { info() {}, warn: msg => warnings.push(msg) }, onPanic() {},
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
    const clock = Date.now;
    let now = clock();
    async function show() {
        turn(0); events.currentState(idle); await flush();
        turn(7); await flush();
        now++;
        events.currentState(mosaic);
        assert.strictEqual(commands.pop(), 'HLFL');
    }
    try {
        Date.now = () => now;
        events.currentState(idle); turn(7); await flush();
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
        turn(7); events.currentState(idle); await flush();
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
    } finally { Date.now = clock; await session.stop(); }

    const causes = ['reverse', 'invalid', 'hazards', 'opposite', 'panic', 'disable', 'sleep', 'shutdown', 'parking'];
    const kit = require(path.join(root, 'kit/signals'));
    await queueRecovery(root, kit);
    for (const screen of ['cluster', 'centre']) await frameTimeout(background, screen);
    let total = 0;
    for (const operation of ['clientAttach', 'changeState']) {
        const operationCauses = causes.concat(['cancel', 'link', 'signal', 'other', 'restore', 'valid',
            'DataPowerTrain2', 'StatusFunctionsIndicators', 'currentState', 'CurrentState',
            ...(operation === 'changeState' ? ['secondary', 'secondaryLost', 'sameView'] : [])])
            .filter(cause => operation !== 'changeState' || !['valid', 'DataPowerTrain2', 'StatusFunctionsIndicators', 'currentState', 'CurrentState', 'secondary', 'secondaryLost', 'sameView'].includes(cause));
        for (const cause of operationCauses) {
            try { await queuedRequest(background, kit, operation, cause); }
            catch (e) { e.message = [operation, cause, e.message].join(' '); throw e; }
            total++;
        }
    }
    for (const screen of ['cluster', 'centre']) {
        for (const side of [7, 8]) {
            for (const phase of ['checking', 'requesting', 'live', 'delay']) {
                for (const cause of causes) {
                    // A direction switch while the original perspective call
                    // is deliberately held creates a second pending request.
                    // The focused camera queue tests cover that transition.
                    if (phase === 'requesting' && cause === 'opposite') continue;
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
    const link = { prepare: () => true, status: 'ready', send(c) { commands.push(c); }, tick() {} };
    const clock = Date.now;
    let now = clock();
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
                assert.deepStrictEqual(args.desiredState, mosaic);
                requests++;
                if (phase === 'requesting') return new Promise(resolve => { complete = resolve; });
            },
        },
    }, link);
    const turn = events.StatusFunctionsIndicators;
    const gear = value => events.DataPowerTrain2({ statusGearSelectionDrive: value });
    const cancel = {
        reverse: () => gear('R'), invalid: () => gear(255),
        hazards: () => turn(6), opposite: () => turn(side === 7 ? 8 : 7),
        panic: () => panic(true), disable: () => { config.enabled = false; change('enabled'); },
        sleep: () => events.powerStateDetailed('SHUTDOWN_MODE_USER_OFF'),
        shutdown: () => app.emit('shutdown'), parking: () => events.currentState({ application: 'RFK' }),
    };
    try {
        Date.now = () => now;
        gear('P');
        events.currentState(idle);
        await flush();
        turn(side);
        await flush();
        // Demand-driven attachment completes before interruption scenarios
        // exercise the queued perspective request.
        if (phase !== 'checking') await flush();
        const late = events.CurrentState;
        const shown = phase === 'live' || phase === 'delay';
        if (shown) {
            now++;
            events.currentState(mosaic);
            link.status = 'visible';
            if (phase === 'delay') turn(0);
        }
        cancel[cause]();
        if (complete) complete();
        await flush();
        late(mosaic);
        await flush();
        if (cause !== 'shutdown' && cause !== 'parking') events.currentState(idle);
        await flush();
        const expected = screen === 'cluster' ? (side === 7 ? 'CLFL' : 'CRFR') : (side === 7 ? 'HRFL' : 'HRFR');
        assert.strictEqual(requests, phase === 'checking' ? 0 : cause === 'opposite' ? 2 : 1);
        if (shown) assert.deepStrictEqual(commands, [expected, '0']);
        else assert(commands.every(command => command === '0'), 'interrupted turn must never publish video');
    } finally { Date.now = clock; await session.stop(); }
    assert.strictEqual(clients.size, 0);
    assert.strictEqual(readers, 0);
}

// Block the real Kit queue until the session has processed the interruption.
// Only callMethod counts as reaching the vehicle.
async function queuedRequest(background, kit, operation, cause) {
    const events = {}, calls = [], warnings = [], app = new EventEmitter();
    const config = { enabled: true, screen: 'cluster', sides: 'both', hideDelay: 2 };
    const link = { prepare: () => true, status: 'ready', send(command) { assert.strictEqual(command, '0'); }, tick() {} };
    const proxy = { callMethod(method, args) {
        if (operation === 'changeState' && method === 'changeState') {
            return new Promise(resolve => { resume = () => { calls.push(method); resolve(); }; });
        }
        calls.push(method);
        if (method === 'clientAttach') return 0;
        assert.strictEqual(args.cookie, 0);
    } };
    const primary = { available: true, proxy, shutdown() {} };
    const secondary = { available: true, shutdown() {} };
    let panic, change, resume, operationDone;
    const queued = [], disconnect = {};
    const session = await background({
        app, log: { info() {}, warn: msg => warnings.push(msg) }, onPanic(fn) { panic = fn; },
        settings: { get: key => config[key], onChange(fn) { change = fn; } },
        signals: {
            async watch(name, instance, handlers, log, opts) {
                Object.assign(events, handlers);
                const sub = name.endsWith('XView3D') ? secondary : name.endsWith('ICAM2Proxy') ? primary : { ...primary };
                if (opts && opts.onDisconnect) disconnect[Object.keys(handlers)[0]] = () => {
                    sub.available = false;
                    opts.onDisconnect();
                    sub.available = true;
                };
                if (!name.endsWith('XView3D')) return sub;
                handlers.CurrentState(idle);
                return secondary;
            },
            call(...args) {
                queued.push(args[1]);
                const result = kit.call(...args);
                if (args[1] === operation) operationDone = result;
                return result;
            },
        },
    }, link);
    const turn = events.StatusFunctionsIndicators;
    const gear = value => events.DataPowerTrain2({ statusGearSelectionDrive: value });
    const cancel = {
        reverse: () => gear('R'), invalid: () => gear(255), hazards: () => turn(6),
        opposite: () => turn(8), cancel: () => turn(0), panic: () => panic(true),
        disable: () => { config.enabled = false; change('enabled'); },
        sleep: () => events.powerStateDetailed('SHUTDOWN_MODE_USER_OFF'),
        shutdown: () => app.emit('shutdown'), parking: () => events.currentState({ application: 'RFK' }),
        other: () => events.currentState(active(4)),
        sameView: () => events.currentState(mosaic),
        secondary: () => events.CurrentState({ application: 'TOPREARVIEW' }),
        secondaryLost: () => { secondary.available = false; },
        link: () => { link.status = 'offline'; },
        signal: () => { primary.available = false; },
        restore: () => { turn(0); turn(7); },
        valid: () => turn(7),
    };
    try {
        gear('P');
        if (operation === 'changeState') {
            events.currentState(idle);
            await flush();
        }
        const block = operation === 'changeState' ? Promise.resolve() :
            kit.call({ callMethod: () => new Promise(resolve => { resume = resolve; }) }, 'block');
        await flush();
        turn(7);
        if (operation === 'clientAttach') events.currentState(idle);
        await flush();
        assert.strictEqual(queued[queued.length - 1], operation);
        assert(!calls.includes(operation));
        (disconnect[cause] || cancel[cause])();
        if (resume) resume();
        await block;
        await operationDone;
        const expected = operation === 'changeState' ? ['clientAttach'] : [];
        if (disconnect[cause]) {
            // Availability is back. Unrelated notifications must not authorize
            // a new acquisition before the lost field actually reports again.
            await flush();
            if (cause !== 'currentState') events.currentState(idle);
            if (cause !== 'StatusFunctionsIndicators') turn(7);
            await flush();
            if (expected.length) expected.push('clientDetach');
            assert.deepStrictEqual(calls, expected);
            const sample = {
                DataPowerTrain2: () => gear('P'), StatusFunctionsIndicators: () => turn(7),
                currentState: () => events.currentState(idle), CurrentState: () => events.CurrentState(idle),
            };
            sample[cause]();
            await flush();
            turn(7);
            await flush();
            events.currentState(idle);
            await flush();
            expected.push('clientAttach', 'changeState');
        }
        await session.stop();
        if (cause === 'valid') expected.push(operation);
        if (operation === 'clientAttach' && cause === 'link') expected.push('clientAttach');
        if (expected.length) expected.push('clientDetach');
        assert.deepStrictEqual(calls, expected);
        const interrupted = operation === 'changeState' && cause === 'link';
        assert.deepStrictEqual(warnings, interrupted ? ['Video preparation interrupted left service=offline'] : []);
    } finally {
        if (resume) resume();
        await session.stop();
    }
}

// A cancelled request cannot authorize a frame. Its replacement may proceed
// after release, and a late attach reply must still be released on shutdown.
async function queueRecovery(root, kit) {
    const sent = [], frames = [];
    let finishAttach;
    const proxy = { callMethod(method, args) {
        sent.push(method === 'changeState' ? args.desiredState.perspective : method);
        if (method === 'clientAttach') return new Promise(resolve => { finishAttach = resolve; });
        assert.strictEqual(args.cookie, 42);
    } };
    const { camera, update: drive, shutdown } = require('./drive-camera')(root, (method, args, valid) => kit.call(proxy, method, args, 2500, undefined, valid),
        frame => frames.push(frame), { info() {}, warn: assert.fail });
    const update = (side, state = idle) => drive(side, state, 'cluster', Date.now());
    async function attach(side) {
        update(side);
        await flush();
        finishAttach(42);
        await camera.pending;
    }
    await attach('left');
    update('left');
    update('right');
    await camera.pending;
    update('right', mosaic); // Same perspective, but the old client no longer owns it.
    update('right'); // A change of state must not cancel the queued release.
    await camera.pending;
    await attach('right');
    update('right');
    await camera.pending;
    update('right', active(10));
    await shutdown();
    assert.deepStrictEqual(frames, ['0', 'CRFR', '0']);
    assert.deepStrictEqual(sent, ['clientAttach', 'clientDetach', 'clientAttach', 7, 'clientDetach']);

    update('left');
    await flush();
    const closing = shutdown();
    finishAttach(42);
    await closing;
    assert.deepStrictEqual(sent.slice(5), ['clientAttach', 'clientDetach']);
    assert.strictEqual(camera.cookie, null);
}

async function frameTimeout(background, screen) {
    const clock = Date.now;
    let now = clock();
    const events = {}, calls = [], commands = [], warnings = [];
    const config = { enabled: true, screen, centreCorner: 'topRight', sides: 'both', hideDelay: 3 };
    const link = { prepare: () => true, status: 'ready', tick() {}, send(command) { commands.push(command); this.status = 'ready'; } };
    const session = await background({
        app: new EventEmitter(), log: { info() {}, warn: msg => warnings.push(msg) }, onPanic() {},
        settings: { get: key => config[key], onChange() {} },
        signals: {
            async watch(name, instance, handlers) {
                Object.assign(events, handlers);
                if (name.endsWith('XView3D')) handlers.CurrentState(idle);
                return { available: true, shutdown() {} };
            },
            async call(proxy, method) { calls.push(method); return 42; },
        },
    }, link);
    const turn = events.StatusFunctionsIndicators;
    async function start() {
        turn(0);
        events.currentState(idle);
        await flush();
        turn(7);
        await flush();
        now += 1200; // Camera confirmation and first picture have separate budgets.
        events.currentState(mosaic);
        events.CurrentState(mosaic);
        assert.strictEqual(commands.pop(), screen === 'cluster' ? 'CLFL' : 'HRFL');
    }
    function advance(ms) {
        // Keep camera authorization fresh while the display remains unconfirmed.
        const end = now + ms;
        while (now + 1000 < end) {
            now += 1000;
            events.currentState(mosaic);
            events.CurrentState(mosaic);
        }
        now = end;
    }
    try {
        Date.now = () => now;
        events.DataPowerTrain2({ statusGearSelectionDrive: 'P' });
        await start();
        advance(2999);
        turn(7);
        assert.deepStrictEqual(commands, []);
        now++;
        turn(7);
        await flush();
        assert.deepStrictEqual(commands.splice(0), ['0']);
        assert.deepStrictEqual(calls, ['clientAttach', 'changeState', 'clientDetach']);
        events.currentState(idle);
        now += 5000;
        turn(7);
        await flush();
        assert.strictEqual(calls.length, 3);
        assert.strictEqual(session.snapshot().status, 'Camera unavailable');
        await start();
        if (screen === 'cluster') {
            link.status = 'clusterFull';
            advance(5100);
            turn(7);
            assert.strictEqual(session.snapshot().status, 'Cluster video busy');
            link.status = 'ready';
        }
        advance(2999);
        link.status = 'visible';
        turn(7);
        advance(5000);
        turn(7);
        assert.strictEqual(session.snapshot().status, 'Live video');
        assert.deepStrictEqual(commands, []);
        assert.strictEqual(warnings.length, 1);
    } finally {
        Date.now = clock;
        await session.stop();
    }
}
