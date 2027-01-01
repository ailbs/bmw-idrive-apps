'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const EventEmitter = require('events');
const appRoot = path.resolve('dist/turn_view_assist/source/javascript');
const { Camera } = require(path.join(appRoot, 'camera'));
const { cameraState } = require(path.join(appRoot, 'camera-state'));
const driveCamera = require('./drive-camera');
const { background } = require(path.join(appRoot, 'session'));
const { turnOf } = require(path.join(appRoot, 'indicators'));
const { Route, control } = require('../tools/turn-view-assist-service/bridge');
const { centreLayout } = require('../tools/turn-view-assist-service/screens');
const { displayCommand } = require(path.join(appRoot, 'link'));
const { receive, CentreFile, CENTRE, SIZE } = require('../tools/turn-view-assist-service/frames');
const { active, idle, mosaic } = require('./camera-fixture');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// Deliver the notification after the simulated changeState reply.
async function confirmView(handlers) {
    await new Promise(resolve => setImmediate(resolve));
    handlers.currentState(mosaic);
}

function indicatorTest() {
    const signal = (active, control) => turnOf({
        activeFunctionIndicateDirection: active, controlIndicateDirection: control,
    });
    // The original scalar form always uses the active function's enum.
    assert.strictEqual(turnOf(7), 'left');
    assert.strictEqual(turnOf(1), 'both');
    assert.strictEqual(turnOf('WARNBLINKEN_MANUELL'), 'both');
    assert.strictEqual(turnOf(0), null);
    for (const [number, name, side] of [
        [1, 'TIPP_BLINKEN_LINKS_EIN', 'left'], [2, 'TIPP_BLINKEN_RECHTS_EIN', 'right'],
        [3, 'DAUER_BLINKEN_LINKS_EIN', 'left'], [4, 'DAUER_BLINKEN_RECHTS_EIN', 'right'],
        [8, 'BEIDSEITIGES_BLINKEN_EIN', 'both'], [0, 'BLINKEN_AUS', null],
    ]) {
        for (const value of [number, String(number), name, { name }, { value: number }]) {
            assert.strictEqual(turnOf({ controlIndicateDirection: value }), side, name);
        }
    }
    for (const [side, values] of [
        ['left', [7, 9, 18, 20, 22, 'DAUERBLINKEN_LINKS', 'FAS_RICHTUNGSBLINKEN_MIDPRIO_LINKS']],
        ['right', [8, 10, 19, 21, 23, 'TIPPBLINKEN_RECHTS', 'FAS_RICHTUNGSBLINKEN_HIGHPRIO_RECHTS']],
        ['both', [1, 6, 12, 13, 16, 24, 25, 'CRASH_BLINKEN', 'FAS_WARNBLINKEN_AUSPRAEGUNG_1']],
    ]) {
        for (const value of values) {
            assert.strictEqual(signal(value, 0), side);
            assert.strictEqual(signal(String(value), 0), side);
            assert.strictEqual(signal({ value }, 0), side);
        }
    }
    assert.strictEqual(signal(1, 3), 'both');
    assert.strictEqual(signal('8', '8'), 'both');
    assert.strictEqual(signal({ name: 'WARNBLINKEN_MANUELL' }, 4), 'both');
    assert.strictEqual(signal(7, 'BEIDSEITIGES_BLINKEN_EIN'), 'both');
    assert.strictEqual(signal(8, 1), 'right');
    assert.strictEqual(signal(null, '3'), 'left');
    for (const value of [0, '0', 'BLINKEN_AUS', 2, 5, 'UNKNOWN', 'constructor']) {
        assert.strictEqual(signal(value, 3), null, 'no stale control after ' + value);
    }
    for (const value of [7, 13, 14, 15, 'DAUERBLINKEN_LINKS', 'toString']) {
        assert.strictEqual(signal(undefined, value), null);
    }
}

async function cameraTest() {
    const parking = { application: 'RFK' };
    assert.strictEqual(cameraState(idle, parking), parking);
    assert.strictEqual(cameraState(parking, mosaic), parking);
    assert.strictEqual(cameraState(mosaic, active(9)), mosaic);
    assert.deepStrictEqual(cameraState(active(4), idle), active(4));
    assert.strictEqual(cameraState(undefined, mosaic), undefined);
    assert.deepStrictEqual(cameraState(mosaic, idle), mosaic);
    assert.deepStrictEqual(cameraState(idle, active(9)), active(9));
    const calls = [], commands = [];
    const { camera, update } = driveCamera(appRoot, async (name, args) => { calls.push([name, args]); return { cookie: 42 }; },
        (cmd) => commands.push(cmd), console);
    async function step(side, state, screen = 'cluster', time = 10) {
        const turn = update(side, state, screen, Date.now() + time);
        await camera.pending;
        return turn;
    }
    for (const busy of [undefined, { application: 'TOPREARVIEW' }, active(7), { application: 60 }]) await step('left', busy);
    assert.strictEqual(calls.length, 0);
    await step(null, idle);
    await step('left', idle);
    assert.deepStrictEqual(calls[1][1].desiredState, mosaic);
    await step('left', idle);
    assert.deepStrictEqual(commands, []);
    await step('left', mosaic);
    await step('left', mosaic, 'topLeft');
    await step('right', mosaic);
    assert.deepStrictEqual(commands, ['CLFL', 'HLFL', '0']);
    await step('right', idle);
    await step('right', idle);
    assert.deepStrictEqual(calls[4][1].desiredState, mosaic);
    await step('right', { application: 51, mode: 50, perspective: 10 }, 'topRight');
    await step('right', { application: 'RFK' });
    assert.deepStrictEqual(commands.slice(-2), ['HRFR', '0']);
    assert.deepStrictEqual(calls[5], ['clientDetach', { cookie: 42 }]);
    await step(null, idle);
    await step('left', idle);
    const wrong = await step('left', active(4));
    assert.deepStrictEqual(commands.slice(5), ['0']); // Refuse a single-camera response.
    assert.strictEqual(wrong.output, '0');
    await step(null, idle);
    await step('left', idle);
    const expired = await step('left', idle, 'cluster', 3050);
    assert.strictEqual(expired.phase, 'blocked');
    assert.strictEqual(camera.cookie, null);

    let resolve;
    const race = new Camera((method) => method === 'clientAttach' ? new Promise((r) => { resolve = r; }) :
        Promise.resolve(calls.push(method)), console);
    race.maintain(null, true, 0);
    race.maintain(null, false, 1);
    resolve(0);
    await race.pending;
    race.maintain(null, false, 2);
    await race.pending;
    assert.strictEqual(calls.pop(), 'clientDetach');
    assert.strictEqual(race.cookie, null);
}

