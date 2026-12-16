'use strict';
const { Monitor } = require('./monitor');
const { Reader } = require('./reader');

function createMonitor(signals, link, log) {
    return new Monitor(new Reader(signals, log), (side, lamp) => {
        const code = lamp.state === 'STEADY' ? 1 : lamp.state === 'FLASHING' ? lamp.level + 1 : 0;
        link.warning(code ? (side === 'left' ? 'L' : 'R') + code : '');
    }, log);
}
module.exports = { createMonitor };
