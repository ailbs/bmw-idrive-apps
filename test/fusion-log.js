'use strict';
const assert = require('assert');
const EventEmitter = require('events');
const net = require('net');
const path = require('path');
const { Reports } = require('../tools/turn-view-assist-service/reports');
const { MAX_ID } = require('../tools/turn-view-assist-service/frames');

function socket() {
    const peer = new EventEmitter();
    peer.setTimeout = ms => { peer.timeout = ms; };
    peer.destroy = () => { peer.destroyed = true; };
    peer.write = line => { peer.data += line; return true; };
    peer.end = line => { peer.write(line); peer.ended = true; };
    peer.data = '';
    return peer;
}

module.exports = function fusionLog(appRoot) {
    const { Link } = require(path.join(appRoot, 'link'));
    const logged = [], control = socket(), observer = socket();
    const link = new Link({ info: line => logged.push(line), warn: assert.fail }, assert.fail);
    const original = net.createConnection;
    let connect;
    net.createConnection = (name, callback) => {
        if (!callback) return control;
        assert(!connect);
        connect = callback;
        return observer;
    };
    const prefix = 'Fusion request=1 side=L';
    const fields = ' rear=1800 sides=1800 unknown=12 unmatched=13 layout=245 pairs=0 guard=1 stale=420 expired=300 maxAgeUs=141000' +
        ' source=123 replay=40 tag=13 same=322 seq=140 rtp=457 gap=44 auth=1 packetMs=14 sps=1' +
        ' decodedMs=341 decoded=3599 maxHeld=3 corrupt=152 queueLate=72 overflow=551 loss=32' +
        ' damaged=44 decoderError=1';
    const last = 'Fusion request=2 side=R pairs=1';
    try {
        link.tick(true, 0);
        control.emit('connect');
        assert(!connect);
        control.emit('data', Buffer.from('R'));
        link.prepare('left');
        control.emit('data', Buffer.from('P'));
        assert(link.prepare('left')); // Preparation never waits for the log connection.
        connect();
        assert.strictEqual(observer.data, 'D\n');
        assert.strictEqual(control.data, '0\nPLF\n');
        observer.emit('data', Buffer.from(prefix + fields.slice(0, 11)));
        assert.strictEqual(logged.length, 0);
        observer.emit('data', Buffer.from(fields.slice(11) + '\n' + last + '\n'));
        assert.strictEqual(logged.pop(), last);
        assert(logged.length > 1 && logged.every(line => line.startsWith(prefix) && line.length <= 300));
        assert.strictEqual(logged.map(line => line.slice(prefix.length)).join(''), fields);
        assert(link.prepare('left'));
        observer.unref = () => { observer.detached = true; };
        link.tick(false, 1);
        assert(control.destroyed && observer.detached && observer.timeout > 0);
        assert.strictEqual(link.status, 'offline');
    } finally {
        net.createConnection = original;
    }

    const route = { request: MAX_ID - 1 }, reports = new Reports(route);
    const first = socket(), next = socket();
    reports.subscribe(first);
    first.emit('data', 'D');
    assert(!reports.active);
    first.emit('data', '\n');
    route.request = 1; // Request numbers wrap at MAX_ID.
    for (const id of [0, MAX_ID - 1, MAX_ID + 1, 2]) {
        reports.forward(first, 'Fusion request=' + id + ' side=L pairs=0\n');
    }
    reports.forward(first, prefix + ' pairs=text\n');
    assert.strictEqual(first.data, '');
    const prior = 'Fusion request=' + MAX_ID + ' side=R pairs=1\n';
    reports.forward(first, prior);
    reports.release();
    assert(first.timeout > 0 && !first.destroyed);
    reports.forward(first, prefix + fields + '\n');
    reports.forward(first, prior);
    assert(first.ended && first.data === prior + prefix + fields + '\n');
    reports.close();
    reports.subscribe(next);
    next.emit('data', 'D\n');
    route.request = 2;
    reports.forward(next, prefix + fields + '\n');
    reports.forward(first, last + '\n');
    assert.strictEqual(next.data, '');
    reports.release();
    next.emit('timeout');
    assert(next.destroyed);
};
