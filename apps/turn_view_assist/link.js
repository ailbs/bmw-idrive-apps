'use strict';
const net = require('net');

// A short renewable lease. Closing the socket also withdraws the picture.
class Link {
    constructor(log) {
        this.log = log;
        this.status = 'offline';
        this.command = '0';
        this.retry = 0;
    }
    send(command) {
        this.command = command;
        if (this.socket && !this.socket.connecting) this.socket.write(command + '\n');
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
        socket.on('data', (bytes) => {
            this.status = { W: 'waiting', R: 'ready', V: 'visible' }[String.fromCharCode(bytes[bytes.length - 1])] || 'offline';
        });
        socket.on('error', (e) => this.log.warn('Video service: ' + e.message));
        socket.on('close', () => { this.socket = null; this.status = 'offline'; this.command = '0'; });
    }
}
module.exports = { Link };
