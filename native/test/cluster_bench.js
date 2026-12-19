// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
// Count native sender and Node status handling CPU. The renderer runs separately.
const assert = require('assert');
const { spawn } = require('child_process');
const { once } = require('events');
const { clusterFrames, sourceFrame, digest, expected } = require('./pixels');
const { H, SIZE } = require('../../tools/turn-view-assist-service/frames');
const bin = '../dist/native/cluster_bench', frames = 90;

async function result(child) {
    let text = '';
    child.stdout.on('data', b => { text += b; });
    const [code] = await once(child, 'close');
    assert.strictEqual(code, 0);
    assert(Number(text) > 0);
    return Number(text);
}

const source = sourceFrame();
const [warning] = clusterFrames(source, [{ side: 'L', sx: 480 / H, brightness: 1 }]);
assert.strictEqual(digest(warning), expected.benchmark);

async function measure(shared, lit) {
    const path = '../dist/native/cluster-bench-' + process.pid + '.sock';
    const args = [+shared, +lit, frames, path];
    const renderer = spawn(bin, ['render', ...args], { stdio: ['pipe', 'pipe', 'inherit'] });
    renderer.stdin.end(lit ? warning : source);
    const [ready] = await once(renderer.stdout, 'data');
    assert.strictEqual(ready.toString(), 'ready\n');
    const sender = spawn(bin, ['send', ...args], { stdio: ['ignore', 'pipe', 'inherit', 'pipe'] });
    const finished = Promise.all([result(sender), result(renderer)]);
    const notices = Buffer.alloc(frames * 4);
    let start, offset = 0;
    for await (const chunk of sender.stdio[3]) {
        if (!start) start = process.cpuUsage();
        offset += chunk.copy(notices, offset);
    }
    const [cpp, wire] = await finished;
    assert.strictEqual(sender.stdio[3].bytesRead, notices.length);
    for (let i = 0; i < notices.length; i += 4) assert.strictEqual(notices.readUInt32LE(i), 0x10000001);
    const node = process.cpuUsage(start);
    assert.strictEqual(wire, frames * (shared ? 13 : SIZE + 19));
    return { cpu: cpp + (node.user + node.system) / frames, bytes: (wire + notices.length) / frames };
}

async function bench() {
    console.log('Cluster, 30 FPS, ' + frames + ' frames/run. Sender + Node CPU and socket bytes per frame');
    for (const lit of [false, true]) {
        const times = [[], []];
        for (let i = 0; i < 3; i++) {
            const pair = [await measure(i === 1, lit), await measure(i !== 1, lit)];
            if (i === 1) pair.reverse();
            pair.forEach((r, j) => times[j].push(r.cpu));
            console.log(lit ? 'lit' : 'off', i + 1, 'socket -> shared',
                pair.map(r => r.cpu.toFixed(1) + ' us/' + r.bytes + ' B').join(' -> '));
        }
        console.log('median us/frame', times.map(t => t.sort((a, b) => a - b)[1].toFixed(1)).join(' -> '));
    }
}
bench().catch(err => { console.error(err); process.exit(1); });
