'use strict';
const { decode } = require('./decoder');
const PERIOD = 300;

// The token belongs to one visible side. A result cannot survive a switch or a new view.
class Monitor {
    constructor(reader, publish, log) {
        this.reader = reader;
        this.publish = publish;
        this.log = log;
        this.current = decode();
        this.session = null;
    }
    select(side) {
        if (side === (this.session && this.session.side)) return;
        clearInterval(this.timer);
        this.session = null;
        this.update(decode());
        if (!side) return;
        const session = this.session = { side };
        this.timer = setInterval(() => this.poll(session), PERIOD);
        this.poll(session);
    }
    update(next) {
        clearTimeout(this.stale);
        if (next.state !== 'UNKNOWN') this.stale = setTimeout(() => this.update(decode()), 2 * PERIOD);
        const old = this.current;
        this.current = next;
        if (old.state !== next.state || old.level !== next.level) {
            this.publish(this.session && this.session.side, next);
        }
    }
    async poll(session) {
        if (this.busy || session !== this.session) return;
        this.busy = true;
        const active = () => session === this.session;
        try {
            const result = await this.reader.read(active);
            if (active()) this.update(result ? result[session.side] : decode());
        } catch (e) {
            if (!active()) return;
            clearInterval(this.timer);
            this.update(decode());
            this.log.warn('Blind spot unavailable for this view: ' + e.message);
        } finally {
            this.busy = false;
        }
    }
    close() {
        this.select(null);
        return this.reader.close();
    }
}
module.exports = { Monitor, PERIOD };
