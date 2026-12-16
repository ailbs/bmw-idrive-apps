'use strict';
const assert = require('assert');
const { EventEmitter } = require('events');
const { Route, control } = require('../tools/turn-view-assist-service/bridge');
const { geometry, centreGeometry, composite } = require('../tools/turn-view-assist-service/warning');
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

    const frames = [], requests = [];
    let now = 0;
    const route = new Route(() => ({ close() {}, frame: (_, side, level) => frames.push([side, level]) }), () => now);
    route.connect(request => requests.push(request));
    const socket = Object.assign(new EventEmitter(), { setTimeout() {}, write() {}, destroy() { this.invalid = true; } });
    control(socket, route);
    socket.emit('data', 'HLR');
    socket.emit('data', '2\n');
    for (now of [150, 210, 350, 410]) route.frame(route.request, null);
    route.select('HL', 'R1');
    route.frame(route.request, null);
    route.select('HL');
    route.frame(route.request, null);
    assert.deepStrictEqual(frames, [['R', 0.5], ['', 0], ['R', 0.5], ['R', 1], ['R', 1], ['', 0]]);
    assert.deepStrictEqual(requests, [1]);
    socket.emit('data', 'CLR1\n');
    assert(socket.invalid);
    now += 701;
    route.expire();
    assert.strictEqual(route.command, '0');

    const atlas = Buffer.alloc(W * H * 1.5, 100);
    for (const left of [true, false]) for (const scale of [1, 480 / 408]) {
        const edge = geometry(left, scale);
        const out = composite(atlas, edge);
        const crop = Math.floor((W - W / scale) / 2);
        const half = composite(atlas, edge, 0.5);
        const rim = left ? crop : W - 1 - crop;
        const peak = out[H / 2 * W + rim];
        assert.strictEqual(peak, 188);
        assert.strictEqual(half[H / 2 * W + rim], 144);
        assert.strictEqual(out[rim], 100);
        assert.strictEqual(out[(H - 1) * W + rim], 100);
        assert(out[H / 4 * W + rim] < peak);
        assert(out[H / 4 * W + rim] > out[H / 8 * W + rim]);
        for (let y = 0; y < H; y++) {
            const pixel = d => out[y * W + (left ? crop + d : W - 1 - crop - d)];
            assert.strictEqual(pixel(0), out[(H - 1 - y) * W + rim]);
            if (y === H / 8) assert(pixel(0) > pixel(4));
            if (y === H / 2) {
                assert.strictEqual(pixel(4), peak);
                assert(pixel(4) - pixel(8) >= 20);
                assert(pixel(8) > pixel(edge.width / 2));
                assert(pixel(edge.width / 2) > 100);
            }
            assert.strictEqual(pixel(edge.width), 100);
            assert.strictEqual(pixel(W - 2 * crop - 1), 100);
            if (crop) assert.strictEqual(pixel(-2), 100); // one chroma pair can straddle the crop
        }
    }
    const left = centreGeometry(true), right = centreGeometry(false);
    const a = composite(atlas, left), b = composite(atlas, right);
    for (let y = 0; y < H; y++) {
        for (let d = 0; d <= left.width; d++) {
            assert.strictEqual(a[y * W + d], b[y * W + W - 1 - d]);
            assert.strictEqual(a[y * W + d], a[(H - 1 - y) * W + d]);
        }
    }
    const { centreLayout } = require('../tools/turn-view-assist-service/screens');
    for (const width of [1092, 1790, 2182]) {
        const { w, h, radius } = centreLayout({ x: 0, y: 0, w: width, h: 700 }, true);
        const sample = (x, y) => a[Math.floor(y * H / h) * W + Math.floor(x * W / w)];
        assert.strictEqual(radius, h / 12);
        // Sample just inside the 45-degree bend, then on the horizontal tangent.
        assert(sample(radius * 0.35, radius * 0.35) > 175);
        assert(sample(radius, 1) < 115);
        assert(sample(1, radius) > 185);
        assert(sample(1, h / 2) > 185);
    }
    const dim = composite(atlas, left, 0.5);
    assert.strictEqual(dim[H / 2 * W], Math.round((100 + a[H / 2 * W]) / 2));
    assert.strictEqual(a[H / 2 * W + left.width], 100);
    assert(atlas.every(v => v === 100));
    console.log('Blind spot diagnostics, session, routing and overlay passed');
};
