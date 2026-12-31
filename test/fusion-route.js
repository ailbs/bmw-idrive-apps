'use strict';
const assert = require('assert');
const EventEmitter = require('events');
const { Route, control } = require('../tools/turn-view-assist-service/bridge');
const { receive, CENTRE } = require('../tools/turn-view-assist-service/frames');

module.exports = function fusionRoute() {
    let now = 0;
    const commands = [], replies = [], visible = [];
    const route = new Route(command => ({
        visible: true, frame() { visible.push(command); }, close() {},
    }), () => now);
    const feed = new EventEmitter(), app = new EventEmitter();
    feed.write = word => commands.push(word);
    app.write = code => replies.push(code);
    control(app, route);
    const send = word => app.emit('data', word + '\n');
    const reply = id => {
        const msg = Buffer.alloc(4);
        msg.writeInt32LE(id);
        feed.emit('data', msg);
    };
    function connect() {
        receive(feed, route, {
            select(request) { this.request = request; this.file = request ? 'video' : null; },
            close() {},
        });
        feed.emit('data', Buffer.from('SC05'));
    }
    function check(id, side, lamp = '') {
        const word = commands.shift();
        assert.strictEqual(word.length, 16);
        assert.strictEqual(word.readInt32LE(0), id);
        assert.strictEqual(word.readInt32LE(12), side ? side.charCodeAt(0) : 0);
        assert.strictEqual(word.toString('ascii', 8, 10), lamp || '\0\0');
        return word;
    }

    const old = new EventEmitter();
    old.destroy = () => { old.destroyed = true; };
    receive(old, route);
    old.emit('data', Buffer.from('SC04'));
    assert(old.destroyed && !route.ready);
    connect();
    send('PLF');
    check(-1, 'L');
    reply(-1);
    assert.deepStrictEqual(replies, ['P']);
    app.emit('data', 'HR2FLL1');
    assert.strictEqual(commands.length, 0);
    app.emit('data', '\n');
    assert.strictEqual(check(1, 'L', 'L1').readUInt32LE(4), process.pid);
    now += 119;
    reply(CENTRE + 1);
    assert(!route.screen);
    now++;
    reply(CENTRE + 1);
    assert.deepStrictEqual(visible, ['HR2']);
    send('HR2FL');
    check(1, 'L'); // Same camera and file without an active warning.
    assert.strictEqual(replies.pop(), 'V');
    send('CLFL');
    check(2, 'L');
    now += 120;
    reply(CENTRE + 1);
    reply(2);
    assert.deepStrictEqual(visible, ['HR2', 'CL']);
    send('PRF');
    check(-3, 'R');
    reply(-3);
    send('CRFRR2');
    check(3, 'R', 'R2');
    now += 120;
    reply(2);
    reply(3);
    assert.deepStrictEqual(visible, ['HR2', 'CL', 'CR']);

    now += 700;
    send('CRFR'); // A late heartbeat must not renew an expired grant.
    check(0);
    assert.strictEqual(replies.pop(), 'W');
    send('PLF');
    check(-4, 'L');
    send('HL1FL'); // No preparation acknowledgement.
    check(0);
    assert.strictEqual(replies.pop(), 'W');
    for (const [prepare, show] of [['PLF', 'HL1FR'], ['PRF', 'HL1'], ['PR', 'HL1FR']]) {
        send(prepare);
        check(-route.request, prepare[2] && prepare[1]);
        reply(-route.request);
        send(show);
        check(0);
        assert.strictEqual(replies.pop(), 'W');
    }
    send('PRF');
    check(-8, 'R');
    reply(-8);
    send('HL1FR');
    check(8, 'R');
    feed.emit('close');
    feed.removeAllListeners();
    connect();
    send('HL1FR');
    assert.strictEqual(replies.pop(), 'W');
    assert.deepStrictEqual(commands, []);
    send('PLF');
    check(-9, 'L');
    reply(-9);
    now += 700;
    send('PLF'); // Even another preparation must renew its expired request.
    check(-10, 'L');
    reply(-9);
    assert(!route.armed);
    reply(-10);
    send('CLFL');
    check(10, 'L');
    now += 120;
    reply(10);
    route.screen.problem = 'unavailable';
    feed.emit('close');
    feed.removeAllListeners();
    connect();
    send('CLFL');
    assert.strictEqual(replies.pop(), 'E');
    send('HR3FL');
    assert.strictEqual(replies.pop(), 'W');
    check(0);
    assert.deepStrictEqual(commands, []);

    // The in-process API and socket renew the same full request. A renderer
    // reopening after a stall must still see only the corner and size.
    assert.strictEqual(route.select('PRF'), 'R');
    check(-11, 'R');
    reply(-11);
    assert.strictEqual(route.select('HL3FR', 'R1'), 'R');
    check(11, 'R', 'R1');
    now += 120;
    reply(CENTRE + 11);
    assert.strictEqual(visible.at(-1), 'HL3');
    now += 351;
    route.expire();
    assert(!route.screen);
    send('HL3FRR2');
    check(11, 'R', 'R2');
    now += 120;
    reply(CENTRE + 11);
    assert.strictEqual(visible.at(-1), 'HL3');
    assert.strictEqual(route.command, 'HL3FR');

    for (const word of ['0FL', '0R1', 'PLFL1', 'PRFR', 'HR3F', 'HR3FX', 'CLFR', 'HL2FLR1', 'HL2FLL11']) {
        const bad = new EventEmitter();
        bad.destroy = () => { bad.destroyed = true; };
        control(bad, route);
        bad.emit('data', word + '\n');
        assert(bad.destroyed, word);
        assert.strictEqual(route.command, 'HL3FR');
    }
    assert.deepStrictEqual(commands, []);
};
