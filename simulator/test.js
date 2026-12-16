'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { fork } = require('node:child_process');
const { once } = require('node:events');
const { mkdtempSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { setTimeout: wait } = require('node:timers/promises');

test('browser server and side-camera routing', { timeout: 25000 }, async t => {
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
    await expect('HL', 'left');
    const box = view.box;
    assert.deepEqual(box, { x: 132, y: 106, w: 787, h: 295 });
    await wait(300);
    turn('0');
    await wait(700);
    assert.equal(view.cmd, 'HL');
    await expect('0');
    turn('8');
    await expect('HL', 'right');
    assert.deepEqual(view.box, box);
    turn('6');
    await expect('0');
    set('centreCorner', 'topRight');
    turn('7');
    await expect('HR', 'left');
    assert(view.box.x > box.x);
    turn('R');
    await expect('0');
    turn('0');
    set('screen', 'cluster');
    turn('8');
    await expect('CR', 'right');
    assert.equal(view.box, null);
    turn('7');
    await expect('CL', 'left');
    set('enabled', false);
    await expect('0');
});
