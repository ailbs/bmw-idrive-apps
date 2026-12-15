'use strict';
const fs = require('fs');
const { ClusterRender } = require('./cluster_render_client');
const { RenderClient, videoOp } = require('./mgu_render_client');
const { W, H, SIZE } = require('./frames');

class Cluster {
    constructor() {
        const cr = this.cr = new ClusterRender('turn-view-assist');
        this.ref = cr.video({ target: 'map', klass: 'overlay', exclusive: true, contend: true,
            guide_hold: false, x: 0, y: 36, w: W, h: H, vw: W, vh: H, fps: 30, stall_ms: 1000 });
        cr.on('layer', (ref, state) => { if (ref === this.ref) this.visible = state === 'shown'; });
        cr.on('disconnected', () => { this.visible = false; });
        cr.on('refused', (op, ref, reason) => console.warn('Cluster', op, reason));
        cr.connect();
    }
    frame(atlas) { this.cr.frame(this.ref, atlas); }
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

class Centre {
    constructor(left) {
        const gpu = this.gpu = new RenderClient('turn-view-assist', console, { socket: '/run/mgu-renderd/renderd.sock' });
        this.video = new Video('/dev/shm/mgu-video-turn-view-assist-' + process.pid);
        gpu.on('ready', (screen, info) => {
            if (!info || !info.video) return console.warn('Renderer lacks video support');
            const a = info.appArea;
            const w = Math.floor(a.w * 0.44), h = Math.round(w * H / W);
            gpu.place({ x: left ? a.x + 16 : a.x + a.w - w - 16, y: a.y + a.h - h - 16, w, h, scale: 1, ox: 0, oy: 0 });
            gpu.video(1, this.video.file);
            this.op = videoOp(1, 0, 0, w, h, 12);
        });
        gpu.on('state', (s) => { this.visible = s.onScreen; });
        gpu.on('close', () => { this.visible = false; gpu.show(false); this.op = null; });
        gpu.connect();
    }
    frame(atlas) {
        if (!this.op) return;
        this.video.write(atlas);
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
module.exports = { open, Video };