async function switchTest(target) {
    for (const [from, to, first, next] of [['left', 'right', 'L', 'R'], ['right', 'left', 'R', 'L']]) {
        let release;
        const requests = [], commands = [];
        const { camera, update: drive } = driveCamera(appRoot, async (method, args) => {
            if (method === 'clientDetach') return new Promise(resolve => { release = resolve; });
            if (method === 'changeState') requests.push(args.desiredState.perspective);
            return 42;
        }, c => commands.push(c), console);
        const update = (side, state) => drive(side, state, target, Date.now());
        update(null, idle);
        await camera.pending;
        update(from, idle);
        await camera.pending;
        update(from, mosaic);
        update(to, mosaic);
        update(to, idle); // OFF notification arrives before detach completes
        assert.deepStrictEqual(requests, [7]);
        release();
        await camera.pending;
        update(to, idle);
        await camera.pending;
        update(to, idle);
        await camera.pending;
        update(to, active(9));
        assert.deepStrictEqual(requests, [7, 7]);
        const command = side => ({ cluster: 'C' + side, topLeft: 'HL', topRight: 'HR' })[target] + 'F' + side;
        assert.deepStrictEqual(commands, [command(first), '0', command(next)]);
    }
}

async function delayTest() {
    const app = new EventEmitter(), callbacks = {}, commands = [];
    const config = { enabled: true, screen: 'cluster', centreCorner: 'topLeft', sides: 'left', hideDelay: 1 };
    let change, panic;
    const link = { prepare: () => true, status: 'ready', send(c) { commands.push(c); }, tick() {} };
    const session = await background({
        app, log: console, onPanic(fn) { panic = fn; },
        settings: { get: k => config[k], onChange(fn) { change = fn; } },
        signals: {
            async watch(name, instance, handlers) {
                Object.assign(callbacks, handlers);
                // A car without the optional ECU interface still uses the proxy.
                const missing = name === 'de.bmw.dass.XView3D';
                return { available: !missing, missing, proxy: missing ? null : {}, shutdown() {} };
            },
            async call() { return 11; },
        },
    }, link);
    callbacks.DataPowerTrain2({ statusGearSelectionDrive: 'P' });
    const turn = v => callbacks.StatusFunctionsIndicators(v);
    async function show() {
        turn(0);
        callbacks.currentState(idle);
        await wait(5);
        turn(7);
        await confirmView(callbacks);
        assert.strictEqual(commands.pop(), 'CLFL');
    }
    try {
        callbacks.currentState(idle);
        await wait(5);
        turn(8);
        await wait(5);
        assert.strictEqual(session.snapshot().status, 'Ready');
        assert.deepStrictEqual(commands, []);
        await show();
        turn(0); // no frame was ever visible
        assert.strictEqual(commands.pop(), '0');
        await wait(5);
        link.status = 'visible';
        await show();
        turn(0);
        assert.strictEqual(session.snapshot().status, 'Closing soon');
        await wait(250);
        turn(0); // repeated inactive signals must not restart the timer
        turn({ activeFunctionIndicateDirection: 0, controlIndicateDirection: 1 });
        assert.deepStrictEqual(commands, []);
        await wait(830);
        assert.deepStrictEqual(commands.splice(0), ['0']);
        for (const cancel of [
            () => turn(6), () => turn(8), () => callbacks.currentState({ application: 'RFK' }),
            () => turn({ activeFunctionIndicateDirection: 1, controlIndicateDirection: 3 }),
            () => callbacks.DataPowerTrain2({ statusGearSelectionDrive: 2 }),
            () => { config.enabled = false; change('enabled'); }, () => panic(true),
        ]) {
            await wait(5);
            if (!config.enabled) {
                config.enabled = true;
                change('enabled');
                await wait(5);
            }
            panic(false);
            callbacks.DataPowerTrain2({ statusGearSelectionDrive: 'P' });
            await show();
            turn(0);
            assert.strictEqual(session.snapshot().status, 'Closing soon');
            cancel();
            assert.deepStrictEqual(commands.splice(0), ['0']);
        }
    } finally { app.emit('shutdown'); }
}

