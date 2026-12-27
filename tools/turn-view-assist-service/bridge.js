'use strict';
const net = require('net');
const { receive, MAX_ID, FLASH_MS } = require('./frames');
const screens = require('./screens');

class Route {
    constructor(open, now) {
        this.open = open;
        this.now = now;
        this.request = 0;
        this.command = '0';
    }
    get ready() { return !!this.send; }
    // A terminal failure belongs to the current command. Keep it until
    // withdrawal, expiry or a different display, even if the decoder restarts.
    get failed() { return this.screen && this.screen.problem === 'unavailable'; }
    connect(send) {
        this.send = send;
        if (this.command !== '0' && !this.failed) this.dispatch();
    }
    dispatch() {
        const id = this.command === '0' ? 0 : this.command[0] === 'P' ? -this.request : this.request;
        const phase = this.lamp && this.lamp[1] !== '1' ? (this.now() - this.lampSince) % FLASH_MS : 0;
        this.send(id, this.command, this.lamp, phase);
    }
    prepared(request) {
        if (this.command[0] !== 'P' || request !== this.request || this.now() >= this.until) return;
        this.armed = true;
        this.finishPrepare('P');
    }
    finishPrepare(code) {
        const reply = this.prepareReply;
        this.prepareReply = null;
        if (reply) reply(code);
    }
    disconnect() {
        this.send = null;
        if (!this.failed) this.select('0');
    }
    hide() {
        if (this.screen) this.screen.close();
        this.screen = null;
        this.start = this.now();
    }
    select(command, lamp = '') {
        // Preserve one ordered response per command, even on early cancellation.
        this.finishPrepare(this.ready ? 'R' : 'W');
        // Warning updates share the video lease but never restart a camera request.
        const flashing = lamp && lamp[1] !== '1';
        if (flashing && (this.command !== command || !this.lamp || this.lamp[0] !== lamp[0] || this.lamp[1] === '1')) {
            this.lampSince = this.now();
        }
        this.lamp = lamp;
        if (command !== this.command) {
            this.hide();
            const promote = this.armed && this.now() < this.until &&
                (command[0] === 'H' || (command[0] === 'C' && command[1] === this.command[1]));
            this.armed = false;
            this.command = command;
            if (command !== '0' && !promote) this.request = (this.request % MAX_ID) + 1;
            if (this.ready) this.dispatch();
        } else if (this.ready && !this.failed && (command[0] === 'H' || command[0] === 'C')) {
            this.dispatch(); // Renew direct publishing and update the warning side.
        }
        this.until = this.now() + 700;
        if (this.failed) return 'E';
        if (!this.ready) return 'W';
        if (command[0] === 'P') return this.armed ? 'P' : 'R';
        if (!this.screen) return 'R';
        if (this.screen.problem === 'full') return 'B';
        return this.screen.visible ? 'V' : 'R';
    }
    frame(request, status, file, event = false) {
        const now = this.now();
        if (this.command[0] === 'P' || request !== this.request || this.failed) return;
        if (!this.ready || this.command === '0' || now >= this.until) return;
        if (status !== 'E' && (now - this.start < 120 || (event && !this.screen))) return;
        if (!this.screen) this.screen = this.open(this.command, file);
        this.screen.frame(status);
        if (!event) this.last = now;
    }
    expire() {
        if (this.now() >= this.until) this.select('0');
        if (this.screen && !this.failed && this.now() - this.last > 350) this.hide();
    }
}

function control(socket, route) {
    let pending = '';
    // The app keeps this control socket while the feature is enabled. The
    // owner closes it on disable or shutdown, so an idle timeout would restart
    // the bridge and decoder during normal use.
    socket.on('data', (bytes) => {
        pending += bytes.toString('utf8');
        const commands = pending.split('\n');
        pending = commands.pop();
        if (pending.length > 5) return socket.destroy();
        for (const word of commands) {
            const match = /^(0|H[LR](?:[1-3])?|[PC][LR])([LR][1-4])?$/.exec(word);
            if (!match || (match[2] && (match[1] === '0' || match[1][0] === 'P' ||
                (match[1][0] === 'C' && match[1][1] !== match[2][0])))) return socket.destroy();
            const code = route.select(match[1], match[2]);
            // Report native readiness immediately, without an extra 200 ms heartbeat.
            if (match[1][0] === 'P' && code === 'R') route.prepareReply = value => socket.write(value);
            else socket.write(code);
        }
    });
}

function serve() {
    const route = new Route((command, file) => {
        console.info('Decoded frame received, opening display ' + command + ' request=' + route.request);
        return screens.open(command, file);
    }, () => Math.floor(process.uptime() * 1000));
    let owner, decoder, idle;
    const app = net.createServer((socket) => {
        if (owner) return socket.destroy();
        owner = socket;
        clearTimeout(idle);
        socket.on('error', (e) => console.warn('Control', e.message));
        socket.on('close', () => {
            route.prepareReply = null;
            route.select('0');
            owner = null;
            idle = setTimeout(() => process.exit(0), 3000);
        });
        control(socket, route);
    });
    app.listen({ fd: 3 }); // turn-view-assist.socket, tm_oap_app only
    const feed = net.createServer((socket) => {
        if (decoder) return socket.destroy();
        decoder = socket;
        console.info('Decoder connected');
        socket.on('error', (e) => console.warn('Decoder', e.message));
        socket.on('close', () => { decoder = null; console.info('Decoder disconnected'); });
        receive(socket, route);
    });
    process.umask(0o117);
    feed.listen('/run/turn-view-assist/frames.sock');
    setInterval(() => route.expire(), 50);
    process.on('SIGTERM', () => { route.select('0'); process.exit(0); });
}
if (require.main === module) serve();
module.exports = { Route, control };
