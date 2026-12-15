'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const EventEmitter = require('events');
const appRoot = path.resolve('dist/turn_view_assist/source/javascript');
const { Camera } = require(path.join(appRoot, 'camera'));
const { background } = require(path.join(appRoot, 'session'));
const { turnOf } = require(path.join(appRoot, 'indicators'));
const { Route, control } = require('../tools/turn-view-assist-service/bridge');
const { Video } = require('../tools/turn-view-assist-service/screens');
const { receive, W, H, SIZE } = require('../tools/turn-view-assist-service/frames');
const idle = { application: 'OFF' };
const active = (perspective) => ({ application: 'DR_ACTIVE', perspective });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function cameraTest() {
    assert.strictEqual(turnOf({ activeFunctionIndicateDirection: 'TIPPBLINKEN_RECHTS' }), 'right');
    assert.strictEqual(turnOf(7), 'left');
    assert.strictEqual(turnOf(1), 'both');
    assert.strictEqual(turnOf('WARNBLINKEN_MANUELL'), 'both');
    assert.strictEqual(turnOf(0), null);
    const calls = [], commands = [];
    const camera = new Camera(async (name, args) => { calls.push([name, args]); return { cookie: 42 }; },
        (cmd) => commands.push(cmd), console);
    async function step(side, state, screen = 'cluster', time = 10) {
        camera.update(true, side, screen, state, time);
        await camera.pending;
    }
    for (const busy of [undefined, { application: 'TOPREARVIEW' }, active(7), { application: 60 }]) await step('left', busy);
    assert.strictEqual(calls.length, 0);
    await step(null, idle);
    await step('left', idle);
    assert.strictEqual(calls[1][1].desiredState.perspective, 3);
    await step('left', idle);
    assert.deepStrictEqual(commands, []);
    await step('left', active(3));
    await step('left', active(3), 'centre');
    await step('right', active(3));
    assert.deepStrictEqual(commands, ['CL', 'HL', '0']);
    await step('right', idle);
    await step('right', idle);
    assert.strictEqual(calls[4][1].desiredState.perspective, 4);
    await step('right', { application: 51, perspective: 4 }, 'centre');
    await step('right', { application: 'RFK' });
    assert.deepStrictEqual(commands.slice(-2), ['HR', '0']);
    assert.deepStrictEqual(calls[5], ['clientDetach', { cookie: 42 }]);
    await step(null, idle);
    await step('left', idle);
    await step('left', active(4));
    assert.strictEqual(commands.length, 5);
    assert.strictEqual(camera.output, '0');
    await step(null, idle);
    await step('left', idle);
    await step('left', idle, 'cluster', 3050);
    assert.strictEqual(camera.failed, true);
    assert.strictEqual(camera.cookie, null);

    let resolve;
    const race = new Camera((method) => method === 'clientAttach' ? new Promise((r) => { resolve = r; }) :
        Promise.resolve(calls.push(method)), assert.fail, console);
    race.update(true, 'left', 'cluster', idle, 0);
    race.update(false, null, 'cluster', idle, 1);
    resolve(0);
    await race.pending;
    race.update(false, null, 'cluster', idle, 2);
    await race.pending;
    assert.strictEqual(calls.pop(), 'clientDetach');
    assert.strictEqual(race.cookie, null);
}

