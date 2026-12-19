// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
// Host CPU for native centre publication and the bridge's status notifications.
const assert = require('assert');
const fs = require('fs');
const { spawn } = require('child_process');
const { once } = require('events');
const { receive, CentreFile, W, SIZE } = require('../../tools/turn-view-assist-service/frames');
const frames = 90;

async function measure(lit) {
    const centre = new CentreFile('../dist/native');
    centre.select(1);
    const fd = fs.openSync(centre.file, 'r');
    try {
        const child = spawn('../dist/native/bench', [+lit, frames, centre.file], {
            stdio: ['ignore', 'pipe', 'inherit', 'pipe'],
        });
        const socket = child.stdio[3];
        let start, cpu, count = 0, cpp = '';
        child.stdout.on('data', b => { cpp += b; });
        receive(socket, {
            connect() { start = process.cpuUsage(); },
            frame(request, status) {
                assert.strictEqual(request, 1);
                assert.strictEqual(status, null);
                if (++count === frames) cpu = process.cpuUsage(start);
            },
            disconnect() {},
        }, centre);
        const [code] = await once(child, 'close');
        assert.strictEqual(code, 0);
        assert.strictEqual(count, frames);
        assert.strictEqual(socket.bytesRead, 4 + 4 * frames);
        const ring = fs.readFileSync(fd);
        assert.strictEqual(ring.readUInt32LE(16), frames);
        assert.strictEqual(ring.readUInt32LE(20), frames % 3);
        for (let i = frames - 2; i <= frames; ++i)
            assert.strictEqual(ring[64 + i % 3 * SIZE + W / 2], i);
        return Number(cpp) + (cpu.user + cpu.system) / count;
    } finally {
        fs.closeSync(fd);
        centre.close();
    }
}

(async () => {
    console.log('Centre, 30 FPS, 90 frames/run, native + bridge CPU, 4 B/frame');
    for (const lit of [false, true]) {
        const times = [];
        for (let i = 0; i < 3; i++) times.push(await measure(lit));
        console.log(lit ? 'lit' : 'off', 'median us/frame', times.sort((a, b) => a - b)[1].toFixed(1));
    }
})().catch(e => { console.error(e); process.exitCode = 1; });
