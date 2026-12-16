'use strict';

const assert = require('assert').strict;
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const on = [0x62, 0xd3, 0x47, 0, 1];
const off = [0x62, 0xd3, 0x47, 0, 0];

module.exports = async function diagnosticTiming(root) {
    const { Reader } = require(root + '/blindspot/reader');
    const { createMonitor } = require(root + '/blindspot');
    const log = { info() {}, warn() {} };
    const active = () => true;
    function setup(send) {
        let receive;
        const bus = {
            calls: 0,
            watch: async () => ({ shutdown() {} }),
            proxy: async () => ({ shutdown() {} }),
            on: async (proxy, name, fn) => { receive = fn; },
            onAvailable: async (proxy, fn) => fn(true),
            reply: bytes => receive({ udsResponse: [0,0,0,0,0,0,0x40,0,0,...bytes] }),
            call: async (proxy, name, params, ms, allowed) => {
                if (!allowed()) return 'BUSY';
                return send(bus, ++bus.calls);
            },
        };
        return bus;
    }
    async function lateReply() {
        const bus = setup((b, n) => {
            if (n === 1) setTimeout(() => b.reply(on), 350);
            else setTimeout(() => b.reply(off), 95);
            return 'NO_ERROR';
        });
        const reader = new Reader(bus, log);
        try {
            assert.equal(await reader.read(active), null);
            await wait(50);
            assert.equal(await reader.read(active), null, 'old lamp data must never reach the next poll');
            assert.equal(bus.calls, 1);
            await wait(100);
            assert.equal((await reader.read(active)).right.state, 'OFF');
            assert.equal(bus.calls, 2);
        } finally { await reader.close(); }
    }
    async function earlyReply() {
        const bus = setup(async (b, n) => {
            b.reply(on);
            await wait(5);
            return n === 1 ? 'BUSY' : 'NO_ERROR';
        });
        const reader = new Reader(bus, log);
        try {
            assert.equal(await reader.read(active), null, 'BUSY must override an early broadcast');
            assert.equal((await reader.read(active)).right.state, 'STEADY');
        } finally { await reader.close(); }
    }
    async function busyRecovery() {
        const bus = setup((b, n) => {
            b.reply(n === 1 ? [0x7f, 0x22, 0x21] : on);
            return 'NO_ERROR';
        });
        const changes = [];
        const monitor = createMonitor(bus, { warning: c => changes.push(c) }, log);
        try {
            monitor.select('right');
            await wait(80);
            assert.equal(bus.calls, 1);
            await wait(340);
            assert.deepEqual(changes, ['R1'], 'temporary ECU busy must recover on the next tick');
            assert.equal(bus.calls, 2);
        } finally { await monitor.close(); }
    }
    async function deadline() {
        let release;
        const gate = new Promise(resolve => { release = resolve; });
        const bus = setup(b => { b.reply(on); return gate; });
        const reader = new Reader(bus, log);
        try {
            const start = Date.now();
            const result = reader.read(active);
            assert.equal(await Promise.race([result, wait(440).then(() => 'blocked')]), null,
                'deadline must bound the send and reply together');
            assert(Date.now() - start >= 220);
            assert.equal(await reader.read(active), null);
            assert.equal(bus.calls, 1);
            release('NO_ERROR');
            await wait(10);
            assert.equal(await result, null);
            assert.equal(reader.diag.listenerCount('frame'), 0);
        } finally { release('NO_ERROR'); await reader.close(); }
    }
    async function pendingAndSwitch() {
        const bus = setup((b, n) => {
            b.reply(n === 1 ? [0x7f, 0x22, 0x78] : off);
            return 'REQUEST_PENDING';
        });
        const changes = [];
        const monitor = createMonitor(bus, { warning: c => changes.push(c) }, log);
        try {
            monitor.select('left');
            await wait(280);
            monitor.select('right');
            await wait(10);
            assert.equal(bus.calls, 1);
            bus.reply([0x62, 0xd3, 0x48, 0, 1]);
            bus.reply([0x7f, 0x22, 0x78]);
            await monitor.poll(monitor.session);
            assert.equal(bus.calls, 1);
            bus.reply(on);
            await monitor.poll(monitor.session);
            assert.equal(bus.calls, 2);
            assert(!changes.includes('R1'));
        } finally { await monitor.close(); }
    }
    async function isolationLimit() {
        const bus = setup((b, n) => {
            if (n > 1) b.reply(off);
            return 'NO_ERROR';
        });
        const reader = new Reader(bus, log);
        try {
            assert.equal(await reader.read(active), null);
            assert.equal(await reader.read(active), null);
            assert.equal(bus.calls, 1);
            // Advance only this link's isolation window, without sleeping ten seconds.
            reader.diag.drain.until = 0;
            assert.equal((await reader.read(active)).right.state, 'OFF');
        } finally { await reader.close(); }
    }
    async function refusal() {
        const bus = setup(b => { b.reply(on); return 'DENIED'; });
        const reader = new Reader(bus, log);
        try {
            await assert.rejects(reader.read(active), /refused/);
            assert.equal(reader.diag.listenerCount('frame'), 0);
        } finally { await reader.close(); }
    }
    async function shutdown() {
        const bus = setup(() => 'NO_ERROR');
        const reader = new Reader(bus, log);
        const read = reader.read(active);
        await wait(15);
        assert.equal(bus.calls, 1);
        assert.equal(await reader.read(active), null);
        assert.equal(bus.calls, 1);
        await reader.close();
        assert.equal(await read, null);
        for (const event of ['frame', 'closing', 'tasReject', 'tasError']) {
            assert.equal(reader.diag.listenerCount(event), 0);
        }
    }
    async function slowInit() {
        let release;
        const bus = setup(b => { b.reply(off); return 'NO_ERROR'; });
        bus.proxy = () => new Promise(resolve => { release = resolve; });
        const reader = new Reader(bus, log);
        try {
            assert.equal(await Promise.race([reader.read(active), wait(450).then(() => 'blocked')]), null);
            release({ shutdown() {} });
            await wait(10);
            assert.equal(bus.calls, 0);
            assert.equal((await reader.read(active)).right.state, 'OFF');
        } finally { release({ shutdown() {} }); await reader.close(); }
    }
    async function uncertainDispatch() {
        const bus = setup((b, n) => {
            if (n === 1) throw new Error('SDK call failed after dispatch');
            b.reply(off);
            return 'NO_ERROR';
        });
        const reader = new Reader(bus, log);
        try {
            await assert.rejects(reader.read(active), /SDK call failed/);
            assert.equal(await reader.read(active), null);
            assert.equal(bus.calls, 1);
            bus.reply(on);
            assert.equal((await reader.read(active)).right.state, 'OFF');
        } finally { await reader.close(); }
    }
    async function transportRejection() {
        const bus = setup(() => 'NO_ERROR');
        const reader = new Reader(bus, log);
        try {
            const read = reader.read(active);
            await wait(15);
            reader.diag.emit('tasReject', 49);
            assert.equal(await read, null);
            assert.equal(await reader.read(active), null);
            assert.equal(bus.calls, 1);
        } finally { await reader.close(); }
    }
    async function slowBusy() {
        let release;
        const bus = setup((b, n) => {
            if (n === 1) return new Promise(resolve => { release = resolve; });
            b.reply(on);
            return 'NO_ERROR';
        });
        const reader = new Reader(bus, log);
        try {
            assert.equal(await reader.read(active), null);
            release('BUSY');
            await wait(10);
            assert.equal((await reader.read(active)).right.state, 'STEADY');
        } finally { await reader.close(); }
    }
    const cases = [lateReply, earlyReply, busyRecovery, deadline, pendingAndSwitch,
        slowBusy, uncertainDispatch, transportRejection,
        isolationLimit, refusal, shutdown, slowInit];
    const results = await Promise.allSettled(cases.map(test => test()));
    const errors = results.flatMap((r, i) => r.status === 'rejected' ? [cases[i].name + ': ' + r.reason.message] : []);
    assert.equal(errors.length, 0, errors.join('\n'));
    console.log('OK: diagnostic timing and recovery (' + cases.length + ' cases)');
};
