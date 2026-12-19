// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
const assert = require('assert');
const { pulse } = require('../../tools/turn-view-assist-service/warning');
const { W, H, SIZE } = require('../../tools/turn-view-assist-service/frames');
const { centreFrames, digest, expected, sourceFrame } = require('./pixels');

const source = sourceFrame();
const levels = [1, pulse(101), pulse(137), 0.5, pulse(178), 0, pulse(301), pulse(372)];
const cases = [{ side: '', brightness: 1 }];
for (const side of ['L', 'R']) for (const brightness of levels) cases.push({ side, brightness });
const frames = centreFrames(source, cases, pulse).map(frame => {
    // Convert I420 into the original side-by-side chroma layout for comparison.
    const out = Buffer.allocUnsafe(SIZE), y = W * H;
    frame.copy(out, 0, 0, y);
    for (let row = 0; row < H / 2; ++row) {
        const u = y + row * W / 2, v = u + y / 4;
        frame.copy(out, y + row * W, u, u + W / 2);
        frame.copy(out, y + row * W + W / 2, v, v + W / 2);
    }
    return out;
});
assert(frames[0].equals(source));
for (let i = 1; i < cases.length; i += levels.length) {
    const batch = frames.slice(i, i + levels.length);
    assert(batch[5].equals(source));
    assert.strictEqual(digest(Buffer.concat(batch)), expected.centre[cases[i].side]);
}
console.log('OK: centre I420 matches the approved images for both edges, idle and flashing');
