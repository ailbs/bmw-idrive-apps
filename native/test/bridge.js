'use strict';
const assert = require('assert');
const net = require('net');
const { spawn } = require('child_process');
const { Route } = require('../../tools/turn-view-assist-service/bridge');
const { receive, SIZE } = require('../../tools/turn-view-assist-service/frames');

const socket = '../dist/native/bridge-' + process.pid + '.sock';
const delayed = !!process.env.TEST_DELAYED;
const missing = !!process.env.TEST_NO_TIMESTAMP;
let count = 0, child, journal = '';
const server = net.createServer((feed) => {
    const route = new Route((command) => ({
        close() {},
        frame(atlas) {
            assert.strictEqual(atlas.length, SIZE);
            assert.strictEqual(atlas[0], 71 + count, 'pre-authorization frame escaped');
            if (missing) assert(freshSequence, 'unverified frame before decoder reset');
            assert.strictEqual(command, count === 0 ? 'CL' : 'HR');
            count++;
        },
    }), Date.now);
    receive(feed, route);
    const prepare = ['PL', 'PR'], display = ['CL', 'HR'];
    let freshSequence = false, promotedAt = null, armedAt = null, command = prepare[0];
    const renew = setInterval(() => {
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
        route.select(command);
    }, 25);
    feed.on('close', () => clearInterval(renew));
    feed.on('data', () => {
        if (!count || command !== display[count - 1]) return;
        assert.strictEqual(route.request, count);
        assert(Date.now() - armedAt >= 370);
        if (count === 2) {
            clearInterval(renew);
            route.select('0');
            feed.end();
        } else {
            armedAt = promotedAt = null;
            freshSequence = false;
            command = prepare[count];
            route.select(command);
        }
    });
});
server.listen(socket, () => {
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
        console.log('OK: synthetic AVB to native decoder to Node bridge, cluster and centre', { delayed, missing });
    });
});
