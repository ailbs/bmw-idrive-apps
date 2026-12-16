'use strict';
const fs = require('fs');
const { composite, geometry, centreGeometry, centreRadius } = require('./warning');
const { ClusterRender } = require('./cluster_render_client');
const { RenderClient, videoOp } = require('./mgu_render_client');
const { W, H, SIZE } = require('./frames');

const STALL_MS = 1000, RETRY_SECONDS = 5;

// Fit the decoded frame over the map, keeping the same pixel scale on both axes.
// The renderer clips around the default centre pivot.
function mapLayout(targets) {
    const map = /(?:^|,)map:([1-9]\d*)x([1-9]\d*)(?:,|$)/.exec(targets);
    if (!map) return null;
    const w = Number(map[1]), h = Number(map[2]);
    const scale = Math.max(w / W, h / H);
    return { x: 0, y: 0, w, h, vw: W, vh: H, sx: scale / (w / W), sy: scale / (h / H) };
}

const inactive = new Set(['parked', 'waiting', 'unavailable']);

class Cluster {
    constructor() {
        const cr = this.cr = new ClusterRender('turn-view-assist');
        cr.on('ready', () => {
            this.layout = mapLayout(cr.targets);
            if (this.layout) this.createLayer();
            else this.unavailable();
        });
        // frame() can accept a frame that is still queued behind a busy socket.
        cr.on('frameSent', (ref) => {
            if (ref !== this.ref) return;
            this.frameState = 'live';
        });
        cr.on('layer', (ref, state, reason) => {
            if (ref !== this.ref) return;
            if (state === 'error') {
                // An existing layer failed. Drop its queued frame as well.
                console.warn('Cluster layer failed', reason);
                cr.drop(ref);
                this.ref = this.layer = this.frameState = undefined;
                this.unavailable();
                return;
            }
            this.layer = state;
            this.keepWaiting();
        });
        cr.on('target', (name, state) => {
            if (name !== 'map') return;
            this.target = state;
            this.keepWaiting();
        });
        cr.on('disconnected', () => {
            // Recreate after the next hello, using that renderer's capabilities.
            if (this.ref) cr.drop(this.ref);
            this.ref = this.layer = this.target = this.frameState = undefined;
            this.problem = this.retryAt = undefined;
        });
        cr.on('refused', (op, ref, reason) => {
            console.warn('Cluster', op, reason);
            if (op !== 'layer' || ref !== this.ref) return;
            this.ref = this.layer = this.frameState = undefined;
            const full = /^too many video (buffers on the display|layers)\b/.test(reason);
            if (!full) return this.unavailable();
            this.problem = 'full';
            this.retryAt = process.uptime() + RETRY_SECONDS;
        });
        cr.connect();
    }
    unavailable() {
        this.cr.close();
        this.problem = 'unavailable';
    }
    createLayer() {
        const cr = this.cr;
        this.retryAt = this.problem = undefined;
        this.ref = cr.video(Object.assign({ target: 'map', klass: 'overlay', exclusive: true,
            contend: true, guide_hold: false, fps: 30, stall_ms: STALL_MS,
            fresh_ms: cr.takesFreshMs ? 250 : undefined }, this.layout));
    }
    get visible() {
        return this.layer === 'shown' && !inactive.has(this.target) && this.frameState === 'live';
    }
    keepWaiting() {
        // As in MapFeed, never withhold the first frame or pause on a layer
        // event alone. Without fresh_ms the renderer needs the latest picture.
        if (!this.frameState || !this.cr.takesFreshMs || !this.cr.takesRepeat) return false;
        if (this.layer !== 'waiting' || !inactive.has(this.target)) {
            if (this.frameState === 'paused') this.frameState = 'resuming';
            return false;
        }
        const now = process.uptime() * 1000;
        if (this.frameState !== 'paused' || now - this.lastRepeat >= STALL_MS / 4) {
            this.frameState = 'paused';
            this.cr.repeat(this.ref);
            this.lastRepeat = now;
        }
        return true;
    }
    frame(atlas, lamp, brightness) {
        // Only a live request can retry. Closing the view leaves no timer behind.
        if (this.retryAt && process.uptime() >= this.retryAt) this.createLayer();
        if (!this.ref || this.keepWaiting()) return;
        this.cr.frame(this.ref, lamp ? composite(atlas, geometry(lamp === 'L', this.layout.sx), brightness) : atlas);
    }
    close() { this.cr.close(); }
}

