'use strict';
const assert = require('assert');
const net = require('net');
const fs = require('fs');
const { spawn } = require('child_process');
const { Route } = require('../../tools/turn-view-assist-service/bridge');
const { receive, CentreFile, SIZE, W, H } = require('../../tools/turn-view-assist-service/frames');
const readCluster = require('./renderer');
const { digest, expected } = require('./pixels');

const socket = '../dist/native/bridge-' + process.pid + '.sock';
const delayed = !!process.env.TEST_DELAYED;
const missing = !!process.env.TEST_NO_TIMESTAMP;
let count = 0, child, journal = '';
let clusterFrames = 0, clusterClosed = false;
const renderer = net.createServer(peer => {
    assert.strictEqual(count, 0, 'cluster reopened during centre turn');
    readCluster(peer, pixels => {
        assert.strictEqual(digest(pixels), expected.bridge, 'unauthorized frame or incorrect left warning');
        ++clusterFrames;
    });
    peer.on('end', () => {
        // A switch may close a nonblocking socket partway through the next F.
        // The dedicated output test checks the drop message on a drained socket.
        assert.strictEqual(count, 1, 'cluster must disconnect during the switch');
        clusterClosed = true;
    });
});
const server = net.createServer((feed) => {
    const centre = new CentreFile('../dist/native');
    let visible = false;
    const route = new Route((command, file) => ({
        close() {},
        frame(atlas) {
            assert.strictEqual(command, count === 0 ? 'CL' : 'HR');
            if (command === 'CL') {
                if (atlas === 'R') return;
                assert.strictEqual(atlas, 'V');
                assert(clusterFrames > 0, 'visible before first cluster frame');
            } else {
                assert.strictEqual(atlas, null);
                const ring = fs.readFileSync(file);
                const seq = ring.readUInt32LE(16), slot = ring.readUInt32LE(20);
                assert(seq > 0);
                assert.strictEqual(slot, seq % 3);
                const base = 64 + slot * SIZE;
                assert.strictEqual(ring[base + W / 2], 72, 'pre-authorization frame escaped');
                assert.strictEqual(ring[base + W * H / 2 + W - 1], 72);
                assert(ring[base + W * H / 2] > 180, 'left warning in right corner');
            }
            if (missing) assert(freshSequence, 'unverified frame before decoder reset');
            visible = true;
        },
    }), Date.now);
    receive(feed, route, centre);
    const prepare = ['PL', 'PR'], display = ['CL', 'HR'];
    let freshSequence = false, promotedAt = null, armedAt = null, command = prepare[0];
    const renew = setInterval(() => {
        // PR acknowledgement and renderer EOF travel over independent sockets.
        if (count === 1 && !clusterClosed) return;
        if (route.armed && armedAt === null) {
            armedAt = Date.now();
            // On the second no-timestamp turn only trailing dependent
            // packets arrive before authorization. The first SPS arrives later.
            if (!missing || !count) child.stdin.write(Buffer.from([41 + count]));
        }
        if (route.armed && Date.now() - armedAt >= (delayed ? 500 : 250)) {
            assert.strictEqual(journal.includes('First decoded frame request=' + (count + 1)), !missing || !count);
            promotedAt = Date.now();
            command = display[count];
            child.stdin.write(Buffer.from([0x80 | (71 + count)]));
        }
        if (missing && promotedAt && !freshSequence && Date.now() - promotedAt >= 550) {
            freshSequence = true;
            child.stdin.write(Buffer.from([71 + count]));
        }
        route.select(command, command === display[count] ? 'L1' : '');
    }, 25);
    feed.on('close', () => clearInterval(renew));
    feed.on('data', () => {
        if (!visible) return;
        visible = false;
        count++;
        assert.strictEqual(route.request, count);
        assert(Date.now() - armedAt >= 370);
        if (count === 2) {
            clearInterval(renew);
            const file = centre.file;
            route.select('0');
            assert(!fs.existsSync(file));
            feed.end();
        } else {
            armedAt = promotedAt = null;
            freshSequence = false;
            command = prepare[count];
            route.select(command);
        }
    });
});
renderer.listen(socket + '.cluster', () => server.listen(socket, () => {
    child = spawn('../dist/native/host-decoder', ['media_transport.avb_streaming.1', '/dev/null', socket],
        { stdio: ['pipe', 'inherit', 'pipe'] });
    child.stderr.on('data', bytes => { journal += bytes; });
    const timeout = setTimeout(() => child.kill(), 8000);
    child.on('exit', (code) => {
        clearTimeout(timeout);
        server.close();
        assert.strictEqual(code, 0, journal);
        for (const entry of ['First video packet', 'First decoded frame']) {
            const hits = journal.split('\n').filter(line => line.startsWith(entry));
            assert.strictEqual(hits.length, 2, journal);
            hits.forEach((line, i) => assert(line.includes('request=' + (i + 1) + ' elapsed_ms=')));
        }
        assert.strictEqual(count, 2);
        assert.strictEqual((journal.match(/Waiting for fresh sequence/g) || []).length, missing ? 1 : 0);
        renderer.close(() => {
            assert(clusterClosed, 'cluster socket was not closed');
            console.log('OK: synthetic AVB to native decoder, cluster renderer and centre ring', { delayed, missing });
        });
    });
}));
