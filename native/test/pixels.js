// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
// Exercise the production pixel routines on deterministic decoded frames.
// pixels.json pins the approved output without shipping a second compositor.
const assert = require('assert');
const { spawnSync } = require('child_process');
const { createHash } = require('crypto');
const { SIZE } = require('../../tools/turn-view-assist-service/frames');
const expected = require('./pixels.json');

function digest(bytes) {
    return createHash('sha256').update(bytes).digest('hex');
}

function sourceFrame() {
    const buf = Buffer.allocUnsafe(SIZE);
    for (let i = 0; i < SIZE; i++) buf[i] = (i * 197) ^ (i >>> 7);
    return buf;
}

function render(display, source, cases, checkPulse) {
    const cluster = display === 'cluster';
    const inputs = cases.map(({ side, sx, brightness }) => {
        const cmd = Buffer.alloc(cluster ? 17 : 9);
        cmd.write(side, 0);
        if (cluster) cmd.writeDoubleLE(sx, 1);
        cmd.writeDoubleLE(brightness, cmd.length - 8);
        return cmd;
    });
    const offset = cluster ? 0 : 800 * 8;
    const length = offset + cases.length * SIZE;
    const result = spawnSync('../dist/native/' + display + '_pixels_test', [], {
        input: Buffer.concat([source, ...inputs]), maxBuffer: length + 1024,
    });
    if (result.error) throw result.error;
    assert.strictEqual(result.status, 0, result.stderr.toString());
    assert.strictEqual(result.stdout.length, length);
    if (checkPulse) for (let ms = 0; ms < 800; ++ms)
        assert.strictEqual(result.stdout.readDoubleLE(ms * 8), checkPulse(ms));
    return cases.map((_, i) => result.stdout.subarray(offset + i * SIZE, offset + (i + 1) * SIZE));
}

const clusterFrames = (source, cases) => render('cluster', source, cases);
const centreFrames = (source, cases, pulse) => render('centre', source, cases, pulse);
module.exports = { clusterFrames, centreFrames, digest, expected, sourceFrame };
