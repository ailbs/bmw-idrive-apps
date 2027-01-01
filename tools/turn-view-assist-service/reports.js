'use strict';
const net = require('net');
const { MAX_ID } = require('./frames');

// The control lease and SC05 carry only their original commands and replies.
// Diagnostics have no authority to select a view or extend a lease.
class Reports {
    constructor(route) {
        this.route = route;
        this.after = this.last = route.request;
    }
    subscribe(socket) {
        if (this.reader) return socket.destroy();
        this.reader = socket;
        let hello = '';
        socket.once('timeout', () => socket.destroy());
        socket.setTimeout(1000);
        socket.on('error', err => console.warn('Fusion reader', err.message));
        socket.on('data', data => {
            if (this.reader !== socket) return;
            hello += data.toString('latin1');
            if (!'D\n'.startsWith(hello)) return socket.destroy();
            if (hello === 'D\n') {
                socket.setTimeout(0);
                this.active = true;
            }
        });
        socket.on('close', () => {
            if (this.reader === socket) this.close();
        });
    }
    // Withdrawal is immediate. Only an outstanding report may still arrive
    // for the old reader. A new controller cancels this short drain.
    release() {
        if (!this.active || this.last === this.route.request) return this.close();
        this.draining = true;
        this.reader.setTimeout(250);
    }
    close() {
        if (this.reader) this.reader.destroy();
        this.reader = null;
        this.active = false;
        this.draining = false;
        this.after = this.last = this.route.request;
    }
    // Only forward requests issued since the previous controller left.
    // A late decoder completion can arrive after a new owner connects.
    forward(reader, line) {
        if (!this.active || this.reader !== reader || reader.destroyed) return;
        const match = /^Fusion request=([1-9]\d{0,8}) side=[LR]( [a-zA-Z]+=-?\d{1,19})+\n$/.exec(line);
        if (!match || Number(match[1]) > MAX_ID) return;
        const id = Number(match[1]), current = this.route.request;
        if (current >= this.after ? (id <= this.after || id > current) : (id <= this.after && id > current)) return;
        this.last = id;
        if (this.draining && id === current) {
            this.active = false;
            reader.end(line);
        } else if (!reader.write(line)) this.close();
    }
    // The private socket accepts one bounded numeric report per capture.
    listen(path) {
        const server = net.createServer(socket => {
            let line = '';
            const reader = this.reader;
            socket.setTimeout(1000, () => socket.destroy());
            socket.on('error', e => console.warn('Fusion report', e.message));
            socket.on('data', chunk => {
                line += chunk.toString('latin1');
                if (line.length > 768) socket.destroy();
            });
            socket.on('end', () => this.forward(reader, line));
        });
        server.on('error', e => console.warn('Fusion log socket', e.message));
        return server.listen(path + '.log');
    }
}

module.exports = { Reports };
