'use strict';

// Host-only comparison of the control-link path. It does not include BMW SOME/IP,
// AVB, MSDK decode or renderer work, so the numbers are useful for relative
// lifecycle overhead only.
const assert = require('assert');
const { EventEmitter } = require('events');
const { performance } = require('perf_hooks');
const net = require('net');
const { Link } = require('../apps/turn_view_assist/link');

function socketFactory(counter) {
    const socket = new EventEmitter();
    socket.write = () => {};
    socket.destroy = () => {
        counter.closed++;
        socket.emit('close');
    };
    return socket;
}

function percentile(values, p) {
    const sorted = values.slice().sort((a, b) => a - b);
    return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))];
}

function runCold(iterations) {
    const original = net.createConnection, counter = { opened: 0, closed: 0 }, samples = [];
    net.createConnection = () => {
        counter.opened++;
        const socket = socketFactory(counter);
        socket.setTimeout = () => {};
        setImmediate(() => {
            socket.emit('connect');
            socket.emit('data', Buffer.from('R'));
        });
        return socket;
    };
    try {
        for (let i = 0; i < iterations; i++) {
            const link = new Link({ warn() {} }, () => {});
            const start = performance.now();
            link.tick(true, 0);
            // The mock emits synchronously through the next turn below. This
            // loop measures the control call and socket setup, not I/O latency.
            link.socket.emit('connect');
            link.socket.emit('data', Buffer.from('R'));
            link.tick(false, 1);
            samples.push(performance.now() - start);
        }
    } finally { net.createConnection = original; }
    assert.strictEqual(counter.opened, 2 * iterations); // control + observer
    assert.strictEqual(counter.closed, counter.opened);
    return { median_ms: percentile(samples, 0.5), p95_ms: percentile(samples, 0.95), sockets: counter.opened };
}

function runWarm(iterations) {
    const original = net.createConnection, counter = { opened: 0, closed: 0 }, samples = [];
    net.createConnection = () => {
        counter.opened++;
        const socket = socketFactory(counter);
        socket.setTimeout = () => {};
        return socket;
    };
    try {
        const link = new Link({ warn() {} }, () => {});
        link.tick(true, 0);
        link.socket.emit('connect');
        link.socket.emit('data', Buffer.from('R'));
        for (let i = 0; i < iterations; i++) {
            const start = performance.now();
            link.tick(true, i + 1);
            samples.push(performance.now() - start);
        }
        link.tick(false, iterations + 1);
    } finally { net.createConnection = original; }
    assert.strictEqual(counter.opened, 2); // no new connection per heartbeat
    assert.strictEqual(counter.closed, counter.opened);
    return { median_ms: percentile(samples, 0.5), p95_ms: percentile(samples, 0.95), sockets: counter.opened };
}

const iterations = Number(process.argv[2] || 1000);
assert(Number.isInteger(iterations) && iterations > 10);
console.log(JSON.stringify({
    iterations,
    note: 'host control-link lifecycle only, not vehicle latency',
    cold: runCold(iterations),
    warm: runWarm(iterations),
}, null, 2));
