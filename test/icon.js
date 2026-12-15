'use strict';
const { Canvas } = require('../kit/runtime/canvas');
const c = new Canvas(140, 140);
c.strokeRoundRect(31, 44, 78, 54, 12, 6, '#ffffff');
c.arc(70, 71, 12, 18, 0, 360, '#ffffff');
c.fillRect(54, 31, 32, 7, '#ffffff');
for (const d of [-1, 1]) {
    for (const y of [54, 88]) c.line(70 + 61 * d, 71, 70 + d * 48, y, 6, '#4ecaff');
}
require('fs').writeFileSync('apps/turn_view_assist/icon.png', c.png(9));
