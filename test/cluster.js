'use strict';
const assert = require('assert');
const EventEmitter = require('events');
const { Route } = require('../tools/turn-view-assist-service/bridge');
const { open } = require('../tools/turn-view-assist-service/screens');
const { receive, MAX_ID } = require('../tools/turn-view-assist-service/frames');

// Wire tests for the private decoder channel. The real cr::Client and the
// renderer protocol are exercised together in native/test/cluster_output.cpp.
module.exports = function clusterTest() {
    const writes = [];
    let now = 0;
    const route = new Route(open, () => now);
    function connect() {
        const socket = new EventEmitter();
        socket.write = b => writes.push(b);
        socket.destroy = () => { socket.destroyed = true; };
        receive(socket, route);
        socket.emit('data', Buffer.from('SC04'));
        return socket;
    }
    let socket = connect();
    const word = n => {
        const b = Buffer.alloc(4);
        b.writeInt32LE(n, 0);
        return b;
    };
    const send = n => socket.emit('data', word(n));
    const V = 0x10000000, B = 0x20000000, E = 0x30000000, event = 0x08000000;
    route.request = MAX_ID;
    assert.strictEqual(route.select('CL', 'L2'), 'R');
    const first = writes.pop();
    assert.strictEqual(first.readInt32LE(0), 1);
    assert.strictEqual(first.readUInt32LE(4), 0);
    assert.strictEqual(first.toString('ascii', 8, 10), 'L2');
    now = 150;
    const combined = Buffer.concat([word(1), word(V + 1), word(B + 1)]);
    socket.emit('data', combined.subarray(0, 3));
    assert(!route.screen);
    socket.emit('data', combined.subarray(3));
    assert.strictEqual(route.select('CL', 'L3'), 'B');
    const renewal = writes.pop();
    assert.strictEqual(renewal.readInt32LE(0), 1);
    assert.strictEqual(renewal.readUInt16LE(10), 150);
    now = 399;
    assert.strictEqual(route.select('CL', 'L3'), 'B');
    assert.strictEqual(writes.pop().readUInt16LE(10), 399);
    now++;
    assert.strictEqual(route.select('CL', 'L3'), 'B');
    assert.strictEqual(writes.pop().readUInt16LE(10), 0);
    send(V + 1);
    assert.strictEqual(route.select('CL'), 'V');
    assert(writes.pop().subarray(8).equals(Buffer.alloc(4)));
    now += 300;
    send(event + 1);
    assert.strictEqual(route.select('CL'), 'R');
    now += 51;
    route.expire();
    assert.strictEqual(route.screen, null, 'renderer events must not refresh the video timeout');
    now += 150;
    send(event + V + 1);
    assert(!route.screen, 'visibility alone cannot reopen a stalled view');
    send(1);
    send(event + V + 1);
    assert.strictEqual(route.select('CL'), 'V');

    route.select('CR');
    now += 150;
    send(E + 1);
    assert.strictEqual(route.select('CR'), 'R');
    send(2);
    send(event + E + 2);
    now += 360;
    route.expire();
    const before = writes.length;
    assert.strictEqual(route.select('CR'), 'E');
    socket.emit('close');
    socket = connect();
    send(V + 2);
    assert.strictEqual(route.select('CR'), 'E');
    assert.strictEqual(writes.length, before, 'terminal failure survived decoder restart');
    now += 701;
    route.expire();
    assert.strictEqual(route.command, '0');
    assert.strictEqual(writes.pop().readInt32LE(0), 0);
    route.select('CL');
    now += 150;
    send(B + 3);
    assert.strictEqual(route.select('CL'), 'B');
    route.select('0');
    now += 6000;
    send(V + 3);
    assert(!route.screen);
    for (const invalid of [0, V, E, 0x40000000, 0x48000001, 0x50000001, -0x08000000]) {
        socket = connect();
        send(invalid);
        assert(socket.destroyed);
        socket.emit('close');
    }
};