async function delayTest() {
    const app = new EventEmitter(), callbacks = {}, commands = [];
    const config = { enabled: true, screen: 'cluster', sides: 'left', hideDelay: 1 };
    let change, panic;
    const link = { status: 'ready', send(c) { commands.push(c); }, tick() {} };
    const session = await background({
        app, log: console, onPanic(fn) { panic = fn; },
        settings: { get: k => config[k], onChange(fn) { change = fn; } },
        signals: {
            async watch(name, instance, handlers) {
                Object.assign(callbacks, handlers);
                return { available: true, proxy: {}, shutdown() {} };
            },
            async call() { return 11; },
        },
    }, link);
    const turn = callbacks.StatusFunctionsIndicators;
    async function show() {
        turn(0);
        callbacks.currentState(idle);
        await wait(5);
        turn(7);
        await wait(5);
        callbacks.currentState(active(3));
        assert.strictEqual(commands.pop(), 'CL');
    }
    try {
        callbacks.currentState(idle);
        await wait(5);
        turn(8);
        await wait(5);
        assert.strictEqual(session.snapshot().status, 'Ready');
        assert.deepStrictEqual(commands, []);
        await show();
        turn(0); // no frame was ever visible
        assert.strictEqual(commands.pop(), '0');
        await wait(5);
        link.status = 'visible';
        await show();
        turn(0);
        assert.strictEqual(session.snapshot().status, 'Closing soon');
        await wait(250);
        turn(0); // repeated inactive signals must not restart the timer
        assert.deepStrictEqual(commands, []);
        await wait(830);
        assert.deepStrictEqual(commands.splice(0), ['0']);
        for (const cancel of [
            () => turn(6), () => turn(8), () => callbacks.currentState({ application: 'RFK' }),
            () => callbacks.DataPowerTrain2({ statusGearSelectionDrive: 2 }),
            () => { config.enabled = false; change('enabled'); }, () => panic(true),
        ]) {
            await wait(5);
            config.enabled = true;
            panic(false);
            callbacks.DataPowerTrain2({ statusGearSelectionDrive: 'P' });
            await show();
            turn(0);
            assert.strictEqual(session.snapshot().status, 'Closing soon');
            cancel();
            assert.deepStrictEqual(commands.splice(0), ['0']);
        }
    } finally { app.emit('shutdown'); }
}

async function sessionTest() {
    const app = new EventEmitter(), callbacks = {}, calls = [], commands = [];
    const config = { enabled: false, screen: 'cluster', sides: 'both', hideDelay: 0 };
    let change, panic, shutdowns = 0;
    const link = { status: 'ready', send(c) { commands.push(c); }, tick() {} };
    const ctx = {
        app, log: console, onPanic(fn) { panic = fn; },
        settings: { get: (k) => config[k], onChange(fn) { change = fn; } },
        signals: {
            async watch(name, instance, handlers) {
                Object.assign(callbacks, handlers);
                return { available: true, proxy: {}, shutdown: () => { shutdowns++; } };
            },
            async call(p, method, args) { calls.push(method); return 8; },
        },
    };
    const session = await background(ctx, link);
    try {
        callbacks.currentState(idle);
        callbacks.StatusFunctionsIndicators(7);
        assert.deepStrictEqual(calls, []);
        config.enabled = true; change();
        await wait(5);
        callbacks.StatusFunctionsIndicators(8);
        await wait(5);
        callbacks.currentState(active(4));
        assert.deepStrictEqual(commands, ['CR']);
        config.screen = 'centre'; change();
        assert.strictEqual(commands.pop(), 'HR');
        callbacks.StatusFunctionsIndicators(6);
        assert.strictEqual(commands.pop(), '0');
        await wait(5);
        callbacks.DataPowerTrain2({ statusGearSelectionDrive: 2 });
        callbacks.StatusFunctionsIndicators(7);
        assert.strictEqual(session.snapshot().status, 'Reverse gear');
        callbacks.currentState(idle);
        callbacks.DataPowerTrain2({ statusGearSelectionDrive: 'P' });
        await wait(5);
        callbacks.StatusFunctionsIndicators(7);
        await wait(5);
        callbacks.currentState(active(3));
        assert.strictEqual(commands.pop(), 'HL');
        panic(true);
        assert.strictEqual(commands.pop(), '0');
        await wait(5);
        assert.strictEqual(calls.pop(), 'clientDetach');
    } finally { app.emit('shutdown'); }
    await wait(10);
    assert.strictEqual(shutdowns, 4);
}

