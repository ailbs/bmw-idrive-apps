'use strict';
const { t: translate } = require('./kit/i18n');
const G = require('./kit/gauges');
const { vehicle } = require('./vehicle');
const centre = { align: 'center' };
const tabs = ['Overview', 'About'];

function overview(cv, t, state, settings) {
    const enabled = settings.get('enabled');
    const sides = settings.get('sides');
    vehicle(cv, t, state.turn, enabled, sides);
    cv.gradientRect(717, 52, 2, 430, [[0, t.bg], [0.3, t.tick], [0.7, t.tick], [1, t.bg]]);

    const status = state.status;
    const title = status === 'Ready' ? 'System ready' : status === 'Off' ? 'Inactive' : status;
    const dot = status === 'Ready' || status === 'Live video' ? '#4dd69e' : status === 'Off' ? t.tick : t.warn;
    const cx = 1158;
    cv.circle(cx - cv.textWidth(title, 40) / 2 - 17, 157, 9, dot);
    cv.text(title, cx + 16, 171, 40, t.text, centre);
    const hint = status === 'Cluster video busy' ? 'Retrying every 5 s. You can use the centre screen.' :
        status === 'Cluster display unavailable' ? 'Select Map view or use the centre screen.' :
        !enabled ? 'Enable the side camera in Settings.' :
        status === 'Ready' ? { both: 'Signal to see the camera on that side.', left: 'Only a left turn signal shows video.',
            right: 'Only a right turn signal shows video.' }[sides] : 'Check both sides while parked';
    cv.text(hint, cx, 219, 25, '#bac2ce', centre);

    const columns = [
        ['Turn View Assist', enabled ? 'Enabled' : 'Disabled'],
        ['Camera display', settings.display('screen')],
        ['Blind spot warning', settings.get('blindSpot') ? 'Enabled' : 'Disabled'],
    ];
    columns.forEach(([label, value], i) => {
        const x = cx + (i - 1) * 262;
        if (i) cv.fillRect(x - 131, 304, 1.5, 56, t.tick);
        cv.text(label, x, 313, 25, '#bac2ce', centre);
        const size = Math.min(35, 236 * 35 / cv.textWidth(value, 35));
        cv.text(value, x, 368, size, t.text, centre);
    });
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

function draw(cv, t, state, settings, page, spec) {
    cv.clear(t.bg);
    G.frame(cv, t, tabs, page, []);
    if (page === 1) about(cv, t, spec);
    else overview(cv, t, state, settings);
}
// The picker can move without committing. Explain the saved setting until
// the user confirms a different value.
function settingsPane(cv, t, row, settings) {
    const x = 957;
    const line = (text, y, muted) => cv.text(text, x, y, 28, muted ? '#aeb6c2' : '#d0d5dd');
    cv.text(row.label, x, 137, 34, t.text);
    switch (row.key) {
    case 'enabled':
        line('Signal left or right to see the live view', 204);
        line('from the camera on that side.', 249);
        line('Live view only. No video is saved.', 323, true);
        break;
    case 'screen':
        line(settings.get('screen') === 'centre' ? 'Video appears on the centre screen.' : 'Video fills the map area in the cluster.', 204);
        line('Only one display shows video at a time.', 278, true);
        break;
    case 'centreCorner':
        line('The live camera view stays in the', 204);
        line(settings.get('centreCorner') === 'topLeft' ? 'top left of the centre screen.' : 'top right of the centre screen.', 249);
        line('The signal selects the camera.', 323, true);
        break;
    case 'centreSize':
        line('Choose the size of the centre screen', 204);
        line('camera window. The aspect ratio stays fixed.', 249);
        line('The next turn uses a changed size.', 323, true);
        break;
    case 'sides':
        line({ both: 'Both left and right signals show video.', left: 'Only a left turn signal shows video.',
            right: 'Only a right turn signal shows video.' }[settings.get('sides')], 204);
        line('Hazard lights cancel the view.', 278, true);
        break;
    case 'blindSpot':
        line('Show the mirror warning for the', 204);
        line('side shown in the camera view.', 249);
        line('Requires lane change warning.', 323, true);
        line('Always check your mirrors.', 368, true);
        break;
    case 'hideDelay':
        if (settings.get('hideDelay')) {
            line('When the signal ends, live video stays', 204);
            line(translate('on screen for {time} before closing.').replace('{time}', translate(row.value)), 249);
        } else line('Video closes when the signal ends.', 204);
        line('Reverse or hazard lights close the', 323, true);
        line('view immediately.', 368, true);
        break;
    default:
        if (row.value) line(row.value, 204);
    }
    return { left: 40, right: 870 };
}

module.exports = { draw, tabs, settingsPane };
