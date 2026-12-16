'use strict';

// Emulate only the diagnostic transport. Production code decodes the two lamp bytes.
function install(hu) {
    const values = { left: 0, right: 0 };
    const signals = hu.ctx.signals;
    let receive;
    const proxy = { shutdown() { receive = null; } };
    signals.proxy = async () => proxy;
    signals.on = async (p, name, fn) => { receive = fn; };
    signals.onAvailable = async (p, fn) => fn(true);
    hu.lamp = (side, value) => { values[side] = value; };
    return request => {
        if (request.serviceID !== 0x22 || request.targetAddress !== 0x40 ||
            request.udsData.toString('hex') !== 'd347') throw new Error('Unexpected diagnostic request');
        const frame = Buffer.from([0, 0, 0, 0, 0, 0, 0x40, 0, 0, 0x62, 0xd3, 0x47, values.left, values.right]);
        setTimeout(() => { if (receive) receive({ udsResponse: frame }); }, 20);
        return 'NO_ERROR';
    };
}
module.exports = { install };