function frameTest() {
    let now = 0;
    const sent = [], events = [];
    const route = new Route((command) => ({
        visible: true, frame(data) { sent.push([command, data.length]); }, close() { events.push('closed'); },
    }), () => now);
    const socket = new EventEmitter();
    socket.write = (b) => events.push(b);
    socket.setTimeout = () => {};
    socket.destroy = () => events.push('disconnected');
    const data = (b) => socket.emit('data', b);
    receive(socket, route);
    data(Buffer.from('SC'));
    assert(!route.ready);
    data(Buffer.from('01'));
    assert(route.ready);
    const ctl = new EventEmitter();
    ctl.setTimeout = socket.setTimeout;
    ctl.write = socket.write;
    ctl.destroy = socket.destroy;
    control(ctl, route);
    ctl.emit('data', Buffer.from('C'));
    ctl.emit('data', Buffer.from('L\nCL\n'));
    assert.strictEqual(events.pop(), 'R');
    assert.strictEqual(events.pop(), 'R');
    const msg = Buffer.alloc(SIZE + 4);
    events.pop().copy(msg);
    assert.strictEqual(msg.readInt32LE(0), 1);
    data(msg);
    assert.strictEqual(sent.length, 0);
    now = 140;
    for (let i = 0; i < msg.length; i += 6271) data(msg.slice(i, i + 6271));
    assert.deepStrictEqual(sent, [['CL', SIZE]]);
    assert.strictEqual(route.select('CL'), 'V');
    data(msg.slice(0, 100));
    route.select('HR');
    const right = events.pop();
    assert.strictEqual(events.pop(), 'closed');
    now += 180;
    data(msg.slice(100)); // completed after the previous 120 ms guard
    data(msg);            // entire old frame delivered late
    assert.strictEqual(sent.length, 1);
    const next = Buffer.alloc(SIZE + 4);
    right.copy(next);
    data(next);
    assert.deepStrictEqual(sent[1], ['HR', SIZE]);
    now += 360; route.expire();
    assert.strictEqual(events.pop(), 'closed');
    now += 300; route.expire();
    assert.strictEqual(events.pop().readInt32LE(0), 0);
    assert.strictEqual(route.command, '0');
    route.select('CL');
    now += 150;
    data(Buffer.concat([msg, next]));
    assert.strictEqual(sent.length, 2);
    events.pop().copy(msg);
    data(msg);
    assert.strictEqual(sent.length, 3);
    socket.emit('close');
    assert.strictEqual(route.command, '0');
    assert(!route.ready);
    assert.strictEqual(events.pop(), 'closed');
    const bad = new EventEmitter();
    bad.destroy = socket.destroy;
    receive(bad, route);
    bad.emit('data', Buffer.from('SC00'));
    assert.strictEqual(events.pop(), 'disconnected');

    const file = path.resolve('dist/test-video-' + process.pid);
    const video = new Video(file);
    try {
        const raster = msg.slice(4);
        const y = W * H;
        raster.fill(71, 0, y);
        for (let row = 0; row < H / 2; row++) {
            raster.fill(80, y + row * W, y + row * W + W / 2);
            raster.fill(210, y + row * W + W / 2, y + (row + 1) * W);
        }
        for (let i = 0; i < 4; i++) video.write(raster);
        const b = fs.readFileSync(file);
        assert.strictEqual(b.readUInt32LE(0), 0x4656474d);
        assert.strictEqual(b.readUInt32LE(16), 4);
        assert.strictEqual(b.readUInt32LE(20), 1);
        const base = 64 + SIZE;
        assert.strictEqual(b[base], 71);
        assert.strictEqual(b[base + y + y / 4 - 1], 80);
        assert.strictEqual(b[base + y + y / 4], 210);
        assert.strictEqual(b[base + SIZE - 1], 210);
    } finally { video.close(); }
}
const screenTest = require('./screens');
async function languageTest() {
    const { followDisplayLanguage } = require(path.join(appRoot, 'kit/hmi-language'));
    const i18n = require(path.join(appRoot, 'kit/i18n'));
    let notify;
    const changes = [];
    await followDisplayLanguage({
        async buildTypedProxy() {
            return {
                async init() {}, async waitUntilAvailable() {},
                currentDisplayLanguage: {
                    async subscribe(callback) { notify = callback; },
                    async getValue() { return 'CHINESISCH_SIMPLE'; },
                },
            };
        },
    }, { async refreshLanguage() { changes.push(i18n.getLanguage()); } }, { info() {}, warn: assert.fail });
    assert.strictEqual(i18n.t('Turn View Assist'), '转向辅助');
    assert.strictEqual(i18n.t('2 changes kept'), '2 项更改已保存');
    notify('DEUTSCH');
    notify('UNKNOWN');
    assert.strictEqual(i18n.t('2 changes kept'), '2 changes kept');
    assert.deepStrictEqual(changes, ['zh-CN', 'en']);

    const texts = path.join(appRoot, '../rhmiData/variantGroups/Common/texts');
    const english = require(path.join(texts, 'en_GB.json'));
    const chinese = require(path.join(texts, 'zh_CN.json'));
    assert.strictEqual(chinese.SID_TURN_VIEW_ASSIST_TITLE, '转向辅助');
    assert.strictEqual(english.SID_TURN_VIEW_ASSIST_TITLE, 'Turn View Assist');
    assert(!Object.keys(english).some(id => id.includes('CREDITS')));
    const catalog = require('../kit/runtime/locales/zh-CN.json');
    for (const key of Object.keys(english)) {
        if (english[key]) assert.strictEqual(chinese[key], catalog[english[key]], key);
    }
    for (const name of fs.readdirSync(texts)) {
        const expected = ['zh_CN.json', 'zh_yue_Hans_CN.json'].includes(name) ? chinese : english;
        assert.deepStrictEqual(require(path.join(texts, name)), expected, name);
    }
}