function linkTest() {
    const net = require('net');
    const { Link } = require(path.join(appRoot, 'link'));
    const socket = new EventEmitter();
    socket.setTimeout = () => {};
    const writes = [];
    socket.write = line => writes.push(line);
    const createConnection = net.createConnection;
    let unavailable = 0;
    const link = new Link(console, () => { unavailable++; });
    try {
        const reader = new EventEmitter();
        reader.destroy = () => { reader.destroyed = true; };
        net.createConnection = (path, subscribe) => subscribe ? reader : socket;
        link.tick(true, 1);
        socket.emit('connect');
        assert(!link.prepare('left'));
        assert(!link.prepare('right'));
        socket.emit('data', Buffer.from('RP')); // old left preparation
        assert(!link.prepare('right'));
        socket.emit('data', Buffer.from('P'));
        assert(link.prepare('right'));
        link.send('0');
        assert(!link.prepared);
        link.send('CLFL');
        socket.emit('data', Buffer.from('RB'));
        assert.strictEqual(link.status, 'clusterFull');
        assert.strictEqual(unavailable, 0);
        link.send('CLFL');
        socket.emit('data', Buffer.from('E'));
        assert.strictEqual(link.status, 'clusterUnavailable');
        assert.strictEqual(unavailable, 1);
        link.send('CLFL');
        link.send('CLFL');
        socket.emit('data', Buffer.from('RV'));
        assert.strictEqual(link.status, 'visible');
        link.send('CLFL');
        link.send('CLFL');
        link.send('HLFR');
        assert.strictEqual(link.status, 'ready');
        socket.emit('data', Buffer.from('V')); // late cluster acknowledgement
        assert.strictEqual(link.status, 'ready');
        socket.emit('data', Buffer.from('ER')); // stale refusal plus current reply
        assert.strictEqual(unavailable, 1);
        assert.strictEqual(link.status, 'ready');
        link.send('HLFR');
        socket.emit('data', Buffer.from('V'));
        assert.strictEqual(link.status, 'visible');
        link.send('HLFR');
        assert.strictEqual(link.status, 'visible');
        link.send('0');
        link.send('HLFR');
        socket.emit('data', Buffer.from('VV'));
        assert.strictEqual(link.status, 'ready');
        assert(!link.prepare('left'));
        socket.emit('data', Buffer.from('RW'));
        assert.strictEqual(unavailable, 2, 'preparation loss must notify the session immediately');
        socket.emit('close');
        assert.strictEqual(unavailable, 3);
        assert.strictEqual(link.status, 'offline');
        link.send('HLFR');
        link.socket = socket;
        link.warning('R1');
        link.send('HLFR');
        link.send('CLFL');
        assert.deepStrictEqual(writes.slice(-3), ['HLFRR1\n', 'HLFRR1\n', 'CLFL\n']);
        assert(!link.prepare('left'));
        link.send(displayCommand('left', 'topRight', 'medium'));
        link.warning('L1');
        assert(!link.prepare('right'));
        link.send(displayCommand('right', 'cluster'));
        assert.deepStrictEqual(writes.slice(-5), ['PLF\n', 'HR2FL\n', 'HR2FLL1\n', 'PRF\n', 'CRFR\n']);
        socket.destroy = () => {};
        link.tick(false);
        const next = new EventEmitter();
        next.setTimeout = next.write = () => {};
        assert(reader.destroyed);
        net.createConnection = (path, subscribe) => subscribe ? new EventEmitter() : next;
        link.tick(true, 2);
        assert.strictEqual(link.socket, next);
        next.emit('connect');
        next.emit('data', Buffer.from('R'));
        socket.emit('data', Buffer.from('E'));
        socket.emit('close');
        assert.strictEqual(link.socket, next);
        assert.strictEqual(link.status, 'ready');
    } finally {
        net.createConnection = createConnection;
    }
}

