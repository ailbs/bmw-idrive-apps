'use strict';

// BDC exterior mirror warning lamps. An unrecognised reading is never an all-clear.
function decode(value) {
    switch (value) {
    case 0: return { state: 'OFF', level: 0 };
    case 1: return { state: 'STEADY', level: 0 };
    case 2: case 3: case 4: return { state: 'FLASHING', level: value - 1 };
    default: return { state: 'UNKNOWN', level: 0 };
    }
}

function lamps(reply) {
    if (!reply || reply.length !== 5 || reply[0] !== 0x62 || reply[1] !== 0xd3 || reply[2] !== 0x47) return null;
    return { left: decode(reply[3]), right: decode(reply[4]) };
}
module.exports = { decode, lamps };