function packaging() {
    const repo = require('../mgu-repo.json'), spec = require('../apps/turn_view_assist/app.json');
    const tool = require('../tools/turn-view-assist-service/component.json');
    assert.strictEqual(spec.requires[tool.id], tool.version);
    assert.strictEqual(repo.tools[0].id, tool.id);
    assert.deepStrictEqual(Object.keys(tool.requires).sort(), ['cluster-render', 'idrive7-renderd']);
    assert(!/waze-on-cluster|Maps on cluster/i.test(JSON.stringify([repo, spec, tool])));
    const dir = repo.tools[0].path;
    const unit = fs.readFileSync(path.join(dir, 'turn-view-assist-decoder.service'), 'utf8');
    assert(unit.includes('ExecStart=/var/opt/turn-view-assist-service/current/turn-view-assist-decoder '));
    assert(tool.files.some((f) => f.path === 'turn-view-assist-decoder' && f.mode === '0755'));
    const elf = fs.readFileSync(path.join(dir, 'turn-view-assist-decoder'));
    assert.strictEqual(elf.readUInt32LE(0), 0x464c457f);
    assert.strictEqual(elf.readUInt16LE(18), 62);
    assert(!tool.files.some((f) => f.path.includes('.so')));
    for (const entry of tool.files.concat(tool.units)) assert(fs.existsSync(path.join(repo.tools[0].path, entry.path || entry.name)));
    const pkg = require(path.join(appRoot, '../package.json'));
    assert.strictEqual(pkg.author, 'ailbs');
    assert.strictEqual(pkg.license, 'MIT');
    assert.strictEqual(pkg.mguAppStartType, 'autostart');
    assert.deepStrictEqual(Object.keys(spec.texts), ['zh-CN']);
    assert.deepStrictEqual(Object.keys(repo.tools[0].texts), ['zh-CN']);
    assert.strictEqual(spec.texts['zh-CN'].title, '转向辅助');
    assert.strictEqual(repo.tools[0].texts['zh-CN'].title, '转向辅助视频服务');
    assert.strictEqual(fs.readFileSync(path.join(appRoot, 'app.js'), 'utf8'),
        fs.readFileSync('apps/turn_view_assist/main.js', 'utf8'));
    for (const file of ['LICENSE', 'NOTICE', 'kit/fonts/UFL-Ubuntu.txt', 'kit/fonts/OFL-NotoSansSC.txt']) {
        assert(fs.existsSync(path.join(appRoot, file)), file);
    }
    assert.deepStrictEqual(pkg.mguHmi, ['ID7']);
    const manifest = require(path.join(appRoot, '../manifest.json'));
    assert.deepStrictEqual(manifest.proxies['de.bmw.infotainment.video.cameraproxy.ICAM2Proxy'].methods,
        ['clientAttach', 'changeState', 'clientDetach']);
}
(async () => {
    await cameraTest();
    await sessionTest();
    await delayTest();
    frameTest();
    await require('./cluster')();
    await screenTest();
    await languageTest();
    packaging();
    console.log('OK: camera, session, frame routing, cluster map, MGVF, English and Simplified Chinese UI and Store manifests');
})().catch((e) => { console.error(e); process.exitCode = 1; });
