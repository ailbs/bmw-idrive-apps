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
        this.retry = 0;
        this.sent = this.obsolete = 0;
    }
    warning(code) {
        if (this.command === '0' || this.lamp === code) return;
        this.lamp = code;
        this.send(this.command);
    }
    send(command) {
        if (command !== this.command) {
            this.lamp = '';
            this.command = command;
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
            const states = { W: 'waiting', R: 'ready', V: 'visible', B: 'clusterFull', E: 'clusterUnavailable' };
            const visible = this.status === 'visible';
            this.status = states[String.fromCharCode(bytes[bytes.length - 1])] || 'offline';
            if (this.status === 'clusterUnavailable') this.onUnavailable();
            else if (this.onVisibility && visible !== (this.status === 'visible')) this.onVisibility();
        });
        socket.on('error', (e) => this.log.warn('Video service: ' + e.message));
        socket.on('close', () => {
            const visible = this.status === 'visible';
            this.socket = null;
            this.status = 'offline';
            this.command = '0';
            this.sent = this.obsolete = 0;
            this.lamp = '';
            if (visible && this.onVisibility) this.onVisibility();
        });
    }
}
module.exports = { Link };
