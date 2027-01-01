'use strict';
const path = require('path');

// Drive the real turn and client directly, without subscriptions or a clock.
module.exports = function driveCamera(root, call, send, log) {
    const { Turn } = require(path.join(root, 'turn'));
    const { Camera } = require(path.join(root, 'camera'));
    const { mode } = require(path.join(root, 'camera-state'));
    const samples = { sequence: 0 };
    const camera = new Camera(call, log, samples);
    const link = { status: 'ready', prepare: () => true, send };
    let current;
    function update(side, state, target, now) {
        if (current && current.side !== side) {
            current.withdraw();
            current = null;
        }
        if (side && !current) {
            current = new Turn(side, link, log);
            current.start({}, {}, now);
        }
        if (current) {
            current.update(camera, {
                state, checked: true, idleChecked: mode(state) === 'idle', sequence: ++samples.sequence, activeAt: now,
            }, target, now);
        }
        if (!current || !current.running) camera.maintain(null, !current && mode(state) === 'idle', now);
        return current;
    }
    async function shutdown() {
        if (current) current.withdraw();
        current = null;
        await camera.shutdown();
    }
    return { camera, update, shutdown };
};
