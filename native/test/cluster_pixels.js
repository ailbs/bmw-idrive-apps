// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
const assert = require('assert');
const { geometry, pulse } = require('../../tools/turn-view-assist-service/warning');
const { W, H } = require('../../tools/turn-view-assist-service/frames');
const { clusterFrames, digest, expected, sourceFrame } = require('./pixels');

const source = sourceFrame();
const levels = [1, 0.5, 0, pulse(137), pulse(372)];
const cases = [];
for (const [w, h] of [[1088, 480], [1440, 480], [960, 480], [800, 480]]) {
    const sx = Math.max(w / W, h / H) / (w / W);
    for (const side of ['L', 'R']) {
        for (const brightness of levels) cases.push({ name: w + 'x' + h + '-' + side, sx, side, brightness });
    }
}
const frames = clusterFrames(source, cases);
// Compare the whole luma plane against the simulator's mask, including the
// untouched area outside the crop. The approved digests below cover colour too.
cases.forEach(({ name, side, sx, brightness }, index) => {
    const { left, x, width, core, rim, rows, columns } = geometry(side === 'L', sx);
    const luma = Buffer.from(source.subarray(0, W * H));
    for (let y = 0; y < H; ++y) {
        const row = y >> 1;
        for (let d = 0; d < width; ++d) {
            const col = d >> 1;
            const opacity = d < core ? rim[row * (core / 2) + col] / 255
                : columns[col] * (rows[row] / (255 * 255));
            const i = y * W + (left ? x + d : x - 1 - d);
            luma[i] = Math.round(source[i] + (188 - source[i]) * (brightness * opacity));
        }
    }
    assert(frames[index].subarray(0, W * H).equals(luma), name + ' JS mask at brightness ' + brightness);
});
for (let i = 0; i < cases.length; i += levels.length) {
    const name = cases[i].name;
    const batch = frames.slice(i, i + levels.length);
    assert(batch[2].equals(source), name + ' dark phase');
    assert.strictEqual(digest(Buffer.concat(batch)), expected.cluster[name], name);
}
console.log('OK: ' + cases.length + ' cluster atlases match the approved edges, cropping and pulse');
