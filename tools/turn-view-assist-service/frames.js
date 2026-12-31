'use strict';
const fs = require('fs');

// SC05. One little-endian word per reply, no decoded pixels on this socket.
const W = 1088, H = 408, SIZE = W * H * 3 / 2;
const FLASH_MS = 400;
const centreRadius = H / 12;
const EVENT = 0x08000000, MAX_ID = EVENT - 1, CENTRE = 0x40000000;
const states = 'RVBE';

function unlink(file) {
    try {
        fs.unlinkSync(file);
    } catch (err) {
        if (err.code !== 'ENOENT') throw err;
    }
}

// The bridge owns the pathname for the whole request, including short
// renderer stalls. The unprivileged decoder only writes the frame slots.
class CentreFile {
    constructor(dir, marker) {
        this.dir = dir;
        this.marker = marker;
    }
    select(request) {
        if (this.request === request) return;
        this.close();
        if (!request) return;
        this.request = request;
        const suffix = process.pid + '-' + request;
        const file = this.dir + '/mgu-video-turn-view-assist-' + suffix;
        // Record only an exclusively created file in the private runtime
        // directory. ExecStopPost can remove it even if the bridge is killed.
        let fd;
        try {
            fd = fs.openSync(file, 'wx', 0o600);
            if (this.marker) fs.writeFileSync(this.marker, suffix + '\n', { mode: 0o600 });
            const head = Buffer.alloc(64);
            [0x4656474d, 1, W, H, 0, 0, 3].forEach((v, i) => head.writeUInt32LE(v, i * 4));
            fs.ftruncateSync(fd, 64 + 3 * SIZE);
            if (fs.writeSync(fd, head, 0, 64, 0) !== 64) throw new Error('Short centre header write');
            fs.fchmodSync(fd, 0o620);
            this.file = file;
        } catch (err) {
            if (fd !== undefined) {
                unlink(file);
                if (this.marker) unlink(this.marker);
            }
            console.warn('Centre video setup', err.message);
        } finally {
            if (fd !== undefined) fs.closeSync(fd);
        }
    }
    close() {
        if (this.file) {
            unlink(this.file);
            if (this.marker) unlink(this.marker);
        }
        this.request = this.file = null;
    }
}

function receive(socket, route, centre = new CentreFile('/dev/shm', '/run/turn-view-assist/centre')) {
    const header = Buffer.alloc(4);
    function send(id, command, lamp, phase, fusion) {
        const display = command && command[0] === 'H';
        const word = Buffer.alloc(16);
        centre.select(display ? id : 0);
        // Stop the prepared decoder on setup failure. The existing screen
        // deadline ends this attempt. Do not retry the same file on heartbeats.
        if (display && !centre.file) return socket.write(word);
        word.writeInt32LE(id, 0);
        if (display) word.writeUInt32LE(process.pid, 4);
        if (lamp) {
            word.write(lamp, 8, 2, 'ascii');
            word.writeUInt16LE(phase, 10);
        }
        if (fusion) word.writeInt32LE(fusion.charCodeAt(0), 12);
        socket.write(word);
    }
    let hello = true, offset = 0;
    socket.on('data', (chunk) => {
        for (let i = 0; i < chunk.length;) {
            const n = chunk.copy(header, offset, i);
            offset += n;
            i += n;
            if (offset !== header.length) continue;
            offset = 0;
            if (hello) {
                if (header.toString('latin1') !== 'SC05') return socket.destroy();
                hello = false;
                route.connect(send);
                continue;
            }
            const word = header.readInt32LE(0);
            if (word < 0 && word >= -MAX_ID) {
                route.prepared(-word);
                continue;
            }
            const id = word & MAX_ID;
            if (!id || word < 0 || word > CENTRE + MAX_ID) return socket.destroy();
            if (word & CENTRE) {
                if (id === centre.request && centre.file) route.frame(id, null, centre.file);
            } else if (!centre.request) {
                // Renderer events change visibility without extending frame freshness.
                route.frame(id, states[word >>> 28], null, !!(word & EVENT));
            }
        }
    });
    socket.on('close', () => {
        centre.close();
        route.disconnect();
    });
}
module.exports = { W, H, SIZE, FLASH_MS, centreRadius, CENTRE, MAX_ID, CentreFile, receive };