async function sessionTest() {
    const app = new EventEmitter(), callbacks = {}, calls = [], commands = [];
    const config = { enabled: false, screen: 'cluster', centreCorner: 'topLeft', sides: 'both', hideDelay: 0 };
    let change, panic, shutdowns = 0, xview, opened = 0, closed = 0;
    const link = { prepare: () => true, status: 'ready', send(c) { commands.push(c); }, tick() {} };
    const ctx = {
        app, log: console, onPanic(fn) { panic = fn; },
        settings: { get: (k) => config[k], onChange(fn) { change = fn; } },
        signals: {
            async watch(name, instance, handlers) {
                Object.assign(callbacks, handlers);
                const sub = { available: true, proxy: {}, shutdown: () => { shutdowns++; } };
                if (name === 'de.bmw.dass.XView3D') {
                    assert.strictEqual(opened, closed, 'overlapping XView3D readers');
                    opened++;
                    sub.shutdown = () => { closed++; };
                    xview = sub;
                    handlers.CurrentState(idle);
                }
                return sub;
            },
            async call(p, method, args) {
                if (xview) assert.notStrictEqual(p, xview.proxy);
                calls.push(method);
                return 8;
            },
        },
    };
    const session = await background(ctx, link);
    try {
        assert.deepStrictEqual(callbacks, {});
        assert.deepStrictEqual(calls, []);
        assert.strictEqual(opened, 0);
        config.enabled = true; change('enabled');
        await wait(5);
        callbacks.DataPowerTrain2({ statusGearSelectionDrive: 'P' });
        callbacks.currentState(idle);
        await wait(5);
        assert.strictEqual(opened, 0, 'idle must not poll');
        assert.deepStrictEqual(calls, [], 'idle must not attach the camera');
        assert.strictEqual(session.snapshot().status, 'Ready');
        callbacks.StatusFunctionsIndicators(8);
        await wait(5);
        // The proxy is still OFF. ECU activity alone cannot confirm the request.
        callbacks.CurrentState({ application: 'DR_STANDBY', perspective: 7 });
        assert.deepStrictEqual(commands, []);
        callbacks.CurrentState(active(10));
        await wait(5);
        callbacks.CurrentState(active(10));
        await wait(5);
        assert.deepStrictEqual(commands, []);
        await confirmView(callbacks);
        assert.deepStrictEqual(commands, ['CRFR']);
        link.status = 'clusterFull';
        callbacks.StatusFunctionsIndicators(8);
        assert.strictEqual(session.snapshot().status, 'Cluster video busy');
        assert.deepStrictEqual(calls, ['clientAttach', 'changeState']);
        assert.strictEqual(closed, 0);
        const oldSample = callbacks.CurrentState;
        link.status = 'clusterUnavailable';
        callbacks.StatusFunctionsIndicators(8);
        assert.strictEqual(session.snapshot().status, 'Cluster display unavailable');
        assert.deepStrictEqual(commands.splice(0), ['CRFR', '0']);
        assert.deepStrictEqual(calls, ['clientAttach', 'changeState', 'clientDetach']);
        await wait(5);
        assert.strictEqual(closed, 1);
        link.status = 'ready'; // acknowledgement of the stop command
        callbacks.currentState(idle);
        callbacks.StatusFunctionsIndicators(8);
        oldSample(active(9));
        assert.strictEqual(session.snapshot().status, 'Cluster display unavailable');
        assert.strictEqual(calls.length, 3);
        assert.strictEqual(opened, 1);
        config.screen = 'centre'; change('screen');
        await wait(5);
        callbacks.StatusFunctionsIndicators(8);
        await wait(5);
        oldSample(active(9));
        assert.deepStrictEqual(commands, []);
        await confirmView(callbacks);
        assert.strictEqual(commands.pop(), 'HLFR'); // Right camera, fixed left window.
        const beforeMove = calls.length;
        config.centreCorner = 'topRight';
        change('centreCorner');
        assert.strictEqual(commands.pop(), 'HRFR');
        assert.strictEqual(calls.length, beforeMove);
        assert.notStrictEqual(session.snapshot().status, 'Cluster display unavailable');
        link.status = 'ready';
        callbacks.StatusFunctionsIndicators(6);
        assert.strictEqual(commands.pop(), '0');
        await wait(5);
        callbacks.DataPowerTrain2({ statusGearSelectionDrive: 2 });
        callbacks.StatusFunctionsIndicators(7);
        assert.strictEqual(session.snapshot().status, 'Reverse gear');
        callbacks.currentState(idle);
        xview.available = false;
        callbacks.DataPowerTrain2({ statusGearSelectionDrive: 'P' });
        await wait(5);
        callbacks.StatusFunctionsIndicators(7);
        await wait(5);
        // Cancel the first signal before a camera confirmation arrives.
        callbacks.StatusFunctionsIndicators(0);
        assert.strictEqual(commands.pop(), '0');
        await wait(5);
        callbacks.currentState(idle);
        callbacks.StatusFunctionsIndicators(7);
        await wait(5);
        callbacks.currentState(idle);
        await confirmView(callbacks);
        await wait(5);
        assert.strictEqual(commands.pop(), 'HRFL');
        panic(true);
        assert.strictEqual(commands.pop(), '0');
        await wait(5);
        assert.strictEqual(calls.pop(), 'clientDetach');

        // Invalidate a secondary confirmation on service loss, staleness,
        // a parking request or an explicit release by the primary proxy.
        callbacks.currentState(idle);
        panic(false);
        for (const cause of ['offline', 'stale', 'parking', 'released']) {
            await wait(5); // finish the previous detach before a new signal
            callbacks.StatusFunctionsIndicators(0);
            await wait(5);
            assert.strictEqual(opened, closed);
            callbacks.currentState(idle);
            callbacks.StatusFunctionsIndicators(8);
            await wait(5);
            callbacks.currentState(idle);
            await wait(5);
            callbacks.CurrentState(active(10));
            await wait(5);
            assert.deepStrictEqual(commands, [], cause);
            await confirmView(callbacks);
            assert.strictEqual(commands.pop(), 'HRFR', cause);
            if (cause === 'offline') xview.available = false;
            if (cause === 'parking') callbacks.CurrentState({ application: 'RFK' });
            if (cause === 'released') callbacks.currentState(idle);
            const clock = Date.now;
            try {
                if (cause === 'stale') {
                    Date.now = () => clock() + 2001;
                    callbacks.currentState(mosaic); // only the secondary is stale
                }
                callbacks.StatusFunctionsIndicators(8);
                assert.strictEqual(commands.pop(), '0', cause);
            } finally { Date.now = clock; }
        }
    } finally { app.emit('shutdown'); }
    await wait(10);
    assert.strictEqual(shutdowns, 4);
    assert.strictEqual(opened, closed);
    assert(calls.every(method => ['clientAttach', 'changeState', 'clientDetach'].includes(method)));
}

