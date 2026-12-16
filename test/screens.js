'use strict';
const assert = require('assert');
const fs = require('fs');
const root = require('path').resolve('dist/turn_view_assist/source/javascript');
const { draw, settingsPane } = require(root + '/view');
const { Recorder, play } = require(root + '/kit/record');
const { Canvas } = require(root + '/kit/canvas');
const { Display, HMI7 } = require(root + '/kit/display');
const { header } = require(root + '/kit/gauges');
const { listSheet } = require(root + '/kit/sheet');
const { qrLogSheet } = require(root + '/kit/qrlog');
const { kitRows, banner } = require(root + '/kit/kitpages');
const spec = require(root + '/kit/app-spec.json');
const i18n = require(root + '/kit/i18n');
const t = require(root + '/kit/themes').theme();

module.exports = async function screenTest() {
    const locale = require(root + '/kit/locale.json');
    assert.deepStrictEqual(Object.keys(locale.hmiStrings).sort(), ['en', 'zh-CN']);
    assert.strictEqual(i18n.getLanguage(), 'en');
    assert.strictEqual(i18n.t(spec.title), 'Turn View Assist');
    for (const code of ['SPANISCH', 'DEUTSCH', 'UNKNOWN']) {
        i18n.setHmiLanguage('KANTONESISCH_SIMPLE');
        assert.strictEqual(i18n.t('Settings'), '设置');
        assert.strictEqual(i18n.t('2 s'), '2 秒');
        i18n.setHmiLanguage(code);
        assert.strictEqual(i18n.getLanguage(), 'en');
        assert.strictEqual(i18n.t('Settings'), 'Settings');
    }
    const values = {};
    const settings = {
        schema: spec.settings,
        shown(s) { return !s.hidden && (!s.when || Object.keys(s.when).every(k => s.when[k] === values[k])); },
        item(key) { return this.schema.find(s => s.key === key); },
        get(key) { return values[key]; },
        cycle(key, by) {
            assert.strictEqual(this.item(key).type, 'bool');
            this.set(key, !this.get(key), by);
        },
        set(key, value, by) { assert.strictEqual(by, 'user'); values[key] = value; },
        display(key) {
            const s = this.item(key), v = values[key];
            return s.type === 'choice' ? s.options.find(o => o[0] === v)[1] : s.labels[v] || v + ' ' + s.unit;
        },
    };
    const panic = { on: false, by: spec.id, set(on) { this.on = on; } };
    const rows = kitRows({ panic, saved: () => ({history: () => []}) });
    for (const [code, title, tag] of [['CHINESISCH_SIMPLE', '转向辅助', 'zh-CN'], ['ENGLISCH', 'Turn View Assist', 'en']]) {
        i18n.setHmiLanguage(code);
        assert.strictEqual(i18n.t(spec.title), title);
        assert.strictEqual(i18n.t('Settings history'), tag === 'en' ? 'Settings history' : '设置历史');
        assert.strictEqual(i18n.getLanguage(), tag);
        spec.settings.forEach(s => { values[s.key] = s.default; });
        function page(index, state) {
            const r = new Recorder(1600, 520);
            r.own = true;
            r.chrome = {};
            draw(r, t, state, settings, index, spec, sh => display.openSheet(sh));
            return r;
        }
        function preview(name, r, sel) {
            const canvas = new Canvas(1600, 520);
            play(r.words(), canvas);
            header(canvas, t, 0, 0, 1600, 52, spec.title, tabs, sel, [], true, true);
            fs.writeFileSync('dist/preview-' + tag + name + '.png', canvas.png(9));
        }
        assert.strictEqual(spec.vendor, require(root + '/../package.json').author);
        if (tag !== 'en') {
            for (const key of ['Overview', 'About', 'Settings', 'Author', 'Trigger direction', 'Delay after signal ends', 'Stop all']) {
                assert.notStrictEqual(i18n.t(key), key);
            }
        }
        const off = page(0, { turn: null, status: 'Off' });
        let visible = true, onVisible;
        const display = new Display({
            onVisible(fn) { onVisible = fn; },
            rhmi: { getByName: id => ({ emit() {
                assert.strictEqual(id, 'BTN_SETTINGS');
                display.sheet = { settings: true };
            } }) },
            isVisible(name) { return visible && name === 'MAIN'; },
        }, { info() {} }, spec, { get: key => key === 'renderer' ? 'software' : undefined, onChange() {} }, () => t);
        display.tabInfo = off.chrome.tabs;
        assert.deepStrictEqual(display._tabList().tabs, ['Overview', 'About']);
        display.gpu = { ready: true, native: true, touch: true, screen: HMI7.screen, claim() {}, frame() {}, show() {} };
        display.place = { full: true, scale: 1, ox: 0, oy: 0, x: 0, w: 1600, h: 520 };
        display.onTab = index => { display.tabInfo = page(index, {}).chrome.tabs; };
        const { tabs, settings: settingsIndex } = display._tabList();
        assert.deepStrictEqual(tabs, ['Overview', 'Settings', 'About']);
        const bar = new Recorder(1600, 520);
        header(bar, t, 0, 0, 1600, 52, spec.title, tabs, 0, [], true, true);
        display.tabs = bar.tabRects;
        function homeAndReturn() {
            visible = false;
            onVisible('MAIN', visible);
            assert.strictEqual(display.sheet, null);
            assert(!display.sheetTimer);
            visible = true;
            onVisible('MAIN', visible);
        }
        // A temporary sheet without a navigation lifecycle is dismissed.
        const settingsTab = display.tabs[settingsIndex];
        for (const phase of [1, 3]) display._touch(phase, settingsTab.x + settingsTab.w / 2, 20);
        assert.strictEqual(display._tabList().sel, settingsIndex);
        homeAndReturn();
        assert.strictEqual(display._tabList().sel, 0);
        assert.strictEqual(display.focusTab, null);
        assert.strictEqual(display.focusKey, null);
        for (const i of [1, 2, 0]) {
            const rect = display.tabs[i];
            for (const phase of [1, 3]) display._touch(phase, rect.x + rect.w / 2, 20);
            assert.strictEqual(display._tabList().sel, i);
            assert.strictEqual(!!display.sheet, i === settingsIndex);
        }
        const knob = (k, press, tilt = 0) => display._ccu({ frontRotaryEncoderOperation: k,
            frontRotaryEncoderPushButton: press ? 1 : 0, frontRotaryEncoderDeflection: tilt });
        knob(0);
        knob(1); // focus the current tab
        knob(2, true);
        assert(display.sheet.settings);
        display.closeSheet();
        knob(3);
        knob(3, true);
        assert.strictEqual(display.tabInfo.sel, 1);
        const aboutIndex = display._tabList().sel;
        assert.strictEqual(aboutIndex, 2);
        assert.deepStrictEqual(off.targets.map(b => b.key), ['enabled', 'screen']);
        off.targets[0].run();
        assert.strictEqual(values.enabled, true);
        const home = page(0, { turn: null, status: 'Ready' });
        const tap = async (x, y) => {
            for (const phase of [1, 3]) display._touch(phase, x, y);
            await Promise.resolve(); // The kit resolves a sheet action before dismissing it.
        };
        await display.present('MAIN_GFX', home, () => Promise.resolve());
        assert.strictEqual(display.focusKey, 'tgt:enabled');
        preview('', display.outRec, 0);
        await display.present('MAIN_GFX', page(0, { turn: 'left', status: 'Live video' }), () => Promise.resolve());
        preview('-left', display.outRec, 0);
        for (const [name, status] of [['-busy', 'Cluster video busy'], ['-unavailable', 'Cluster display unavailable']]) {
            await display.present('MAIN_GFX', page(0, { turn: 'left', status }), () => Promise.resolve());
            preview(name, display.outRec, 0);
        }
        await display.present('MAIN_GFX', home, () => Promise.resolve());
        knob(2);
        assert.strictEqual(display.focusTab, 0);
        knob(3, false, 7);
        assert.strictEqual(display.focusKey, 'tgt:enabled');
        knob(3, false, 1);
        assert.strictEqual(display.focusTab, 0);
        knob(3, false, 7);
        assert.strictEqual(display.focusKey, 'tgt:enabled');
        try {
            await tap(810, 283);
            assert.strictEqual(display.sheet.title, 'Camera display');
            assert.strictEqual(display._tabList().sel, 0);
            const options = display.sheetTargets;
            assert(options[0].y > 295 && options[1].y + options[1].h <= 520);
            preview('-display', display.sheetRec, display._tabList().sel);
            await tap(1520, 283);
            assert.strictEqual(display.sheet, null);
            await tap(1520, 283);
            const settingsTab = display.tabs[settingsIndex];
            await tap(settingsTab.x + 20, settingsTab.y + 20);
            assert.strictEqual(display.sheet, null);
            assert.strictEqual(display._tabList().sel, 0);
            await tap(1520, 283);
            await tap(850, 150); // Dismiss over the camera switch without toggling it.
            assert.strictEqual(display.sheet, null);
            assert.strictEqual(values.enabled, true);
            assert.strictEqual(values.screen, 'cluster');

            assert.strictEqual(display.focusKey, 'tgt:screen');
            knob(2);
            assert.strictEqual(display.focusKey, 'tgt:enabled');
            knob(3, true);
            assert.strictEqual(display.focusKey, 'tgt:screen');
            assert.strictEqual(display.sheet.focus, 0);
            await tap(1400, 426);
            assert.strictEqual(values.screen, 'centre');
            assert.strictEqual(display.sheet, null);
            await tap(1520, 283);
            assert.strictEqual(display.sheet.focus, 1);
            knob(2);
            assert.strictEqual(display.sheet.focus, 0);
            assert.strictEqual(values.screen, 'centre');
            knob(2, false, 10); // Tilt left to cancel.
            await Promise.resolve();
            assert.strictEqual(display.sheet, null);
            assert.strictEqual(values.screen, 'centre');
            await tap(1520, 283);
            knob(1);
            knob(1, true);
            await Promise.resolve();
            assert.strictEqual(display.sheet, null);
            assert.strictEqual(values.screen, 'cluster');
        } finally {
            display.closeSheet();
        }
        const menu = listSheet(settings, null, {
            preview: (cv, theme, row) => settingsPane(cv, theme, row, settings),
            first: rows.first,
            extra: () => rows.rows({
                label: 'QR log', value: "The app's log as codes to photograph",
                open: () => qrLogSheet({ app: spec.id, version: spec.version, text: () => 'Preview' }),
            }),
        });
        menu.settings = true;
        const snap = name => preview(name, display.sheetRec, display._tabList().sel);
        const select = async index => {
            const q = display.sheetTargets[index];
            await tap(q.x + q.w / 2, q.y + q.h / 2);
        };
        const settle = () => new Promise(resolve => setImmediate(resolve));
        try {
            assert(display.openSheet(menu));
            homeAndReturn();
            assert.strictEqual(display.sheet, menu);
            assert.strictEqual(display._tabList().sel, settingsIndex);
            assert.strictEqual(display.focusTab, null);
            // Restore by identity even when a conditional row is inserted while hidden.
            menu.move(2);
            visible = false;
            onVisible('MAIN', visible);
            values.screen = 'centre';
            visible = true;
            onVisible('MAIN', visible);
            assert.strictEqual(menu.rows()[menu.focus].key, 'sides');
            menu.move(-1);
            visible = false;
            onVisible('MAIN', visible);
            values.screen = 'cluster';
            visible = true;
            onVisible('MAIN', visible);
            assert.strictEqual(menu.focus, 0);
            assert.strictEqual(menu.rows()[0].label, 'Show side camera');
            assert.deepStrictEqual(menu.rows().slice(-3).map(row => row.label), ['Settings history', 'QR log', 'Stop all']);
            assert(display.sheetTargets.every(q => q.x === 40 && q.x + q.w === 870));
            menu.move(-1);
            assert.strictEqual(menu.focus, 0);
            await tap(1480, 76);
            assert.strictEqual(display.sheet, menu);
            snap('-settings');
            knob(1, false, 1);
            assert.strictEqual(display.focusTab, settingsIndex);
            assert(display.sheetHead);
            knob(1, false, 7);
            assert.strictEqual(display.sheetHead, false);
            assert.strictEqual(menu.focus, 0);
            assert.deepStrictEqual(menu.rows().map(row => row.kind),
                ['toggle', 'dropdown', 'dropdown', 'dropdown', 'toggle', 'more', 'more', null]);
            await tap(790, 156);
            assert.strictEqual(values.enabled, false);
            await tap(840, 156);
            assert.strictEqual(values.enabled, true);
            for (const [key, y, index, value, name] of [
                ['hideDelay', 396, 2, 2, '-delay'],
                ['sides', 316, 1, 'left', '-sides'],
                ['screen', 236, 1, 'centre', '-settings-display'],
            ]) {
                const original = values[key];
                await tap(85, y);
                assert.strictEqual(display._tabList().sel, settingsIndex);
                assert.strictEqual(menu.picker.focus, 0);
                if (key === 'hideDelay') {
                    menu.move(2);
                    display._paintSheet();
                    assert.strictEqual(values.hideDelay, original);
                }
                snap(name);
                const choices = display.sheetTargets.slice(0, -1);
                assert(choices.every(q => q.x + q.w <= 870 && q.y >= 110 && q.y + q.h <= 512 && q.h >= 54));
                assert(choices.every(q => y < q.y || y >= q.y + q.h));
                await tap(80, 156); // Outside taps only cancel, even over a switch.
                assert.strictEqual(menu.picker, null);
                assert.strictEqual(values.enabled, true);
                assert.strictEqual(values[key], original);
                await tap(824, y);
                await select(index);
                assert.strictEqual(values[key], value);
                assert.strictEqual(display.sheet, menu);
                assert.strictEqual(menu.picker, null);
                await tap(824, y);
                assert.strictEqual(menu.picker.focus, index);
                await tap(824, y);
                assert.strictEqual(menu.picker, null);
            }
            assert.strictEqual(settings.display('screen'), 'Centre screen');
            assert.strictEqual(menu.rows()[2].label, 'Window position');
            assert.strictEqual(menu.rows()[8].label, 'Stop all');
            assert.strictEqual(values.centreCorner, 'topLeft');
            menu.move(1);
            display._paintSheet();
            assert.strictEqual(menu.focus, 2);
            snap('-settings-centre');
            const description = () => {
                const lines = [];
                settingsPane({ text: text => lines.push(i18n.t(text)) }, t, menu.rows()[menu.focus], settings);
                return lines.join(' ');
            };
            assert(description().includes(tag === 'en' ? 'top left' : '左上角'));
            await tap(790, 316);
            snap('-corner');
            await select(1);
            assert.strictEqual(values.centreCorner, 'topRight');
            assert(description().includes(tag === 'en' ? 'top right' : '右上角'));
            await tap(790, 236);
            await select(0);
            assert.strictEqual(menu.rows()[2].label, 'Trigger direction');
            assert.strictEqual(values.centreCorner, 'topRight');
            await tap(824, 396);
            knob(0);
            assert.strictEqual(menu.picker.focus, 1);
            knob(0, false, 10);
            await settle();
            assert.strictEqual(values.hideDelay, 2);
            assert.strictEqual(menu.picker, null);
            knob(0, true);
            knob(1);
            assert.strictEqual(values.hideDelay, 2);
            knob(1, true);
            await settle();
            assert.strictEqual(values.hideDelay, 3);
            assert.strictEqual(menu.picker, null);
            assert(description().includes(i18n.t('3 s')));
            snap('-description');

            // Scroll the list and verify the dropdown stays within the screen.
            menu.scroll(80);
            display._paintSheet();
            menu.release();
            await tap(800, 316);
            assert.strictEqual(menu.picker.focus, 3);
            assert(display.sheetTargets.slice(0, -1).every(q => q.h >= 54 && q.x + q.w <= 870 && q.y >= 110 && q.y + q.h <= 512));
            await tap(100, 150);
            menu.scroll(80);
            display._paintSheet();
            menu.release();
            await tap(800, 176);
            assert.strictEqual(menu.picker.focus, 3);
            homeAndReturn();
            assert.strictEqual(menu.picker, null);
            assert.strictEqual(menu.rows()[menu.focus].key, 'hideDelay');
            assert.strictEqual(values.hideDelay, 3);
            await tap(800, 176);
            assert.strictEqual(menu.picker.focus, 3);
            assert(display.sheetTargets.every(q => q.y >= 0 && q.y + q.h <= 520));
            await tap(100, 150);
            assert.strictEqual(values.enabled, true);
            assert.strictEqual(values.blindSpot, false);
            await tap(800, 256);
            assert.strictEqual(values.blindSpot, true);
            snap('-blindspot');
            assert(description().includes(tag === 'en' ? 'mirror warning' : '后视镜'));
            await tap(800, 256);
            assert.strictEqual(values.blindSpot, false);
            menu.scroll(160);
            display._paintSheet();
            menu.release();
            await tap(850, 476);
            assert.strictEqual(panic.on, false);
            const positions = display.sheetTargets.map(q => q.y);
            homeAndReturn();
            assert.deepStrictEqual(display.sheetTargets.map(q => q.y), positions);
            assert.strictEqual(menu.rows()[menu.focus].label, 'Stop all');
            await tap(850, 476);
            assert.strictEqual(panic.on, false);
            await tap(850, 476);
            assert.strictEqual(panic.on, true);
            for (const [by, name] of [[spec.id, title], ['external_app', i18n.t('Another app')]]) {
                panic.by = by;
                const texts = [menu.rows()[7].value, description()];
                banner({ roundRect() {}, text(s) { texts.push(s); } }, t, { by });
                for (const text of texts.slice(0, 3)) {
                    assert(text.includes(name), text);
                    assert(!text.includes('_'));
                }
            }
            panic.by = spec.id;
            await tap(850, 476);
            assert.strictEqual(panic.on, false);
            await tap(800, 316);
            await settle();
            assert.strictEqual(menu.child.title, 'Settings history');
            await tap(1480, 76);
            await settle();
            assert.strictEqual(menu.child, null);
            await tap(800, 396);
            await settle();
            assert.strictEqual(menu.child.title, 'QR log');
            homeAndReturn();
            assert.strictEqual(menu.child, null);
            assert.strictEqual(menu.rows()[menu.focus].label, 'QR log');
            await tap(800, 396);
            await settle();
            assert.strictEqual(menu.child.title, 'QR log');
            await tap(1390, 145);
            await settle();
            snap('-qr-size');
            assert.strictEqual(display.sheetTargets.length, 4);
            const initialQr = new Uint32Array(display.sheetRec.words());
            knob(2);
            knob(0, false, 10);
            await settle();
            assert.strictEqual(menu.child.title, 'QR log');
            assert.strictEqual(display.sheetTargets.length, 5);
            await tap(1390, 145);
            await settle();
            assert.deepStrictEqual(display.sheetRec.words(), initialQr);
            await select(0);
            await settle();
            assert.strictEqual(menu.child.title, 'QR log');
            await tap(1390, 145);
            await settle();
            assert.notDeepStrictEqual(display.sheetRec.words(), initialQr);
            await tap(1390, 145);
            await settle();
            await tap(1480, 76);
            await settle();
            assert.strictEqual(menu.child, null);
            await tap(1480, 76);
            assert.strictEqual(display.sheet, menu);
            const aboutTab = display.tabs[aboutIndex];
            await tap(aboutTab.x + 20, aboutTab.y + 20);
            assert.strictEqual(display.sheet, null);
            homeAndReturn();
            assert.strictEqual(display._tabList().sel, aboutIndex);
            assert.strictEqual(display.tabInfo.sel, 1);
            const overviewTab = display.tabs[0];
            await tap(overviewTab.x + 20, overviewTab.y + 20);
            assert.strictEqual(display.tabInfo.sel, 0);
            assert(display.openSheet(menu));
            menu.scroll(-320);
            display._paintSheet();
            menu.release();
            await tap(790, 236);
            await select(1);
            assert.strictEqual(values.screen, 'centre');
            await tap(790, 316);
            assert.strictEqual(menu.picker.focus, 1);
            await tap(790, 316);
            display.closeSheet();
            const updated = page(0, { turn: null, status: 'Ready' });
            await display.present('MAIN_GFX', updated, () => Promise.resolve());
            await tap(1520, 283);
            assert.strictEqual(display.sheet.focus, 1);
            await tap(1520, 283);
        } finally {
            display.closeSheet();
            menu.scroll(-160);
            menu.draw(new Recorder(1600, 520), t);
            menu.release();
        }
        preview('-about', page(1, {}), aboutIndex);
    }
};
