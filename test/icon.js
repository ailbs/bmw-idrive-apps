'use strict';
// Launcher and Store share one transparent 140 px icon. Run with node test/icon.js.
const fs = require('fs');
const path = require('path');
const { ScaledCanvas, ramp } = require('../kit/runtime/canvas');

function icon(size = 140) {
    const scale = size / 140;
    const c = new ScaledCanvas(140, 140, scale);
    // Coordinates are offsets from the car's centre line.
    const mirror = (points, side) => points.map(([x, y]) => [70 + x * side, y]);
    const symmetric = points => mirror(points, 1).concat(mirror(points, -1).reverse());
    const shell = symmetric([[0,14],[7,14.3],[11,14.8],[17,16.4],[20,18],[21.6,20],[23,23],[24.5,32],
        [25,46],[24,64],[24,85],[25,97],[24,113],[22,119],[20.5,121.5],[18,123],[11,125],[0,126]]);

    // Tint a silhouette using the kit's colour ramps.
    function shade(points, colours, fraction) {
        const mask = new ScaledCanvas(140, 140, scale);
        mask.fill(points, '#fff');
        const { d, w } = mask.canvas;
        for (let i = 0; i < d.length; i += 4) {
            if (!d[i + 3]) continue;
            const pixel = i / 4;
            const x = (pixel % w + 0.5) / scale;
            const y = (Math.floor(pixel / w) + 0.5) / scale;
            const colour = ramp(colours, fraction(x, y));
            colour[3] = Math.round(d[i + 3] * colour[3] / 255);
            d.set(colour, i);
        }
        c.canvas.blit(mask.canvas, 0, 0);
    }

    // Each side camera looks back along the flank. The paired chevrons echo Overview.
    for (const side of [-1, 1]) {
        const at = p => mirror(p, side);
        shade(at([[25,53],[69,42],[69,121],[25,60]]), ['#48adffc7','#156ebb80','#05224500'],
            x => (Math.abs(x - 70) - 27) / 41);
        for (const x of [45, 56]) {
            const arrow = at([[x-9,61],[x+2,73],[x-9,85]]);
            for (let glow = 17; glow > 5; glow--) c.stroke(arrow, glow, '#007dff09');
            const face = at([[x-12.5,61],[x-5.5,61],[x+5.5,73],[x-5.5,85],[x-12.5,85],[x-1.5,73]]);
            c.stroke(face, 1.3, '#154c89');
            const blue = x === 56 ? ['#ffffff','#a5e5ff','#60bfff'] : ['#bceaff','#4dbbff','#2087ef'];
            shade(face, blue, (_, y) => (y - 61) / 24);
        }
    }

    // Sculpted silver body, dark glazing and a bright shoulder at each side.
    c.stroke(shell, 4, '#010810af');
    shade(shell, ['#526477','#ffffff','#c3cedb','#f5faff','#d2deeb','#99aaba','#ffffff','#425569'],
        x => (x - 45) / 50);
    c.stroke(shell, 1.3, '#c7d6e4');
    const glass = symmetric([[0,38],[6,38.4],[11,39.2],[15,40.4],[18,42],[20,45],[20,49],[18.8,64],[18.8,86],
        [20,101],[17,110],[14,111],[9,112],[0,113]]);
    c.fill(glass, '#060d16');
    c.stroke(glass, 1, '#526479');
    shade(symmetric([[0,40],[6,40.4],[11,41.2],[15,42.4],[17.6,44],[18.5,46],[14,61],[7,59.5],[0,59]]),
        ['#66849e','#27394b','#101a28'], (_, y) => (y - 40) / 21);
    shade(symmetric([[0,95],[13,94],[18,104],[15,109],[0,111]]),
        ['#101826','#344a60'], (_, y) => (y - 94) / 17);
    shade(symmetric([[0,59.5],[8,60],[12,61],[14,64],[14,92],[12,96],[6,96.8],[0,97]]),
        ['#ecf6ff','#c0cfdd','#8298af'], (_, y) => (y - 60) / 37);
    shade(symmetric([[0,62],[7,62.5],[11,63.4],[12,65],[12,84],[7,84.7],[0,85]]),
        ['#162536','#2f455b','#0d1824'], (_, y) => (y - 62) / 22);
    c.fill([[58,71],[82,65],[82,84],[77,84.7],[70,85],[63,84.7],[58,84]], '#06132478');
    for (const side of [-1, 1]) {
        const at = p => mirror(p, side);
        const line = (p, w, colour) => c.stroke(at(p), w, colour);
        line([[11,22],[14,30],[16,39]], 1, '#8d9dae');
        line([[10,22],[13,30],[15,39]], 1, '#f8fcff');
        line([[21,41],[22,50],[21,74],[22,98],[21,109]], 1.6, '#ffffff');
        line([[16.5,64],[17.5,55]], 1.1, '#778ca0');
        line([[16.5,86],[17.5,96]], 1.1, '#778ca0');
        c.fill(at([[0.5,15.5],[7.5,16],[6,19],[1.4,19]]), '#182331');
        c.fill(at([[8,18.6],[17.6,20],[21.6,27],[16,24],[11,23]]), '#354555');
        line([[11,20.5],[13,22],[17,22],[19.5,24.5]], 1.6, '#f8ffff');
        c.fill(at([[20,55],[26,51],[30,51],[33,55],[32,57],[20,57]]), '#263548');
        c.fill(at([[20,55],[26,51],[30,51],[32,54],[25,54]]), '#eef7ff');
        line([[7,118],[18,116],[21,111]], 4.1, '#5d101d');
        line([[7,118],[18,116],[21,111]], 2.7, '#ff2536');
        line([[7,117.5],[18,115.5],[21,110.5]], 0.9, '#ff9990');
        line([[0,123],[12,122],[16,121]], 1.5, '#405267');
    }
    return c.canvas;
}

if (require.main === module) {
    fs.writeFileSync(path.resolve(__dirname, '../apps/turn_view_assist/icon.png'), icon().png(9));
}
module.exports = icon;
