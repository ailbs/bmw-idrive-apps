'use strict';
const assert = require('assert');
const net = require('net');
const { spawn } = require('child_process');
const { Route } = require('../../tools/turn-view-assist-service/bridge');
const { receive, SIZE } = require('../../tools/turn-view-assist-service/frames');

const socket = '../dist/native/bridge-' + process.pid + '.sock';
let count = 0;
const server = net.createServer((feed) => {
    const route = new Route((command) => ({
        close() {},
        frame(atlas) {
            assert.strictEqual(atlas.length, SIZE);
            assert.strictEqual(atlas[0], 71);
            assert.strictEqual(command, count === 0 ? 'CL' : 'HR');
            count++;
        },
    }), Date.now);
    receive(feed, route);
    let next = 'CL';
    feed.on('data', () => {
        if (count === 2) {
            route.select('0');
            feed.end();
            return;
        }
        if (count === 1) next = 'HR';
        route.select(next);
    });
});
server.listen(socket, () => {
    const child = spawn('../dist/native/host-decoder', ['media_transport.avb_streaming.1', '/dev/null', socket],
        { stdio: 'inherit' });
    const timeout = setTimeout(() => child.kill(), 5000);
    child.on('exit', (code) => {
        clearTimeout(timeout);
        server.close();
        assert.strictEqual(code, 0);
        assert.strictEqual(count, 2);
        console.log('OK: synthetic AVB to native decoder to Node bridge, cluster and centre');
    });
});
