// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
const assert = require('assert');
const { SIZE } = require('../../tools/turn-view-assist-service/frames');

// Host renderer for complete frames on the instrument cluster socket.
module.exports = function renderer(peer, picture) {
    const state = { frames: 0, dropped: false };
    let pending = Buffer.alloc(0), ref;
    function reply(event) {
        const body = Buffer.from('J' + JSON.stringify(event));
        const header = Buffer.alloc(4);
        header.writeUInt32LE(body.length, 0);
        peer.write(Buffer.concat([header, body]));
    }
    peer.on('data', chunk => {
        pending = Buffer.concat([pending, chunk]);
        while (pending.length >= 5) {
            const length = 4 + pending.readUInt32LE(0);
            if (pending.length < length) break;
            const packet = pending.subarray(0, length);
            pending = pending.subarray(length);
            assert(!state.dropped, 'cluster packet after drop');
            if (packet[4] === 0x4a) {
                const msg = JSON.parse(packet.toString('utf8', 5));
                if (msg.op === 'hello') {
                    reply({ ev: 'hello', targets: 'map:1088x480', fresh_ms: 1, repeat: 1 });
                } else if (msg.op === 'layer') {
                    assert.strictEqual(msg.target, 'map');
                    assert.strictEqual(msg.kind, 'video');
                    ref = msg.ref;
                } else {
                    assert.strictEqual(msg.op, 'drop');
                    assert.strictEqual(msg.ref, ref);
                    state.dropped = true;
                }
            } else {
                assert.strictEqual(packet[4], 0x46);
                assert.strictEqual(packet.readUInt32LE(5), ref);
                assert.strictEqual(packet.readUInt16LE(17), 0);
                assert.strictEqual(length, 19 + SIZE);
                picture(packet.subarray(19));
                // Acknowledge only after receiving the first complete, authorized picture.
                if (++state.frames === 1) reply({ ev: 'layer', ref, state: 'shown' });
            }
        }
    });
    return state;
};
