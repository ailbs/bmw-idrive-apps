'use strict';

// Expected camera state is independent of which side the decoder will render.
const active = (perspective = 7) => ({ application: 'DR_ACTIVE', mode: 'MODE_MOSAIK', perspective });
const mosaic = active();
const idle = { application: 'OFF' };

module.exports = { active, mosaic, idle };
