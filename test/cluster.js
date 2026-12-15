'use strict';
const assert = require('assert');
const net = require('net');
const EventEmitter = require('events');
const { Route } = require('../tools/turn-view-assist-service/bridge');
const { open } = require('../tools/turn-view-assist-service/screens');
const { W, H, SIZE } = require('../tools/turn-view-assist-service/frames');

// Exercise the bundled client and its wire format with a simulated renderer.
class Renderer extends EventEmitter {
    constructor() {
        super();
        this.messages = [];
        this.frames = [];
        this.writable = true;
    }
    write(bytes) {
        assert.strictEqual(bytes.readUInt32LE(0), bytes.length - 4);
        if (bytes[4] === 0x4a) this.messages.push(JSON.parse(bytes.slice(5).toString()));
        else {
            assert.strictEqual(bytes[4], 0x46);
            assert.strictEqual(bytes.length, 19 + SIZE);
            this.frames.push(bytes.slice(19));
        }
        return this.writable;
    }
    send(ev, fields) {
        const msg = Buffer.from(JSON.stringify(Object.assign({ ev }, fields)));
        const head = Buffer.alloc(5);
        head.writeUInt32LE(msg.length + 1, 0);
        head[4] = 0x4a;
        this.emit('data', Buffer.concat([head, msg]));
    }
    destroy() { this.emit('close'); }
}

