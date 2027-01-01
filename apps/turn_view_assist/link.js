'use strict';
const net = require('net');
const { observe } = require('./fusion-log');
const CONTROL = '/run/turn-view-assist.sock';

// A short renewable lease. Closing the socket also withdraws the picture.
class Link {
    constructor(log, onUnavailable, onVisibility) {
        this.log = log;
        this.onUnavailable = onUnavailable;
        this.onVisibility = onVisibility;
        this.status = 'offline';
        this.command = '0';
        this.lamp = '';
        this.prepared = false;
        this.retry = 0;
        this.sent = this.obsolete = 0;
    }
    prepare(side) {
        const command = prepareCommand(side);
        if (this.command !== command) this.send(command);
        return this.prepared;
    }
    warning(code) {
        if (this.command === '0' || this.command[0] === 'P' || this.lamp === code) return;
        this.lamp = code;
        this.send(this.command);
    }
    send(command) {
        if (command !== this.command) {
            this.lamp = '';
            this.command = command;
            this.prepared = false;
            this.obsolete = this.sent;
            if (this.status !== 'offline' && this.status !== 'waiting') this.status = 'ready';
        }
        if (this.socket && !this.socket.connecting) {
            this.sent++;
            this.socket.write(command + this.lamp + '\n');
        }
    }
    tick(enabled, now) {
        if (!enabled) {
            this.retry = 0;
            if (this.socket) {
                const socket = this.socket;
                this.reset();
                socket.destroy();
            }
            return;
        }
        if (this.socket) return this.send(this.command);
        if (now < this.retry) return;
        this.retry = now + 3000;
        const socket = this.socket = net.createConnection(CONTROL);
        // The control socket is the enabled-session lease. Bridge replies and
        // close/error events provide liveness, so idle periods must not expire
        // the lease and cold-start the decoder on the next turn.
        socket.on('connect', () => { if (this.socket === socket) this.send('0'); });
        // The bridge returns one byte per line, in order. A late reply
        // for the previous display cannot confirm or reject the new one.
        let received = 0;
        socket.on('data', (bytes) => {
            if (this.socket !== socket) return;
            received += bytes.length;
            if (received <= this.obsolete) return;
            const states = { P: 'ready', W: 'waiting', R: 'ready', V: 'visible', B: 'clusterFull', E: 'clusterUnavailable' };
            const previous = this.status;
            const visible = previous === 'visible';
            const reply = String.fromCharCode(bytes[bytes.length - 1]);
            const prepared = this.prepared;
            this.prepared = reply === 'P' && this.command[0] === 'P';
            this.status = states[reply] || 'offline';
            const becameReady = (previous === 'offline' || previous === 'waiting') && this.status === 'ready';
            if (this.status === 'clusterUnavailable' || (this.command[0] === 'P' && reply === 'W')) this.onUnavailable();
            else if (this.onVisibility && (becameReady || prepared !== this.prepared || visible !== (this.status === 'visible'))) this.onVisibility();
        });
        // Subscribe only after the bridge has accepted this controller. No
        // observer reply is needed to prepare, display or withdraw a view.
        socket.once('data', () => {
            if (this.socket === socket) this.closeReports = observe(CONTROL, this.log);
        });
        socket.on('error', (e) => this.log.warn('Video service: ' + e.message));
        socket.on('close', () => {
            if (this.socket !== socket) return;
            const visible = this.status === 'visible';
            const preparing = this.command[0] === 'P';
            this.reset();
            if (preparing) this.onUnavailable();
            else if (visible && this.onVisibility) this.onVisibility();
        });
    }
    reset() {
        if (this.closeReports) this.closeReports();
        this.closeReports = null;
        this.socket = null;
        this.prepared = false;
        this.status = 'offline';
        this.command = '0';
        this.sent = this.obsolete = 0;
        this.lamp = '';
    }
}
const CENTRE_SIZE_CODE = { small: '1', medium: '2', large: '3' };

function prepareCommand(side) {
    return side === 'left' ? 'PLF' : 'PRF';
}

function displayCommand(side, target, size) {
    // The centre window position and lamp state cannot identify the camera.
    const direction = side === 'left' ? 'L' : 'R';
    const view = 'F' + direction;
    if (target === 'cluster') return 'C' + direction + view;
    const corner = target === 'topLeft' ? 'L' : 'R';
    return 'H' + corner + (CENTRE_SIZE_CODE[size] || '') + view;
}
module.exports = { Link, prepareCommand, displayCommand, CENTRE_SIZE_CODE };
