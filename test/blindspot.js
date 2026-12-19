'use strict';
const assert = require('assert');
const { EventEmitter } = require('events');
const { Route, control } = require('../tools/turn-view-assist-service/bridge');
const { geometry, centreGeometry } = require('../tools/turn-view-assist-service/warning');
const { W, H } = require('../tools/turn-view-assist-service/frames');

module.exports = async function testBlindSpot(root) {
    const { decode, lamps } = require(root + '/blindspot/decoder');
    const { Monitor, PERIOD } = require(root + '/blindspot/monitor');
    const { Reader } = require(root + '/blindspot/reader');
    const signals = require(root + '/kit/signals');
    const log = { info() {}, warn() {} };
    assert.strictEqual(PERIOD, 300);
    for (const value of [13, 255, 5, undefined]) assert.strictEqual(decode(value).state, 'UNKNOWN');
    for (const value of [2, 3, 4]) assert.deepStrictEqual(decode(value), { state: 'FLASHING', level: value - 1 });
    assert.strictEqual(decode(0).state, 'OFF');
    assert.strictEqual(lamps([98, 211, 70, 0, 0]), null);
    assert.strictEqual(lamps([98, 211, 71, 0]), null);

    const pending = [], changes = [];
    const monitor = new Monitor({
        read: active => new Promise(resolve => pending.push({ active, resolve })),
        close() {},
    }, (side, value) => changes.push([side, value.state]), log);
    monitor.select('left');
    monitor.select('left');
    monitor.select('right');
    assert.strictEqual(pending.length, 1);
    assert(!pending[0].active());
    pending[0].resolve({ left: decode(1) });
    await new Promise(resolve => setImmediate(resolve));
    assert.deepStrictEqual(changes, []);
    const poll = monitor.poll(monitor.session);
    pending[1].resolve({ right: decode(4) });
    await poll;
    assert.deepStrictEqual(changes, [['right', 'FLASHING']]);
    monitor.close();
    assert.strictEqual(monitor.current.state, 'UNKNOWN');
    assert(!pending[1].active());

    let receive, calls = 0, mode = 'read', closed = 0;
    const proxy = { shutdown() { closed++; } };
    const bus = {
        watch: async () => proxy,
        proxy: async () => proxy,
        on: async (p, name, fn) => { receive = fn; },
        onAvailable: async (p, fn) => fn(true),
        call: async (p, name, params, ms, active) => {
            calls++;
            assert(active());
            assert.strictEqual(ms, 150);
            assert.strictEqual(name, 'sendTasuRequest');
            assert.deepStrictEqual([params.targetAddress, params.serviceID, ...params.udsData], [64, 34, 211, 71]);
            if (mode === 'busy') return 'APP_REQUEST_TEMPORARILY_NOT_ACCEPTED';
            const reply = bytes => receive({ udsResponse: [0,0,0,0,0,0,64,0,0,...bytes] });
            if (mode === 'read') reply([98, 211, 71, 1, 3]);
            if (mode === 'deny') reply([127, 34, 49]);
            return 'NO_ERROR';
        },
    };
    const reader = new Reader(bus, log);
    const read = () => reader.read(() => true);
    assert.deepStrictEqual(await read(), { left: decode(1), right: decode(3) });
    for (mode of ['busy', 'timeout']) {
        assert.strictEqual(await read(), null);
        assert.strictEqual(reader.diag.listenerCount('frame'), 0);
    }
    // The timed-out read must be drained before another physical request.
    receive({ udsResponse: [0,0,0,0,0,0,64,0,0,98,211,71,0,0] });
    mode = 'deny';
    await assert.rejects(read, /refused/);
    assert.strictEqual(calls, 4);
    await reader.close();
    assert(closed > 0);
    const unsupported = new Reader({ ...bus, proxy: async () => { throw Error('missing'); } }, log);
    assert.strictEqual(await unsupported.read(() => true), null);
    await unsupported.close();
    assert.strictEqual(calls, 4);
    const camera = signals.call({ callMethod: () => Promise.resolve('ok') }, 'camera');
    assert.strictEqual(await signals.call({}, 'sample', {}, 150, () => true), 'BUSY');
    assert.strictEqual(await camera, 'ok');
    assert.strictEqual(await signals.call({}, 'sample', {}, 150, () => false), 'BUSY');

    const requests = [];
    let now = 0;
    const route = new Route(() => ({ close() {}, frame(...args) { assert.deepStrictEqual(args, [null]); } }), () => now);
    route.connect((id, command, lamp, phase) => requests.push([id, command, lamp, phase]));
    const socket = Object.assign(new EventEmitter(), { setTimeout() {}, write() {}, destroy() { this.invalid = true; } });
    control(socket, route);
    socket.emit('data', 'HLR');
    socket.emit('data', '2\n');
    // Native code owns per-frame brightness. Renewals carry the warning
    // and its phase, even across a severity change in the same pulse.
    for (now of [150, 210, 350, 410]) {
        route.select('HL', 'R3');
        route.frame(route.request, null);
    }
    route.select('HL', 'R1');
    now += 20;
    route.select('HL', 'R2');
    route.select('HL');
    assert.deepStrictEqual(requests, [
        [1, 'HL', 'R2', 0], [1, 'HL', 'R3', 150], [1, 'HL', 'R3', 210], [1, 'HL', 'R3', 350],
        [1, 'HL', 'R3', 10], [1, 'HL', 'R1', 0], [1, 'HL', 'R2', 0], [1, 'HL', '', 0],
    ]);
    socket.emit('data', 'CLR1\n');
    assert(socket.invalid);
    now += 701;
    route.expire();
    assert.strictEqual(route.command, '0');

    // The simulator receives the light profile and position, not video pixels.
    for (const left of [true, false]) {
        const edge = geometry(left, 480 / H);
        assert.deepStrictEqual([edge.left, edge.x, edge.width], [left, left ? 80 : W - 80, 120]);
        assert.strictEqual(edge.columns.length, edge.width / 2);
        assert.strictEqual(edge.rows.length, H / 2);
        assert.strictEqual(edge.rim.length, edge.rows.length * edge.core / 2);
        assert.deepStrictEqual([edge.rows[0], edge.rows[H / 4]], [0, 255]);
        const rounded = centreGeometry(left);
        assert.deepStrictEqual([rounded.left, rounded.x, rounded.width], [left, left ? 0 : W, 102]);
        assert.strictEqual(rounded.profile.length, 41 * rounded.width);
    }
    console.log('Blind spot diagnostics, session, routing and simulator profiles passed');
};
