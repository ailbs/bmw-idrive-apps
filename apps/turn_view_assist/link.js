'use strict';
const net = require('net');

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
        const command = side === 'left' ? 'PL' : 'PR';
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
            if (this.socket) this.socket.destroy();
            return;
        }
        if (this.socket) return this.send(this.command);
        if (now < this.retry) return;
        this.retry = now + 3000;
        const socket = this.socket = net.createConnection('/run/turn-view-assist.sock');
        socket.setTimeout(1800, () => socket.destroy());
        socket.on('connect', () => this.send('0'));
        // The bridge returns one byte per line, in order. A late reply
        // for the previous display cannot confirm or reject the new one.
        let received = 0;
        socket.on('data', (bytes) => {
            received += bytes.length;
            if (received <= this.obsolete) return;
            const states = { P: 'ready', W: 'waiting', R: 'ready', V: 'visible', B: 'clusterFull', E: 'clusterUnavailable' };
            const visible = this.status === 'visible';
            const reply = String.fromCharCode(bytes[bytes.length - 1]);
            const prepared = this.prepared;
            this.prepared = reply === 'P' && this.command[0] === 'P';
            this.status = states[reply] || 'offline';
            if (this.status === 'clusterUnavailable' || (this.command[0] === 'P' && reply === 'W')) this.onUnavailable();
            else if (this.onVisibility && (prepared !== this.prepared || visible !== (this.status === 'visible'))) this.onVisibility();
        });
        socket.on('error', (e) => this.log.warn('Video service: ' + e.message));
        socket.on('close', () => {
            const visible = this.status === 'visible';
            const preparing = this.command[0] === 'P';
            this.socket = null;
            this.prepared = false;
            this.status = 'offline';
            this.command = '0';
            this.sent = this.obsolete = 0;
            this.lamp = '';
            if (preparing) this.onUnavailable();
            else if (visible && this.onVisibility) this.onVisibility();
        });
    }
}
module.exports = { Link };
