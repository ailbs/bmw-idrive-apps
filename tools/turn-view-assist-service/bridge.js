'use strict';
const net = require('net');
const { receive, MAX_ID, FLASH_MS } = require('./frames');
const screens = require('./screens');
const { Reports } = require('./reports');

// PLF/PRF prepare a fused source. A display appends FL/FR independently
// of its window corner and of any optional mirror warning.
function parseCommand(word) {
    const match = /^(0|P[LR]F?|(H[LR][1-3]?|C[LR])(?:F([LR]))?)([LR][1-4])?$/.exec(word);
    if (!match) return null;
    const [, command, display, view = '', lamp = ''] = match;
    const cluster = command[0] === 'C' && command[1];
    if (cluster && view && cluster !== view) return null;
    const side = view || cluster;
    if (lamp && (!display || (side && side !== lamp[0]))) return null;
    const fusion = command[0] === 'P' && command[2] === 'F' ? command[1] : view;
    return { command, display, fusion, lamp };
}

class Route {
    constructor(open, now) {
        this.open = open;
        this.now = now;
        this.request = 0;
        this.command = '0';
        this.fusion = '';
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
        this.send(id, this.command, this.lamp, phase, this.fusion);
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
    select(word, warning = '') {
        // Socket commands already include the optional lamp. In-process
        // callers can supply it separately, using the same protocol.
        const parsed = parseCommand(word + warning);
        if (!parsed) return null;
        const { command, display, fusion, lamp } = parsed;
        // Preserve one ordered response per command, even on early cancellation.
        this.finishPrepare(this.ready ? 'R' : 'W');
        // Never infer a fused source from a display, or reopen one on a
        // reconnect. Only an acknowledged, unexpired preparation can start it.
        const now = this.now();
        const expired = this.fusion && now >= this.until;
        const unarmed = this.command[0] === 'P' && !this.armed;
        const failedSwitch = this.failed && command !== this.command;
        if (display && (fusion !== this.fusion || expired || (fusion && (unarmed || failedSwitch)))) {
            this.select('0');
            return 'W';
        }
        // Warning updates share the video lease but never restart a camera request.
        const flashing = lamp && lamp[1] !== '1';
        if (flashing && (this.command !== command || !this.lamp || this.lamp[0] !== lamp[0] || this.lamp[1] === '1')) {
            this.lampSince = now;
        }
        this.lamp = lamp;
        if (command !== this.command || expired) {
            this.hide();
            const promote = this.armed && now < this.until &&
                (command[0] === 'H' || (command[0] === 'C' && command[1] === this.command[1]));
            this.armed = false;
            this.command = command;
            this.display = display;
            this.fusion = fusion;
            if (command !== '0' && !promote) this.request = (this.request % MAX_ID) + 1;
            if (this.ready) this.dispatch();
        } else if (this.ready && !this.failed && display) {
            this.dispatch(); // Renew direct publishing and update the warning side.
        }
        this.until = now + 700;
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
        if (!this.screen) this.screen = this.open(this.display, file);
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
        if (pending.length > 7) return socket.destroy();
        for (const word of commands) {
            const code = route.select(word);
            if (code === null) return socket.destroy();
            // Report native readiness immediately, without an extra 200 ms heartbeat.
            if (word[0] === 'P' && code === 'R') route.prepareReply = value => socket.write(value);
            else socket.write(code);
        }
    });
}

function serve() {
    const route = new Route((command, file) => {
        console.info('Decoded frame received, opening display ' + command + ' request=' + route.request);
        return screens.open(command, file);
    }, () => Math.floor(process.uptime() * 1000));
    const reports = new Reports(route);
    let owner, decoder, idle;
    const app = net.createServer((socket) => {
        if (owner) return reports.subscribe(socket);
        reports.close();
        owner = socket;
        clearTimeout(idle);
        socket.on('error', (e) => console.warn('Control', e.message));
        socket.on('close', () => {
            reports.release();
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
    const path = '/run/turn-view-assist/frames.sock';
    reports.listen(path);
    feed.listen(path);
    setInterval(() => route.expire(), 50);
    process.on('SIGTERM', () => { route.select('0'); process.exit(0); });
}
if (require.main === module) serve();
module.exports = { Route, control };