async function pendingReaderTest() {
    // Drive the actual Link so the terminal response must close the camera
    // synchronously, without another vehicle signal or watchdog tick.
    const net = require('net'), connect = net.createConnection;
    const app = new EventEmitter();
    let socket;
    const events = {}, writes = [], calls = [], readers = [];
    let change, pendingReplies = 0;
    const config = { enabled: false, screen: 'cluster', centreCorner: 'topLeft', sides: 'both', hideDelay: 1 };
    net.createConnection = (path, subscribe) => {
        if (subscribe) return Object.assign(new EventEmitter(), { destroy() {} });
        socket = new EventEmitter();
        socket.setTimeout = () => {};
        socket.write = line => { pendingReplies++; writes.push(line.trim()); };
        socket.destroy = () => { pendingReplies = 0; socket.emit('close'); };
        return socket;
    };
    try {
        const session = await background({
            app, log: console, onPanic() {},
            settings: { get: key => config[key], onChange(fn) { change = fn; } },
            signals: {
                async watch(name, instance, handlers) {
                    if (name === 'de.bmw.dass.XView3D') {
                        return new Promise(resolve => readers.push({ resolve, sample: handlers.CurrentState }));
                    }
                    Object.assign(events, handlers);
                    return { available: true, proxy: {}, shutdown() {} };
                },
                async call(proxy, method) { calls.push(method); return 12; },
            },
        });
        const reply = code => {
            assert(pendingReplies > 0);
            const bytes = Buffer.from(code.repeat(pendingReplies));
            pendingReplies = 0;
            socket.emit('data', bytes);
        };
        assert.strictEqual(socket, undefined);
        config.enabled = true;
        change('enabled');
        await wait(5);
        assert(socket, 'enabled session keeps the video service lease warm');
        events.DataPowerTrain2({ statusGearSelectionDrive: 'P' });
        const turn = events.StatusFunctionsIndicators;
        let closed = 0;
        async function start() {
            events.currentState(idle);
            await wait(5);
            turn(7);
            socket.emit('connect');
            reply('R');
            await wait(5);
            return readers.shift();
        }
        const available = () => ({ available: true, shutdown() { closed++; } });
        const cancelled = await start();
        assert(!calls.includes('changeState'), 'must wait for XView3D setup');
        turn(0);
        cancelled.sample(mosaic);
        cancelled.resolve(available());
        await wait(5);
        assert.strictEqual(closed, 1);
        assert(!calls.includes('changeState'));

        const reader = await start();
        const provider = available();
        provider.available = false;
        reader.resolve(provider);
        await wait(5);
        assert(!calls.includes('changeState'), 'the provider may still be starting');
        provider.available = true;
        events.currentState(idle);
        await wait(5);
        assert(!calls.includes('changeState'), 'must wait for first ECU sample');
        reader.sample({ application: 'RFK' });
        await wait(5);
        assert(!calls.includes('changeState'), 'parking has priority');
        provider.available = false;
        events.currentState(idle);
        await wait(5);
        events.currentState(idle);
        assert(!calls.includes('changeState'), 'losing an occupied provider must not bypass preflight');
        provider.available = true;
        reader.sample(idle);
        turn(7);
        await wait(5);
        assert.strictEqual(closed, 2);
        assert.strictEqual(readers.length, 0);
        assert(!calls.includes('changeState'), 'parking exit cannot revive the same signal');
        turn(0);
        const resumed = await start();
        resumed.sample(idle);
        resumed.resolve(available());
        await wait(5);
        assert.strictEqual(writes.pop(), 'PLF');
        assert(!calls.includes('changeState'));
        reply('P');
        await wait(5);
        assert.strictEqual(calls[calls.length - 1], 'changeState');
        await confirmView(events);
        assert.strictEqual(writes.pop(), 'CLFL');
        reply('B');
        assert.strictEqual(calls[calls.length - 1], 'changeState');
        events.StatusFunctionsIndicators(7);
        // The next control heartbeat receives the terminal refusal.
        await wait(215);
        reply('E');
        assert.strictEqual(writes.pop(), '0');
        assert.strictEqual(calls[calls.length - 1], 'clientDetach');
        assert.strictEqual(session.snapshot().status, 'Cluster display unavailable');
        await wait(5);
        assert.strictEqual(closed, 3);
        events.currentState(idle);
        turn(7);
        assert.strictEqual(calls[calls.length - 1], 'clientDetach');
        turn(0);
        const next = await start();
        next.sample(idle);
        next.resolve(available());
        await wait(5);
        assert.strictEqual(writes.pop(), 'PLF');
        reply('P');
        await confirmView(events);
        assert.strictEqual(writes.pop(), 'CLFL');
        reply('V');
        turn(7);
        assert.strictEqual(session.snapshot().status, 'Live video');
        config.screen = 'centre';
        change('screen');
        assert.strictEqual(writes.pop(), 'HLFL');
        turn(0);
        assert.strictEqual(writes.pop(), '0', 'new display has not shown a frame yet');
        assert.notStrictEqual(session.snapshot().status, 'Closing soon');
    } finally {
        app.emit('shutdown');
        net.createConnection = connect;
    }
}

