// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
const assert = require('assert');
const { clusterFrames, centreFrames } = require('./pixels');
const { W, H, SIZE } = require('../../tools/turn-view-assist-service/frames');
const { centreLayout } = require('../../tools/turn-view-assist-service/screens');

// Both native formats start with the same Y plane. A uniform source also
// lets us check that the dark phase leaves all three planes unchanged.
const atlas = Buffer.alloc(SIZE, 100);
const cases = ['L', 'R'].flatMap(side => [1, 0.5, 0].map(brightness => ({ side, brightness })));
function checkEdges([left, dimLeft, darkLeft, right, dimRight, darkRight]) {
    assert(darkLeft.equals(atlas) && darkRight.equals(atlas));
    for (const [a, b] of [[left, right], [dimLeft, dimRight]]) {
        for (let y = 0; y < H; y++) {
            for (let x = 0; x < W; x++) {
                assert.strictEqual(a[y * W + x], b[y * W + W - 1 - x]);
                assert.strictEqual(a[y * W + x], a[(H - 1 - y) * W + x]);
            }
        }
    }
}

for (const [sx, width] of [[1, 98], [480 / H, 120]]) {
    const frames = clusterFrames(atlas, cases.map(c => ({ ...c, sx })));
    checkEdges(frames);
    const crop = Math.floor((W - W / sx) / 2);
    for (const [out, half, sign] of [[frames[0], frames[1], 1], [frames[3], frames[4], -1]]) {
        const rim = sign === 1 ? crop : W - 1 - crop;
        const peak = out[H / 2 * W + rim];
        assert.strictEqual(peak, 188);
        assert.strictEqual(half[H / 2 * W + rim], 144);
        assert.strictEqual(out[rim], 100);
        assert.strictEqual(out[(H - 1) * W + rim], 100);
        assert(out[H / 4 * W + rim] < peak);
        assert(out[H / 4 * W + rim] > out[H / 8 * W + rim]);
        const u = W * H + H / 4 * W + Math.floor(rim / 2);
        assert.deepStrictEqual([out[u], out[u + W / 2]], [33, 165]);
        for (let y = 0; y < H; y++) {
            const pixel = d => out[y * W + rim + sign * d];
            if (y === H / 8) assert(pixel(0) > pixel(4));
            if (y === H / 2) {
                assert.strictEqual(pixel(4), peak);
                assert(pixel(4) - pixel(8) >= 20);
                assert(pixel(8) > pixel(width / 2));
                assert(pixel(width / 2) > 100);
            }
            assert.strictEqual(pixel(width), 100);
            assert.strictEqual(pixel(W - 2 * crop - 1), 100);
            if (crop) assert.strictEqual(pixel(-2), 100); // One chroma pair can straddle the crop.
        }
    }
}

const centre = centreFrames(atlas, cases);
checkEdges(centre);
const [lit, dim] = centre;
for (const width of [1092, 1790, 2182]) {
    const { w, h, radius } = centreLayout({ x: 0, y: 0, w: width, h: 700 }, true);
    const sample = (x, y) => lit[Math.floor(y * H / h) * W + Math.floor(x * W / w)];
    assert.strictEqual(radius, h / 12);
    // Sample just inside the 45-degree bend, then on the horizontal tangent.
    assert(sample(radius * 0.35, radius * 0.35) > 175);
    assert(sample(radius, 1) < 115);
    assert(sample(1, radius) > 185);
    assert(sample(1, h / 2) > 185);
}
const mid = H / 2 * W, u = W * H + H / 4 * W / 2;
assert.deepStrictEqual([lit[u], lit[u + W * H / 4]], [32, 156]);
assert.strictEqual(dim[mid], Math.round((100 + lit[mid]) / 2));
assert.strictEqual(lit[mid + 102], 100);
assert(atlas.every(v => v === 100));
console.log('OK: native warning brightness, colour, symmetry, map crop and rounded centre edges');