// MGVF v1 requires separate U and V planes. The decoder packs them
// alongside one another under Y. Publish a complete slot before its sequence.
class Video {
    constructor(file) {
        this.file = file;
        this.fd = fs.openSync(file, 'wx', 0o600);
        this.seq = 0;
        this.i420 = Buffer.allocUnsafe(SIZE);
        const head = Buffer.alloc(64);
        [0x4656474d, 1, W, H, 0, 0, 3].forEach((v, i) => head.writeUInt32LE(v, i * 4));
        fs.ftruncateSync(this.fd, 64 + 3 * SIZE);
        fs.writeSync(this.fd, head, 0, 64, 0);
    }
    write(atlas) {
        const y = W * H, half = W / 2;
        atlas.copy(this.i420, 0, 0, y);
        for (let row = 0; row < H / 2; row++) {
            const src = y + row * W, dst = y + row * half;
            atlas.copy(this.i420, dst, src, src + half);
            atlas.copy(this.i420, dst + y / 4, src + half, src + W);
        }
        const slot = ++this.seq % 3;
        if (fs.writeSync(this.fd, this.i420, 0, SIZE, 64 + slot * SIZE) !== SIZE) throw new Error('Short video write');
        const word = Buffer.alloc(4);
        word.writeUInt32LE(slot, 0);
        fs.writeSync(this.fd, word, 0, 4, 20);
        word.writeUInt32LE(this.seq, 0);
        fs.writeSync(this.fd, word, 0, 4, 16);
    }
    close() {
        fs.closeSync(this.fd);
        fs.unlinkSync(this.file);
    }
}

function centreLayout(area, left) {
    const inset = 24;
    const w = Math.floor(Math.min(area.w * 0.44, (area.h - 2 * inset) * W / H));
    const h = Math.round(w * H / W);
    return { x: left ? area.x + inset : area.x + area.w - w - inset, y: area.y + inset, w, h, radius: h * centreRadius / H };
}

class Centre {
    constructor(left) {
        const gpu = this.gpu = new RenderClient('turn-view-assist', console, { socket: '/run/mgu-renderd/renderd.sock' });
        this.video = new Video('/dev/shm/mgu-video-turn-view-assist-' + process.pid);
        gpu.on('ready', (screen, info) => {
            if (!info || !info.video) return console.warn('Renderer lacks video support');
            const { x, y, w, h, radius } = centreLayout(info.appArea, left);
            gpu.place({ x, y, w, h, scale: 1, ox: 0, oy: 0 });
            gpu.video(1, this.video.file);
            this.op = videoOp(1, 0, 0, w, h, radius);
        });
        gpu.on('state', (s) => { this.visible = s.onScreen; });
        gpu.on('close', () => { this.visible = false; gpu.show(false); this.op = null; });
        gpu.connect();
    }
    frame(atlas, lamp, brightness) {
        if (!this.op) return;
        this.video.write(lamp ? composite(atlas, centreGeometry(lamp === 'L'), brightness) : atlas);
        this.gpu.frameWords(this.op);
        this.gpu.show(true);
    }
    close() {
        this.gpu.show(false);
        this.gpu.close();
        this.video.close();
    }
}

function open(command) {
    return command[0] === 'C' ? new Cluster() : new Centre(command[1] === 'L');
}
module.exports = { open, Video, centreLayout };
