'use strict';
const { W, H } = require('./frames');

function smooth(t) {
    return t * t * (3 - 2 * t);
}

// Start at full intensity. Keep the 400 ms cycle and soften both transitions.
function pulse(elapsed) {
    const phase = elapsed % 400;
    if (phase < 100) return 1;
    if (phase < 200) return smooth((200 - phase) / 100);
    if (phase < 300) return 0;
    return smooth((phase - 300) / 100);
}

// One sample per 2x2 chroma cell. Keep the small highlight separate from
// the wider, translucent halo so the rim can taper independently at both ends.
const rows = [], rim = [];
const core = 8, haloOpacity = 0.74;
function addRow(target, taper, glow) {
    const thickness = core * taper;
    const intensity = smooth(taper);
    for (let d = 0; d < core; d += 2) {
        const coverage = smooth(Math.max(0, Math.min(1, (thickness - d) / 2)));
        const highlight = intensity * coverage;
        target.push(Math.round(255 * (highlight + haloOpacity * glow * (1 - highlight))));
    }
}
for (let y = 0; y < H; y += 2) {
    const distance = Math.abs((y + 1) / H * 2 - 1);
    const taper = 1 - distance ** 3;
    const glow = smooth(taper);
    rows.push(Math.round(255 * glow));
    addRow(rim, taper, glow);
}
let cached;
function geometry(left, scaleX) {
    const span = W / scaleX;
    const crop = 2 * Math.floor((W - span) / 4);
    const x = left ? crop : W - crop;
    const width = 2 * Math.round(span * (scaleX > 1 ? 0.065 : 0.045));
    if (cached && cached.x === x && cached.width === width && cached.left === left) return cached;
    const columns = Array.from({ length: width / 2 }, (_, col) => {
        const d = Math.max(0, col * 2 - core) / (width - core);
        return Math.round(255 * haloOpacity * (1 - d) ** 2);
    });
    cached = { left, x, width, columns, rows, core, rim };
    return cached;
}

// The centre window and its highlight share a radius in source pixels.
// The renderer clips the outside once. Only the inner rim needs feathering.
const centreRadius = H / 12;
const centreWidth = 102;
const centreProfile = [];
const clamp = t => Math.max(0, Math.min(1, t));
// Mirror the upper end at the bottom. Beyond 80 px the profile is constant.
for (let y = 1; y <= 81; y += 2) {
    const dy = Math.max(0, centreRadius - y);
    for (let x = 1; x < centreWidth; x += 2) {
        const dx = Math.max(0, centreRadius - x);
        const depth = centreRadius - Math.hypot(dx, dy);
        const arc = dy ? smooth(clamp((Math.atan2(dx, dy) * 2 / Math.PI - 0.03) / 0.5)) : 1;
        const thickness = 7 * (0.48 + 0.52 * arc);
        const line = arc * smooth(clamp((thickness - depth) / 2.3 + 0.5));
        const halo = 0.69 * (1 - x / 101) ** 2 * (0.25 + 0.75 * smooth(clamp(y / 80)));
        // Interleaved opacity and green channel for the amber halo and gold rim.
        centreProfile.push(Math.round(255 * (line + (1 - line) * halo)), Math.round(182 + 29 * line));
    }
}

function centreGeometry(left) {
    return { left, x: left ? 0 : W, width: centreWidth, profile: centreProfile };
}

function composite(atlas, { left, x: edge, width, columns, rows, core, rim, profile }, brightness = 1) {
    const out = Buffer.from(atlas);
    for (let y = 0; y < H; y += 2) {
        const offset = profile && Math.min(y / 2, (H - 2 - y) / 2, profile.length / width - 1) * width;
        const strength = profile ? 1 : rows[y / 2] / (255 * 255);
        if (!strength) continue;
        for (let d = 0; d < width; d += 2) {
            const x = left ? edge + d : edge - d - 2;
            const alpha = brightness * (profile ? profile[offset + d] / 255 : d < core
                ? rim[(y / 2) * (core / 2) + d / 2] / 255
                : columns[d / 2] * strength);
            // Limited-range BT.709 for RGB (255, green, 3). Keep cluster colours unchanged.
            const green = profile && profile[offset + d + 1];
            const luma = profile ? 62.75 + 0.6142 * green : 188;
            const blue = profile ? 103.65 - 0.3386 * green : 33;
            const red = profile ? 239.88 - 0.3990 * green : 165;
            const i = y * W + x, u = W * H + (y / 2) * W + x / 2, v = u + W / 2;
            for (let j = i; j <= i + W; j += W) {
                out[j] = Math.round(out[j] + (luma - out[j]) * alpha);
                out[j + 1] = Math.round(out[j + 1] + (luma - out[j + 1]) * alpha);
            }
            out[u] = Math.round(out[u] + (blue - out[u]) * alpha);
            out[v] = Math.round(out[v] + (red - out[v]) * alpha);
        }
    }
    return out;
}
module.exports = { geometry, centreRadius, centreGeometry, composite, pulse };
