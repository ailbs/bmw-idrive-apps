// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
const assert = require('assert');
const { spawn } = require('child_process');
const { once } = require('events');
const fs = require('fs');
const net = require('net');
const readCluster = require('./renderer');
const { Reports } = require('../../tools/turn-view-assist-service/reports');
const { observe } = require('../../apps/turn_view_assist/fusion-log');
const { Route } = require('../../tools/turn-view-assist-service/bridge');
const { receive, CentreFile, W, H, SIZE } = require('../../tools/turn-view-assist-service/frames');

const path = '../dist/native/fusion-' + process.pid + '.sock';
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

async function exercise(input, timestamps = true) {
    const valid = input === 'pair' && timestamps;
    const centre = new CentreFile('../dist/native');
    const frames = [], cluster = [];
    const renderer = net.createServer(peer => readCluster(peer, pixels => {
        const row = W * H / 2;
        // The renderer advertises a 1088 x 480 map. Sample beyond
        // the cropped warning halo and check the visible rim separately.
        const crop = Math.floor((W - W * H / 480) / 2);
        cluster.push({ samples: [pixels[row + 240], pixels[row + W - 240]],
            left: pixels[row + crop], right: pixels[row + W - 1 - crop] });
    }));
    renderer.listen(path + '.cluster');
    await once(renderer, 'listening');
    const route = new Route((command, file) => ({
        close() {},
        frame(status) {
            if (command[0] === 'C') {
                this.visible = status === 'V';
                return;
            }
            const ring = fs.readFileSync(file);
            const row = 64 + ring.readUInt32LE(20) * SIZE + W * H / 2;
            frames.push({ command, samples: [ring[row + 120], ring[row + 960]],
                left: ring[row], right: ring[row + W - 1] });
        },
    }), Date.now);
    const summaries = [], reports = new Reports(route);
    const output = reports.listen(path);
    const subscribers = net.createServer(socket => reports.subscribe(socket));
    subscribers.listen(path + '.control');
    await Promise.all([once(output, 'listening'), once(subscribers, 'listening')]);
    const stopObserving = observe(path + '.control', { info: line => summaries.push(line), warn: assert.fail });
    let feed;
    const server = net.createServer(socket => {
        feed = socket;
        receive(socket, route, centre);
    });
    server.listen(path);
    await once(server, 'listening');
    const env = { ...process.env, TEST_FUSION: input };
    if (!timestamps) env.TEST_NO_TIMESTAMP = '1';
    else delete env.TEST_NO_TIMESTAMP;
    const child = spawn('../dist/native/host-decoder', ['media_transport.avb_streaming.1', '/dev/null', path], { env });
    let journal = '', heartbeat;
    child.stderr.on('data', chunk => { journal += chunk; });
    const exit = once(child, 'exit');
    const timeout = setTimeout(() => child.kill(), 8000);
    async function until(done) {
        const deadline = Date.now() + 3000;
        while (!done()) {
            assert(child.exitCode === null && Date.now() < deadline, input + ' timestamps=' + timestamps + '\n' + journal);
            await wait(10);
        }
    }
    try {
        await until(() => route.ready && reports.active);
        for (const side of valid ? ['L', 'R'] : ['L']) {
            frames.length = 0;
            route.select('P' + side + 'F');
            await until(() => route.armed);
            // Deliberately put the window opposite the requested camera.
            const corner = side === 'L' ? 'HR2' : 'HL2';
            const display = () => route.select(corner + 'F' + side, side + '1');
            display();
            heartbeat = setInterval(display, 150);
            if (valid) {
                await until(() => frames.length >= 3);
                for (const frame of frames) {
                    assert.strictEqual(frame.command, corner);
                    assert.deepStrictEqual(frame.samples, side === 'L' ? [110, 60] : [60, 110]);
                    assert((side === 'L' ? frame.left : frame.right) > 180, 'wrong warning edge');
                }
                // Change the display, keeping the same source and authorization.
                clearInterval(heartbeat);
                cluster.length = 0;
                const showCluster = () => route.select('C' + side + 'F' + side, side + '1');
                showCluster();
                heartbeat = setInterval(showCluster, 150);
                await until(() => cluster.length >= 3 && route.screen && route.screen.visible);
                for (const frame of cluster) {
                    assert((side === 'L' ? frame.left : frame.right) > 180, 'wrong cluster warning edge');
                    assert.deepStrictEqual(frame.samples, side === 'L' ? [110, 60] : [60, 110]);
                }
                assert(!centre.file);
            } else {
                // Ensure the synthetic camera and decoder actually ran. The
                // ring must stay empty through at least two more IDRs.
                await until(() => journal.includes('First decoded frame'));
                await wait(550);
                assert.strictEqual(fs.readFileSync(centre.file).readUInt32LE(16), 0);
                assert.strictEqual(frames.length, 0);
                assert.strictEqual(cluster.length, 0);
            }
            clearInterval(heartbeat);
        }
        route.select('0');
        assert(!centre.file);
        // A change of display starts a new request. A preparation promoted
        // to display must produce exactly one summary, including on failure.
        await until(() => summaries.length >= route.request && summaries.every(line => journal.includes(line)));
        assert.strictEqual(summaries.length, route.request);
        summaries.forEach((line, i) => {
            const side = i < 2 ? 'L' : 'R';
            assert(line.startsWith('Fusion request=' + (i + 1) + ' side=' + side + ' '), line);
            assert(line.length <= 300, line);
            assert.match(line, / auth=1 packetMs=\d+ sps=1 decodedMs=\d+ decoded=[1-9]/);
            if (valid) {
                assert.match(line, / pairs=[1-9]\d* firstMs=\d+ gapUs=\d+ /);
                assert.match(line, / maxHeld=1 postedMs=\d+/);
            } else {
                assert.match(line, / pairs=0 /);
                assert(!line.includes('postedMs='));
            }
            if (!timestamps) assert.match(line, / unmatched=[1-9]/);
            if (input === 'untagged') assert.match(line, / rear=0 sides=0 unknown=[1-9]/);
            if (input === 'unpaired') assert.match(line, / rear=[1-9]\d* sides=0 /);
            if (input === 'delayed') {
                assert.match(line, / (expired|stale)=[1-9]/);
                assert.match(line, / maxHeld=3/);
            }
        });
        feed.end();
        const [code] = await exit;
        assert.strictEqual(code, 0, journal);
    } finally {
        clearTimeout(timeout);
        clearInterval(heartbeat);
        if (child.exitCode === null) child.kill();
        stopObserving();
        reports.close();
        await Promise.all([subscribers, output].map(s => new Promise(resolve => s.close(resolve))));
        centre.close();
        await new Promise(resolve => server.close(resolve));
        await new Promise(resolve => renderer.close(resolve));
    }
}

(async () => {
    await exercise('pair');
    await exercise('untagged');
    await exercise('unpaired');
    await exercise('pair', false);
    await exercise('delayed');
    console.log('OK: delayed tagged AVB to both fused views on centre and cluster, no output without both identified images');
})();
