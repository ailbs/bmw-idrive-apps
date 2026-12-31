'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { fork } = require('node:child_process');
const { once } = require('node:events');
const { mkdtempSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { setTimeout: wait } = require('node:timers/promises');
const { W, H } = require('../tools/turn-view-assist-service/frames');

test('browser server and side-rear preview routing', { timeout: 25000 }, async t => {
    const dir = mkdtempSync(join(tmpdir(), 'tva-sim-'));
    const host = fork(join(__dirname, 'kit/tools/emu.js'), ['turn_view_assist', '--port', '0'], {
        env: { ...process.env, TVA_SIM_DIR: dir },
    });
    t.after(async () => {
        if (host.exitCode === null && !host.signalCode) {
            const exit = once(host, 'exit');
            host.kill();
            await exit;
        }
        rmSync(dir, { recursive: true, force: true });
    });
    const [{ port }] = await once(host, 'message', { signal: AbortSignal.timeout(5000) });
    const base = '127.0.0.1:' + port;
    for (const path of ['/', '/emu-app.js', '/side-view.js', '/gfx/mgu-gfx-wasm.wasm']) {
        const response = await fetch('http://' + base + path);
        assert.equal(response.status, 200, path);
        if (path.endsWith('.wasm')) assert(WebAssembly.validate(await response.arrayBuffer()));
    }
    const ws = new WebSocket('ws://' + base + '/ws');
    t.after(() => ws.close());
    let running = false, view;
    ws.onmessage = ({ data }) => {
        if (typeof data !== 'string') return;
        const m = JSON.parse(data);
        if (m.t === 'status') running = m.s === 'running';
        if (m.t === 'tvaview') view = m;
    };
    async function until(predicate, message) {
        for (let i = 0; i < 150; i++) {
            if (predicate()) return;
            await wait(30);
        }
        assert.fail(message + ': ' + JSON.stringify(view));
    }
    const send = message => ws.send(JSON.stringify(message));
    const turn = value => send({ t: 'turn', value });
    const set = (k, v) => send({ t: 'set', k, v });
    const expect = (cmd, side) => until(() => view && view.cmd === cmd && view.side === side, cmd);
    await until(() => running, 'app startup');
    turn('7');
    await expect('HL3', 'left');
    assert.deepEqual([view.width, view.height], [W, H]);
    const box = view.box;
    assert.deepEqual(box, { x: 132, y: 106, w: 1503, h: 564, radius: 564 / 12 });
    const lamp = (side, value) => send({ t: 'lamp', side, value });
    lamp('right', 1);
    lamp('left', 1);
    await wait(400);
    assert.equal(view.edge, null); // opt-in
    set('blindSpot', true);
    await until(() => view.edge && view.edge.left, 'left warning');
    assert(view.edge.profile.length);
    assert.equal(view.brightness, 1);
    lamp('left', 0);
    await until(() => !view.edge, 'opposite side ignored');
    assert.equal(view.brightness, 0);
    lamp('left', 1);
    await until(() => view.edge && view.edge.left, 'left restored');
    turn('0');
    await wait(700);
    assert.equal(view.cmd, 'HL3');
    assert(view.edge.left);
    await expect('0');
    turn('8');
    await expect('HL3', 'right');
    assert.deepEqual(view.box, box);
    await until(() => view.edge && !view.edge.left, 'right warning at fixed left corner');
    lamp('right', 13);
    await until(() => !view.edge, 'fault');
    lamp('right', 1);
    await until(() => view.edge && !view.edge.left, 'recovered');
    lamp('right', 255);
    await until(() => !view.edge, 'invalid input');
    assert.equal(view.cmd, 'HL3');
    turn('7');
    await expect('HL3', 'left');
    assert.deepEqual(view.box, box, 'changing direction keeps the same centre window');
    turn('6');
    await expect('0');
    set('centreCorner', 'topRight');
    turn('7');
    await expect('HR3', 'left');
    assert(view.box.x > box.x);
    turn('R');
    await expect('0');
    turn('0');
    set('screen', 'cluster');
    turn('8');
    await expect('CR', 'right');
    assert.deepEqual([view.width, view.height], [W, H]);
    assert.equal(view.box, null);
    lamp('right', 2);
    await until(() => view.edge && !view.edge.left, 'cluster flash');
    assert(!view.edge.profile);
    await until(() => view.brightness > 0 && view.brightness < 1, 'smooth transition');
    await until(() => !view.edge, 'flash off');
    assert.equal(view.brightness, 0);
    await until(() => view.edge && !view.edge.left, 'flash on');
    set('blindSpot', false);
    await until(() => !view.edge, 'disabled');
    await wait(500);
    assert.equal(view.cmd, 'CR');
    assert.equal(view.edge, null);
    turn('7');
    await expect('CL', 'left');
    set('blindSpot', true);
    await until(() => view.edge && view.edge.left, 'warning before shutdown');
    set('enabled', false);
    await expect('0');
    turn('0');
    await wait(350);
    set('enabled', true);
    await wait(450);
    assert.equal(view.cmd, '0');
    lamp('right', 1);
    turn('8');
    await expect('CR', 'right');
    await until(() => view.edge && !view.edge.left, 'warning restored after re-enable');
    set('enabled', false);
    await expect('0');
});