function frameTest() {
    const area = { x: 108, y: 82, w: 1790, h: 638 };
    assert.deepStrictEqual(centreLayout(area, true), { x: 132, y: 106, w: 787, h: 295, radius: 295 / 12 });
    assert.deepStrictEqual(centreLayout(area, false), { x: 1087, y: 106, w: 787, h: 295, radius: 295 / 12 });
    for (const [size, w, h] of [['small', 1145, 429], ['medium', 1360, 510], ['large', 1503, 564]]) {
        assert.deepStrictEqual(centreLayout(area, true, size), { x: 132, y: 106, w, h, radius: h / 12 });
        assert.deepStrictEqual(centreLayout(area, false, size), { x: 371 + (1503 - w), y: 106, w, h, radius: h / 12 });
    }
    assert.deepStrictEqual(['small', 'medium', 'large'].map(size => displayCommand('left', 'topLeft', size)), ['HL1FL', 'HL2FL', 'HL3FL']);
    assert.deepStrictEqual(['small', 'medium', 'large'].map(size => displayCommand('right', 'topRight', size)), ['HR1FR', 'HR2FR', 'HR3FR']);
    assert.strictEqual(displayCommand('left', 'topLeft'), 'HLFL');
    const short = centreLayout({ x: 0, y: 0, w: 1920, h: 288 }, true);
    assert.deepStrictEqual(short, { x: 24, y: 24, w: 640, h: 240, radius: 20 });
    // The bridge still accepts the legacy wire format from installed clients.
    let now = 0;
    const sent = [], events = [];
    const route = new Route((command, file) => ({
        visible: true, frame(data) { sent.push([command, data || file]); }, close() { events.push('closed'); },
    }), () => now);
    const socket = new EventEmitter();
    socket.write = (b) => events.push(b);
    socket.setTimeout = () => {};
    socket.destroy = () => events.push('disconnected');
    const data = (b) => socket.emit('data', b);
    const marker = path.resolve('dist/marker-' + process.pid);
    const centre = new CentreFile('dist', marker);
    receive(socket, route, centre);
    data(Buffer.from('SC'));
    assert(!route.ready);
    data(Buffer.from('05'));
    assert(route.ready);
    const ctl = new EventEmitter();
    let controlTimeouts = 0;
    ctl.setTimeout = () => { controlTimeouts++; };
    ctl.write = socket.write;
    ctl.destroy = socket.destroy;
    control(ctl, route);
    assert.strictEqual(controlTimeouts, 0, 'idle control lease must not expire');
    ctl.emit('data', Buffer.from('C'));
    ctl.emit('data', Buffer.from('L\nCL\n'));
    assert.strictEqual(events.pop(), 'R');
    const firstRenewal = events.pop();
    assert.strictEqual(events.pop(), 'R');
    assert.deepStrictEqual(events.pop(), firstRenewal);
    const msg = firstRenewal.subarray(0, 4);
    assert.strictEqual(msg.readInt32LE(0), 1);
    data(msg);
    assert.strictEqual(sent.length, 0);
    now = 140;
    data(msg);
    assert.deepStrictEqual(sent, [['CL', 'R']]);
    assert.strictEqual(route.select('CL'), 'V');
    data(msg.slice(0, 2));
    route.select('HR');
    const right = events.pop();
    assert.strictEqual(events.pop(), 'closed');
    now += 180;
    data(msg.slice(2)); // completed after the previous 120 ms guard
    data(msg);            // entire old frame delivered late
    assert.strictEqual(sent.length, 1);
    assert.strictEqual(right.length, 16);
    assert.strictEqual(right.readUInt32LE(4), process.pid);
    const file = centre.file;
    assert.strictEqual(fs.statSync(file).size, 64 + 3 * SIZE);
    assert.strictEqual(fs.statSync(file).mode & 0o777, 0o620);
    assert.strictEqual(fs.readFileSync(marker, 'ascii').trim(), process.pid + '-' + route.request);
    const header = fs.readFileSync(file);
    assert.deepStrictEqual(Array.from({length: 7}, (_, i) => header.readUInt32LE(4 * i)),
        [0x4656474d, 1, 1088, 408, 0, 0, 3]);
    const next = Buffer.alloc(4);
    next.writeUInt32LE(CENTRE + right.readInt32LE(0), 0);
    data(next.slice(0, 1));
    assert.strictEqual(sent.length, 1);
    data(next.slice(1));
    assert.deepStrictEqual(sent[1], ['HR', file]);
    now += 360; route.expire();
    assert.strictEqual(events.pop(), 'closed');
    assert(fs.existsSync(file), 'a stall must not unlink the active request');
    now += 130;
    data(next);
    assert.deepStrictEqual(sent.pop(), ['HR', file]);
    now += 170; route.expire();
    assert(!fs.existsSync(file) && !fs.existsSync(marker));
    assert.strictEqual(events.pop().readInt32LE(0), 0);
    assert.strictEqual(route.command, '0');
    route.select('CL');
    now += 150;
    data(Buffer.concat([msg, next]));
    assert.strictEqual(sent.length, 2);
    events.pop().copy(msg);
    data(msg);
    assert.strictEqual(sent.length, 3);
    socket.emit('close');
    assert.strictEqual(route.command, '0');
    assert(!route.ready);
    assert.strictEqual(events.pop(), 'closed');
    // A fragmented ready reply must belong to the current preparation.
    route.connect(id => {
        const buffer = Buffer.alloc(4);
        buffer.writeInt32LE(id);
        events.push(buffer);
    });
    ctl.emit('data', 'PL\n');
    const leftAck = events.pop();
    assert(leftAck.readInt32LE(0) < 0);
    ctl.emit('data', 'PR\n');
    const rightAck = events.pop();
    assert.strictEqual(events.pop(), 'R');
    data(Buffer.concat([leftAck, rightAck.slice(0, 2)]));
    assert(!route.armed);
    data(rightAck.slice(2));
    assert.strictEqual(events.pop(), 'P');
    now += 200;
    route.frame(route.request, msg);
    assert.strictEqual(route.screen, null);
    ctl.emit('data', 'HL\n');
    assert.strictEqual(events.pop(), 'R');
    assert.strictEqual(events.pop().readInt32LE(0), -rightAck.readInt32LE(0));
    ctl.emit('data', 'HL3L1\n');
    assert.strictEqual(route.command, 'HL3');
    assert.strictEqual(route.lamp, 'L1');
    assert.strictEqual(events.pop(), 'R');
    ctl.emit('data', '0\n');
    const bad = new EventEmitter();
    bad.destroy = socket.destroy;
    receive(bad, route);
    bad.emit('data', Buffer.from('BAD!'));
    assert.strictEqual(events.pop(), 'disconnected');

    // Same corner, opposite camera. Late notices cannot reopen a previous view.
    const feed = new EventEmitter();
    feed.write = b => events.push(b);
    receive(feed, route, centre);
    feed.emit('data', Buffer.from('SC05'));
    route.select('HL', 'R2');
    const old = centre.file;
    const update = events.pop();
    assert.strictEqual(update.toString('ascii', 8, 10), 'R2');
    now += 150;
    route.select('HL', 'R3');
    assert.strictEqual(events.pop().readUInt16LE(10), 150);
    assert.strictEqual(centre.file, old);
    route.select('PR');
    assert(!fs.existsSync(old));
    route.prepared(route.request);
    route.select('HL');
    const current = centre.file;
    assert.notStrictEqual(current, old);
    now += 150;
    next.writeUInt32LE(CENTRE + update.readInt32LE(0), 0);
    feed.emit('data', next);
    assert(!route.screen);
    next.writeUInt32LE(CENTRE + route.request, 0);
    feed.emit('data', next);
    assert.deepStrictEqual(sent.pop(), ['HL', current]);
    feed.emit('close');
    assert(!fs.existsSync(current) && !fs.existsSync(marker));
}
const screenTest = require('./screens');
async function languageTest() {
    const { followDisplayLanguage } = require(path.join(appRoot, 'kit/hmi-language'));
    const i18n = require(path.join(appRoot, 'kit/i18n'));
    let notify;
    const changes = [];
    await followDisplayLanguage({
        async buildTypedProxy() {
            return {
                async init() {}, async waitUntilAvailable() {},
                currentDisplayLanguage: {
                    async subscribe(callback) { notify = callback; },
                    async getValue() { return 'CHINESISCH_SIMPLE'; },
                },
            };
        },
    }, { async refreshLanguage() { changes.push(i18n.getLanguage()); } }, { info() {}, warn: assert.fail });
    assert.strictEqual(i18n.t('Turn View Assist'), '转向辅助');
    assert.strictEqual(i18n.t('Cluster video busy'), '仪表盘正忙');
    assert.strictEqual(i18n.t('Cluster display unavailable'), '仪表盘无法显示影像');
    assert.strictEqual(i18n.t('2 changes kept'), '2 项更改已保存');
    notify('DEUTSCH');
    notify('UNKNOWN');
    assert.strictEqual(i18n.t('2 changes kept'), '2 changes kept');
    assert.deepStrictEqual(changes, ['zh-CN', 'en']);

    const texts = path.join(appRoot, '../rhmiData/variantGroups/Common/texts');
    const english = require(path.join(texts, 'en_GB.json'));
    const chinese = require(path.join(texts, 'zh_CN.json'));
    assert.strictEqual(chinese.SID_TURN_VIEW_ASSIST_TITLE, '转向辅助');
    assert.strictEqual(english.SID_TURN_VIEW_ASSIST_TITLE, 'Turn View Assist');
    assert(!Object.keys(english).some(id => id.includes('CREDITS')));
    const catalog = require('../kit/runtime/locales/zh-CN.json');
    for (const key of Object.keys(english)) {
        if (english[key]) assert.strictEqual(chinese[key], catalog[english[key]], key);
    }
    for (const name of fs.readdirSync(texts)) {
        const expected = ['zh_CN.json', 'zh_yue_Hans_CN.json'].includes(name) ? chinese : english;
        assert.deepStrictEqual(require(path.join(texts, name)), expected, name);
    }
}

