'use strict';
const G = require('./kit/gauges');
const { toggle, dropdownArrow, settingPicker } = require('./kit/sheet');
const { vehicle } = require('./vehicle');
const right = { align: 'right' }, centre = { align: 'center' };
const tabs = ['Overview', 'About'];

const listLeft = 756, listWidth = 804, displayEdge = listLeft + listWidth - 28;

function displayPicker(settings) {
    const item = settings.item('screen');
    const picker = settingPicker(settings, item, () => 'close');
    picker.overlay = true;
    picker.title = item.label;
    picker.draw = (r, t) => {
        r.fillRect(displayEdge - 40, 270, 40, 26, t.bg);
        dropdownArrow(r, t, displayEdge, 283, true);
        return picker.drawOptions(r, t, displayEdge, 283, 0, 35);
    };
    return picker;
}

function vehiclePane(cv, t, state, settings) {
    const enabled = settings.get('enabled');
    vehicle(cv, t, state.turn, enabled, settings.get('sides'));
    const live = state.status === 'Live video' || state.status === 'Ready';
    const dot = live ? '#4dd69e' : state.status === 'Off' ? t.tick : t.warn;
    const w = cv.textWidth(state.status, 29);
    cv.circle(346 - w / 2, 446, 6, dot);
    cv.text(state.status, 373, 456, 29, t.text, centre);
    cv.gradientRect(717, 75, 2, 394, [[0, t.bg], [0.3, t.tick], [0.7, t.tick], [1, t.bg]]);
    return listLeft;
}

function overview(cv, t, state, settings, sheet) {
    vehiclePane(cv, t, state, settings);
    const x = listLeft + 28, edge = displayEdge;
    cv.text('Show side camera', x, 169, 32, t.text);
    toggle(cv, t, edge, 157, settings.get('enabled'));
    G.rowDivider(cv, listLeft, 220, listWidth);
    cv.text('Camera display', x, 295, 32, t.text);
    cv.text(settings.display('screen'), edge - 52, 295, 30, '#d0d5dd', right);
    dropdownArrow(cv, t, edge, 283, false);
    G.rowDivider(cv, listLeft, 346, listWidth);
    cv.arc(x + 15, 412, 13, 15, 0, 360, t.dim);
    cv.circle(x + 15, 405, 1.9, t.dim);
    cv.line(x + 15, 411, x + 15, 419, 3, t.dim);
    const hint = state.status === 'Cluster video busy' ? 'Retrying every 5 s. You can use the centre screen.' :
        state.status === 'Cluster display unavailable' ? 'Select Map view or use the centre screen.' :
        'Check both sides while parked';
    cv.text(hint, x + 46, 421, 24, t.dim);
    if (cv.own) {
        cv.target(listLeft, 95, listWidth, 124, () => settings.cycle('enabled', 'user'), 'enabled', 5);
        cv.target(listLeft, 221, listWidth, 124, () => sheet(displayPicker(settings)), 'screen', 5);
    }
}

function about(cv, t, spec) {
    cv.gradientRect(865, 76, 2, 395, [[0, t.bg], [0.3, t.tick], [0.7, t.tick], [1, t.bg]]);
    const x = 98;
    cv.strokeRoundRect(x, 120, 69, 48, 9, 4, t.text);
    cv.arc(x + 34, 144, 12, 16, 0, 360, t.text);
    cv.fillRect(x + 20, 109, 29, 5, t.text);
    for (const d of [-1, 1]) cv.stroke([[x+34+d*44,129],[x+34+d*55,144],[x+34+d*44,159]], 4, t.text);
    cv.text(spec.title, x + 116, 159, 46, t.text, { font: 'bold' });
    cv.text('The turn signal opens the camera on that side.', 80, 262, 28, t.text);
    cv.text('Live view only. No video is saved.', 80, 320, 26, t.dim);
    cv.text('Requires Surround View', 80, 424, 24, '#b6c0cc');
    [['Version', spec.version], ['Author', spec.vendor], ['GitHub', 'github.com/' + spec.vendor], ['Platform', 'BMW iDrive 7']].forEach(([label, value], i) => {
        const y = 142 + i * 94;
        cv.text(label, 941, y, 29, t.dim);
        cv.text(value, 1520, y, 30, t.text, { align: 'right', literal: true });
        if (i < 3) G.rowDivider(cv, 913, y + 38, 647);
    });
}

function draw(cv, t, state, settings, page, spec, sheet) {
    cv.clear(t.bg);
    G.frame(cv, t, tabs, page, []);
    if (page === 1) about(cv, t, spec);
    else overview(cv, t, state, settings, sheet);
}
module.exports = { draw, tabs, vehiclePane };
