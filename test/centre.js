'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { EventEmitter } = require('events');
const { Route } = require('../tools/turn-view-assist-service/bridge');
const { receive, CentreFile, CENTRE } = require('../tools/turn-view-assist-service/frames');
const { open, centreLayout } = require('../tools/turn-view-assist-service/screens');
const { RenderClient, videoOp } = require('../tools/turn-view-assist-service/mgu_render_client');

module.exports = function centreTest() {
    const dir = fs.mkdtempSync(path.resolve('dist/centre-'));
    const marker = path.join(dir, 'active');
    const centre = new CentreFile(dir, marker);
    const socket = new EventEmitter();
    const writes = [];
    socket.write = word => writes.push(word);
    const original = RenderClient.prototype.connect;
    const area = { x: 20, y: 40, w: 1600, h: 520 };
    const route = new Route(open, () => now);
    let now = 0, gpu;
    RenderClient.prototype.connect = function () {
        gpu = this;
        this.emit('ready', null, { video: true, appArea: area });
        this.frameWords = words => { this.last = words; };
    };
    try {
        receive(socket, route, centre);
        socket.emit('data', Buffer.from('SC05'));
        const collision = path.join(dir, 'mgu-video-turn-view-assist-' + process.pid + '-1');
        fs.writeFileSync(collision, 'existing');
        route.select('HL');
        assert(writes.pop().equals(Buffer.alloc(16)), 'abort on file collision');
        assert.strictEqual(fs.readFileSync(collision, 'utf8'), 'existing');
        assert(!fs.existsSync(marker));
        fs.unlinkSync(collision);
        route.select('HL');
        assert(!centre.file, 'no retry on the same signal');
        route.select('0');
        for (const [corner, size] of [['HL1', 'small'], ['HR3', 'large']]) {
            route.select(corner, 'L1');
            const file = centre.file;
            const msg = Buffer.alloc(4);
            msg.writeUInt32LE(CENTRE + route.request, 0);
            now += 119;
            socket.emit('data', msg);
            assert(!route.screen);
            now++;
            socket.emit('data', msg);
            assert.strictEqual(gpu.videos.get(1), file);
            const box = centreLayout(area, corner[1] === 'L', size);
            assert.deepStrictEqual(gpu.last, videoOp(1, 0, 0, box.w, box.h, box.radius));
            assert.strictEqual(gpu.placement.x, box.x);
            assert.strictEqual(gpu.placement.y, box.y);
            assert(gpu.visible);
            gpu.emit('state', { onScreen: true });
            assert.strictEqual(route.select(corner), 'V');
            if (corner[1] === 'R') fs.unlinkSync(file); // Already removed on shutdown.
            route.select('0');
            assert(gpu.closed && !gpu.visible);
            assert(!fs.existsSync(file) && !fs.existsSync(marker));
        }
        // A rejected VIDEO does not close the socket. The renderer can
        // still acknowledge the empty layer, even while fresh frames arrive.
        for (const wasVisible of [false, true]) {
            route.select('HL');
            const msg = Buffer.alloc(4);
            msg.writeUInt32LE(CENTRE + route.request, 0);
            now += 120;
            socket.emit('data', msg);
            if (wasVisible) {
                gpu.emit('state', { onScreen: true });
                assert.strictEqual(route.select('HL'), 'V');
            }
            gpu.emit('renderer-error', 'video 1: cannot open ' + centre.file);
            gpu.last = null;
            for (let ms = 0; ms <= (wasVisible ? 200 : 3200); ms += 200) {
                gpu.emit('state', { onScreen: true });
                socket.emit('data', msg);
                assert.strictEqual(route.select('HL'), 'R', 'an empty layer cannot confirm video');
                assert(!gpu.visible && !gpu.last);
                now += 200;
                route.expire();
            }
            if (wasVisible) {
                gpu.emit('close');
                gpu.emit('ready', null, { video: true, appArea: area });
                socket.emit('data', msg);
                assert(gpu.last && gpu.visible);
                assert.strictEqual(route.select('HL'), 'R');
                gpu.emit('state', { onScreen: true });
                assert.strictEqual(route.select('HL'), 'V');
            }
            route.select('0');
            assert(!fs.existsSync(marker));
        }
        socket.emit('close');
    } finally {
        RenderClient.prototype.connect = original;
        centre.close();
        fs.rmSync(dir, { recursive: true });
    }
};