// Check the shipped decoder via the ELF64 program headers used at startup.
function checkDecoderElf(elf) {
    const ET_DYN = 3, PT_DYNAMIC = 2, PT_INTERP = 3;
    const DT_FLAGS_1 = 0x6ffffffbn, DF_1_PIE = 0x08000000n;
    assert.strictEqual(elf.readUInt32LE(0), 0x464c457f);
    assert.strictEqual(elf[4], 2); // ELFCLASS64
    assert.strictEqual(elf.readUInt16LE(18), 62); // EM_X86_64
    assert.strictEqual(elf.readUInt16LE(16), ET_DYN, 'decoder must be built as PIE');
    const table = Number(elf.readBigUInt64LE(32));
    const stride = elf.readUInt16LE(54), count = elf.readUInt16LE(56);
    const paths = [];
    let flags = 0n;
    for (let i = 0; i < count; i++) {
        const header = table + i * stride;
        const type = elf.readUInt32LE(header);
        const start = Number(elf.readBigUInt64LE(header + 8));
        const size = Number(elf.readBigUInt64LE(header + 32));
        if (type === PT_INTERP) paths.push(elf.toString('utf8', start, start + size));
        if (type !== PT_DYNAMIC) continue;
        for (let pos = start; pos < start + size; pos += 16) {
            const tag = elf.readBigUInt64LE(pos);
            if (tag === 0n) break; // DT_NULL
            if (tag === DT_FLAGS_1) flags = elf.readBigUInt64LE(pos + 8);
        }
    }
    assert.deepStrictEqual(paths, ['/lib/ld-linux-x86-64.so.2\0']);
    assert(flags & DF_1_PIE, 'decoder is missing DF_1_PIE');
}

