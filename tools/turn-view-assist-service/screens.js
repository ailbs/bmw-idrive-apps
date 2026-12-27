'use strict';
const { RenderClient, videoOp } = require('./mgu_render_client');
const { W, H, centreRadius } = require('./frames');

// The native decoder owns the cluster socket. This mirrors only its state
// for the app's existing visibility, retry and terminal-failure decisions.
class ClusterStatus {
    frame(status) {
        this.visible = status === 'V';
        this.problem = status === 'B' ? 'full' : status === 'E' ? 'unavailable' : null;
    }
    close() {}
}

const CENTRE_SIZE_SCALE = { small: 0.64, medium: 0.76, large: 0.84 };
const LEGACY_SCALE = 0.44;
const CENTRE_SIZE_BY_CODE = { '1': 'small', '2': 'medium', '3': 'large' };

function centreLayout(area, left, size) {
    const inset = 24;
    const scale = CENTRE_SIZE_SCALE[size] || LEGACY_SCALE;
    const w = Math.floor(Math.min(area.w * scale, (area.h - 2 * inset) * W / H));
    const h = Math.round(w * H / W);
    return { x: left ? area.x + inset : area.x + area.w - w - inset, y: area.y + inset, w, h, radius: h * centreRadius / H };
}

class Centre {
    constructor(left, size, file) {
        const gpu = this.gpu = new RenderClient('turn-view-assist', console, { socket: '/run/mgu-renderd/renderd.sock' });
        gpu.on('ready', (screen, info) => {
            if (!info || !info.video) return console.warn('Renderer lacks video support');
            const { x, y, w, h, radius } = centreLayout(info.appArea, left, size);
            gpu.place({ x, y, w, h, scale: 1, ox: 0, oy: 0 });
            this.op = videoOp(1, 0, 0, w, h, radius);
            gpu.video(1, file);
        });
        // This client draws only the video. A rejected registration can
        // still produce an on-screen layer. Wait for a fresh registration.
        const invalidate = () => {
            this.op = null;
            this.visible = false;
            gpu.show(false);
        };
        gpu.on('state', (s) => { this.visible = !!this.op && s.onScreen; });
        gpu.on('renderer-error', invalidate);
        gpu.on('close', invalidate);
        gpu.connect();
    }
    frame() {
        if (!this.op) return;
        this.gpu.frameWords(this.op);
        this.gpu.show(true);
    }
    close() {
        this.gpu.show(false);
        this.gpu.close();
    }
}

function open(command, file) {
    return command[0] === 'C' ? new ClusterStatus() : new Centre(command[1] === 'L', CENTRE_SIZE_BY_CODE[command[2]], file);
}
module.exports = { open, centreLayout, CENTRE_SIZE_SCALE, CENTRE_SIZE_BY_CODE };