module.exports = async function clusterTest() {
    const connect = net.connect;
    const uptime = process.uptime;
    let socket, screen, now = 0;
    process.uptime = () => now;
    net.connect = () => (socket = new Renderer());
    try {
        screen = open('CL');
        const first = Buffer.alloc(SIZE, 71), fresh = Buffer.alloc(SIZE, 182);
        socket.emit('connect');
        screen.frame(first);
        assert.deepStrictEqual(socket.messages.map(m => m.op), ['hello']);
        socket.send('hello', { targets: 'panel:1920x720,map:1088x480,hud:800x480', fresh_ms: 1, repeat: 1 });
        const layer = socket.messages[1], ref = layer.ref;
        assert.deepStrictEqual(layer, { op: 'layer', ref, target: 'map', kind: 'video',
            class: 'overlay', exclusive: 1, contend: 1, guide_hold: 0, x: 0, y: 0,
            w: 1088, h: 480, vw: W, vh: H, fps: 30, stall_ms: 1000, sx: 480 / H, sy: 1, fresh_ms: 250 });
        assert.strictEqual(layer.w * layer.sx / W, layer.h / H);
        assert.strictEqual((layer.w * layer.sx - layer.w) / 2, 96);
        // Markers across the decoded picture, before the cluster's own masks.
        const inMap = fraction => Math.abs(fraction - 0.5) * layer.sx <= 0.5;
        assert.deepStrictEqual([0.07, 0.08, 0.5, 0.92, 0.93].map(inMap), [false, true, true, true, false]);
        const target = state => socket.send('target', { target: 'map', state });
        const state = value => socket.send('layer', { ref, state: value });
        state('waiting');
        target('waiting');
        screen.frame(first);
        assert(socket.frames[0].equals(Buffer.alloc(SIZE, 71)));
        target('acquiring');
        screen.frame(fresh);
        assert.strictEqual(socket.frames.length, 2);
        state('shown');
        socket.send('target', { target: 'hud', state: 'parked' });
        socket.send('layer', { ref: ref + 1, state: 'hidden' });
        assert(screen.visible);
        for (const blocked of ['parked', 'waiting', 'unavailable']) {
            socket.writable = false;
            screen.frame(first);
            screen.frame(first); // queued by backpressure
            const before = socket.frames.length, count = socket.messages.length;
            target(blocked);
            assert(!screen.visible);
            state('waiting');
            socket.writable = true;
            socket.emit('drain');
            screen.frame(first);
            assert.deepStrictEqual(socket.messages.slice(count), [{ op: 'repeat', ref }]);
            now += 0.25;
            screen.frame(first);
            assert.strictEqual(socket.messages.length, count + 2);
            assert.strictEqual(socket.frames.length, before);
            target('shown');
            state('shown');
            assert(!screen.visible);
            screen.frame(fresh);
            assert(screen.visible);
            assert.strictEqual(socket.frames.length, before + 1);
            assert(socket.frames[before].equals(Buffer.alloc(SIZE, 182)));
        }
        // A new picture may still be queued when the renderer reports shown.
        socket.writable = false;
        screen.frame(first);
        state('waiting');
        target('parked');
        const sent = socket.frames.length;
        target('shown');
        state('shown');
        screen.frame(first);
        screen.frame(fresh);
        assert.strictEqual(socket.frames.length, sent);
        assert.strictEqual(screen.visible, false, 'queued frame reported as visible');
        socket.writable = true;
        socket.emit('drain');
        assert.strictEqual(socket.frames.length, sent + 1);
        assert(socket.frames[sent].equals(fresh));
        assert(screen.visible);

        const old = socket;
        const reconnect = new Promise(resolve => {
            net.connect = () => { socket = new Renderer(); resolve(); return socket; };
        });
        old.destroy();
        assert(!screen.visible);
        await reconnect;
        socket.emit('connect');
        assert.deepStrictEqual(socket.messages.map(m => m.op), ['hello']);
        socket.send('hello', { targets: 'map:1440x480', repeat: 1 });
        const next = socket.messages[1];
        assert(!('fresh_ms' in next));
        assert.notStrictEqual(next.ref, ref);
        assert.strictEqual(next.w, 1440);
        assert.strictEqual(next.h, 480);
        assert.strictEqual(next.sx, 1);
        assert.strictEqual(next.h * next.sy, 540); // wider map clips 30 rows at each edge
        assert.strictEqual(next.fps, 30);
        target('parked');
        socket.send('layer', { ref: next.ref, state: 'waiting' });
        screen.frame(first);
        screen.frame(fresh);
        assert.strictEqual(socket.frames.length, 2);
        assert.strictEqual(socket.messages.length, 2);
        screen.close();

        // Send a real bridge request. A refused layer must not keep queuing
        // frames or cause an idle camera to re-open after the turn.
        const route = new Route(open, () => now * 1000);
        route.connect(() => {});
        route.select('CR');
        now += 0.15;
        const frame = () => route.frame(route.request, fresh);
        frame();
        screen = route.screen;
        socket.emit('connect');
        socket.send('hello', { targets: 'map:1280x480' });
        const created = socket.messages[1];
        assert.strictEqual(created.sx, 1);
        assert.strictEqual(created.sy, 1);
        const refused = { op: 'layer', ref: created.ref, reason: 'too many video buffers on the display (at most 2)' };
        socket.send('error', Object.assign({}, refused, { ref: 999 }));
        assert.strictEqual(route.select('CR'), 'R');
        socket.writable = false;
        frame();
        frame();
        socket.send('error', refused);
        socket.writable = true;
        socket.emit('drain');
        assert.strictEqual(socket.frames.length, 1);
        // Keep the turn active across the retry interval.
        for (let i = 0; i < 24; i++) {
            now += 0.2;
            assert.strictEqual(route.select('CR'), 'B');
            frame();
            route.expire();
        }
        assert.strictEqual(socket.messages.length, 2);
        assert.strictEqual(socket.frames.length, 1);
        now += 0.25;
        frame();
        const renewed = socket.messages[2];
        assert.notStrictEqual(renewed.ref, created.ref);
        assert.strictEqual(socket.frames.length, 2);
        socket.send('layer', { ref: renewed.ref, state: 'shown' });
        assert.strictEqual(route.select('CR'), 'V');
        socket.send('layer', { ref: created.ref, state: 'error', reason: 'obsolete layer' });
        assert.strictEqual(route.select('CR'), 'V');
        socket.writable = false;
        frame();
        frame();
        const beforeError = socket.frames.length;
        socket.send('layer', { ref: renewed.ref, state: 'error', reason: 'render failure' });
        socket.writable = true;
        socket.emit('drain');
        // A stall between the renderer error and the next control heartbeat
        // must not erase the terminal response or open a new layer.
        const failedSocket = socket;
        now += 0.36;
        route.expire();
        assert.strictEqual(route.select('CR'), 'E');
        now += 0.15;
        frame();
        assert.strictEqual(socket, failedSocket);
        route.disconnect();
        const restarted = [];
        route.connect(request => restarted.push(request));
        assert.strictEqual(route.select('CR'), 'E');
        assert.deepStrictEqual(restarted, []);
        assert.deepStrictEqual(socket.messages.pop(), { op: 'drop', ref: renewed.ref });
        frame();
        assert.strictEqual(socket.frames.length, beforeError);
        now += 0.71;
        route.expire();
        assert.strictEqual(route.command, '0');
        assert.strictEqual(route.screen, null);

        route.select('CL');
        now += 0.15;
        frame();
        screen = route.screen;
        socket.emit('connect');
        socket.send('hello', { targets: 'map:1088x480' });
        socket.send('error', { op: 'layer', ref: socket.messages[1].ref, reason: 'too many video layers' });
        assert.strictEqual(route.select('CL'), 'B');
        route.select('0');
        now += 6;
        frame();
        assert.strictEqual(socket.messages.length, 2);
        assert.strictEqual(route.screen, null);

        for (const targets of ['panel:1920x720', 'map:0x480', 'map:bad', 'map:1088x480']) {
            route.select('CL');
            now += 0.15;
            frame();
            screen = route.screen;
            socket.emit('connect');
            socket.send('hello', { targets });
            if (targets === 'map:1088x480') {
                socket.send('error', { op: 'layer', ref: socket.messages[1].ref, reason: 'unknown target' });
            } else assert.strictEqual(socket.messages.length, 1);
            socket.emit('close');
            assert.strictEqual(route.select('CL'), 'E');
            route.select('0');
            now += 6;
            frame();
            assert.strictEqual(socket.frames.length, 0);
        }
    } finally {
        if (screen) screen.close();
        process.uptime = uptime;
        net.connect = connect;
    }
};