function packaging() {
    const repo = require('../mgu-repo.json'), spec = require('../apps/turn_view_assist/app.json');
    const tool = require('../tools/turn-view-assist-service/component.json');
    const built = require(path.join(appRoot, 'kit/app-spec.json'));
    const defaults = Object.fromEntries(built.settings.map(s => [s.key, s.default]));
    assert.strictEqual(defaults.enabled, false);
    assert.strictEqual(defaults.screen, 'centre');
    assert.strictEqual(defaults.centreSize, 'large');
    assert.strictEqual(defaults.hideDelay, 2);
    assert.strictEqual(defaults.blindSpot, false);
    assert(!('fusion' in defaults));
    assert(!('cameraView' in defaults));
    assert.strictEqual(spec.requires[tool.id], tool.version);
    assert.strictEqual(repo.tools[0].id, tool.id);
    assert.deepStrictEqual(Object.keys(tool.requires).sort(), ['cluster-render', 'idrive7-renderd']);
    assert(!/waze-on-cluster|Maps on cluster/i.test(JSON.stringify([repo, spec, tool])));
    const dir = repo.tools[0].path;
    for (const name of ['turn-view-assist.service', 'turn-view-assist-decoder.service']) {
        assert(tool.units.some(u => u.name === name), name);
        const service = fs.readFileSync(path.join(dir, name), 'utf8').split('[Service]')[1].split(/^\[/m)[0];
        for (const key of ['StandardOutput', 'StandardError']) {
            const entries = service.split('\n').filter(line => line.startsWith(key + '='));
            assert.deepStrictEqual(entries, [key + '=journal'], name + ' ' + key);
        }
    }
    const bridge = fs.readFileSync(path.join(dir, 'bridge.js'), 'utf8');
    assert(!bridge.includes('socket.setTimeout('), 'bridge control lease must remain warm while enabled');
    const unit = fs.readFileSync(path.join(dir, 'turn-view-assist-decoder.service'), 'utf8');
    assert(unit.includes('ExecStart=/var/opt/turn-view-assist-service/current/turn-view-assist-decoder '));
    assert(tool.files.some((f) => f.path === 'turn-view-assist-decoder' && f.mode === '0755'));
    const elf = fs.readFileSync(path.join(dir, 'turn-view-assist-decoder'));
    checkDecoderElf(elf);
    assert(!tool.files.some((f) => f.path.includes('.so')));
    assert.deepStrictEqual(tool.files.map(f => f.path).filter(f => f.endsWith('.js')).sort(),
        ['bridge.js', 'frames.js', 'mgu_render_client.js', 'reports.js', 'screens.js']);
    assert(/^SupplementaryGroups=.*\btm_oap_app\b/m.test(unit));
    assert(elf.includes(Buffer.from('SC05')), 'package needs the matching decoder');
    for (const entry of tool.files.concat(tool.units)) assert(fs.existsSync(path.join(repo.tools[0].path, entry.path || entry.name)));
    const pkg = require(path.join(appRoot, '../package.json'));
    assert.strictEqual(pkg.author, 'ailbs');
    assert.strictEqual(pkg.license, 'MIT');
    assert.strictEqual(pkg.mguAppStartType, 'autostart');
    assert.deepStrictEqual(Object.keys(spec.texts), ['zh-CN']);
    assert.deepStrictEqual(Object.keys(repo.tools[0].texts), ['zh-CN']);
    assert.strictEqual(spec.texts['zh-CN'].title, '转向辅助');
    assert.strictEqual(repo.tools[0].texts['zh-CN'].title, '转向辅助视频服务');
    for (const name of ['indicators', 'session', 'turn', 'camera', 'camera-state', 'link', 'fusion-log']) {
        const file = name + '.js';
        assert.strictEqual(fs.readFileSync(path.join(appRoot, file), 'utf8'),
            fs.readFileSync(path.join('apps/turn_view_assist', file), 'utf8'));
    }
    assert.strictEqual(fs.readFileSync(path.join(appRoot, 'app.js'), 'utf8'),
        fs.readFileSync('apps/turn_view_assist/main.js', 'utf8'));
    for (const file of ['LICENSE', 'NOTICE', 'kit/fonts/UFL-Ubuntu.txt', 'kit/fonts/OFL-NotoSansSC.txt']) {
        assert(fs.existsSync(path.join(appRoot, file)), file);
    }
    assert.deepStrictEqual(pkg.mguHmi, ['ID7']);
    const manifest = require(path.join(appRoot, '../manifest.json'));
    assert.deepStrictEqual(manifest.proxies['de.bmw.body.Light'],
        { instances: '1', attributes: { StatusFunctionsIndicators: 's' } });
    assert.deepStrictEqual(manifest.proxies['de.bmw.dass.XView3D'],
        { instances: '1', attributes: { CurrentState: 'rs' } });
    assert.deepStrictEqual(manifest.proxies['de.bmw.infotainment.video.cameraproxy.ICAM2Proxy'].methods,
        ['clientAttach', 'changeState', 'clientDetach']);
}
(async () => {
    indicatorTest();
    await cameraTest();
    for (const target of ['cluster', 'topLeft', 'topRight']) await switchTest(target);
    linkTest();
    require('./fusion-log')(appRoot);
    await sessionTest();
    await pendingReaderTest();
    await require('./blindspot')(appRoot);
    await require('./diagnostic-timing')(appRoot);
    await require('./lifecycle')(appRoot);
    await require('./enable-cycle')(appRoot);
    await require('./driving')(appRoot);
    await require('./video-session')(appRoot);
    await require('./fusion')(appRoot);
    await delayTest();
    require('./centre')();
    frameTest();
    require('./fusion-route')();
    await require('./cluster')();
    await screenTest();
    await languageTest();
    packaging();
    console.log('OK: camera, session, frame routing, cluster map, MGVF, English and Simplified Chinese UI and Store manifests');
})().catch((e) => { console.error(e); process.exitCode = 1; });
