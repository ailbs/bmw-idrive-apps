// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
const assert = require('assert');
const { spawn } = require('child_process');
const { once } = require('events');
const fs = require('fs');
const net = require('net');
const { Route } = require('../../tools/turn-view-assist-service/bridge');
const { receive, CentreFile, W, H, SIZE } = require('../../tools/turn-view-assist-service/frames');
const readCluster = require('./renderer');

const path = '../dist/native/withdraw-' + process.pid + '.sock';

async function exercise(display, action) {
    const bridge = net.createServer();
    const centre = new CentreFile('../dist/native');
    const route = new Route(() => ({
        frame(status) { this.visible = status === null || status === 'V'; },
        close() {},
    }), Date.now);
    let peer, cluster, fd, heartbeat;
    const pictures = [];
    const renderer = net.createServer(socket => {
        assert.strictEqual(display, 'CL');
        assert(!peer, 'cluster reopened after cancellation');
        peer = socket;
        cluster = readCluster(peer, pixels => pictures.push(pixels[W / 2]));
    });
    bridge.listen(path);
    renderer.listen(path + '.cluster');
    await Promise.all([once(bridge, 'listening'), once(renderer, 'listening')]);
    const connected = once(bridge, 'connection');
    const child = spawn('../dist/native/host-decoder', ['media_transport.avb_streaming.1', '/dev/null', path], {
        stdio: ['pipe', 'inherit', 'inherit', 'pipe'], env: { ...process.env, TEST_PAUSE: '1' },
    });
    const exit = once(child, 'exit');
    const timeout = setTimeout(() => { throw new Error(display + ' ' + action + ' timed out'); }, 5000);
    try {
        const [feed] = await connected;
        receive(feed, route, centre);
        async function until(condition) {
            while (!condition()) await once(feed, 'data');
        }
        await until(() => route.ready);
        route.select('PL');
        await until(() => route.armed);
        route.select(display, 'L1');
        child.stdin.write(Buffer.from([72]));
        await until(() => route.screen && route.screen.visible);

        if (action === 'partial') {
            // Stop the reader until the socket is full. Only then queue a
            // distinct picture so bytes already in the kernel don't count.
            peer.pause();
            route.select(display, 'L1');
            for (let i = 0; i < 4; ++i) await once(feed, 'data');
            child.stdin.write(Buffer.from([73]));
            for (let i = 0; i < 2; ++i) await once(feed, 'data');
            feed.write(Buffer.alloc(1)); // First byte of a 12-byte stop.
        }

        // The next valid frame cannot finish decoding until we reply on fd 3.
        const gate = child.stdio[3];
        gate.write('P');
        const [paused] = await once(gate, 'data');
        assert.strictEqual(paused.toString(), 'P');
        if (display === 'CL') {
            const count = cluster.frames;
            const closed = once(peer, 'end');
            if (action === 'partial') {
                // Draining the renderer must not restart queued writes.
                // The stall deadline still closes the layer on a split command.
                peer.resume();
                await closed;
                feed.write(Buffer.alloc(11));
            } else if (action === 'stall') {
                // With a live bridge but no pictures, the 350 ms guard still runs.
                heartbeat = setInterval(() => route.select('CL', 'L1'), 100);
                await closed;
                await until(() => !route.screen.visible);
                clearInterval(heartbeat);
                route.select('0');
            } else {
                if (action === 'disconnect') feed.end();
                else route.select('0');
                // Explicit withdrawal should not need the no-picture timeout.
                await Promise.race([closed, new Promise((_, reject) => {
                    setTimeout(() => reject(new Error('cluster waited for decode')), 250).unref();
                })]);
            }
            assert(pictures.every(value => value === 72), 'queued frame escaped during withdrawal');
            if (action !== 'partial') {
                if (action !== 'disconnect') assert(cluster.dropped, 'expected drop on a drained renderer');
                assert.strictEqual(cluster.frames, count);
            }
            gate.write('R');
        } else {
            // Keep a reader on the old inode. Unlink alone cannot revoke its writer.
            fd = fs.openSync(centre.file, 'r');
            function read(offset, size) {
                const bytes = Buffer.alloc(size);
                assert.strictEqual(fs.readSync(fd, bytes, 0, size, offset), size);
                return bytes;
            }
            const sequence = () => read(16, 4).readUInt32LE();
            const edge = n => read(64 + (n % 3) * SIZE + W * H / 2, 1)[0];
            const previous = sequence();
            assert(edge(previous) > 180, 'expected left warning before pause');
            if (action === 'stall') {
                // Hold past the publication deadline, then start a distinct sequence.
                route.select('HL');
                await new Promise(resolve => setTimeout(resolve, 400));
                gate.write('R');
                child.stdin.write(Buffer.from([73]));
                await until(() => sequence() > previous);
                assert.strictEqual(edge(previous + 1), 73, 'old picture appeared before the new sequence');
            } else if (action === 'lamp') {
                route.select('HL');
                gate.write('R');
                await until(() => sequence() > previous);
                assert.strictEqual(edge(previous + 1), 72, 'stale warning in the first resumed frame');
            } else {
                if (action === 'stop') route.select('0');
                route.select('PR');
                gate.write('R');
                await until(() => route.armed);
                assert.strictEqual(sequence(), previous, 'published to withdrawn centre ring during ' + action);
            }
        }
        if (!feed.writableEnded) {
            route.select('0');
            feed.end();
        }
        const [code] = await exit;
        assert.strictEqual(code, 0);
    } finally {
        clearTimeout(timeout);
        clearInterval(heartbeat);
        if (child.exitCode === null) child.kill('SIGKILL');
        if (fd !== undefined) fs.closeSync(fd);
        centre.close();
        renderer.close();
        bridge.close();
    }
}

(async () => {
    for (const action of ['stop', 'disconnect', 'stall', 'partial']) await exercise('CL', action);
    for (const action of ['stop', 'switch', 'lamp', 'stall']) await exercise('HL', action);
    console.log('OK: withdrawal, split stop under load, disconnect, side change, warning clear and stale frames during decode');
})();
