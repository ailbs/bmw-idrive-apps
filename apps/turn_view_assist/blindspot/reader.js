'use strict';
const { Diag, replyTo } = require('../kit/diag');
const { lamps } = require('./decoder');
const BDC = 0x40, READ = 0x22, MIRRORS = [0xd3, 0x47];
const accept = replyTo(READ, MIRRORS);
const BUDGET = 250;

// One lazy diagnostic link per enabled session. Only the monitor can schedule a read.
class Reader {
    constructor(signals, log) {
        this.diag = new Diag(signals, log);
        this.diag.quiet = true;
    }
    async read(active) {
        const deadline = process.uptime() * 1000 + BUDGET;
        if (!this.start) {
            this.start = this.diag.init();
            let timer;
            try {
                await Promise.race([this.start, new Promise(resolve => { timer = setTimeout(resolve, BUDGET); })]);
            } finally { clearTimeout(timer); }
        }
        const remaining = deadline - process.uptime() * 1000;
        if (remaining <= 0 || !active() || !this.diag.available) return null;
        const reply = await this.diag.physical(BDC, READ, MIRRORS, BUDGET, accept, {
            maxRetries: 0, callTimeoutMs: 150, hardTimeoutMs: remaining, whenIdle: active,
        });
        if (!active() || process.uptime() * 1000 >= deadline) return null;
        if (reply && reply[0] === 0x7f && reply[2] === 0x21) return null; // busy, sample next tick
        if (reply && reply[0] === 0x7f) throw new Error('Mirror lamp read refused: ' + reply[2]);
        return lamps(reply);
    }
    async close() {
        if (!this.start) return;
        await this.start;
        await this.diag.close();
    }
}
module.exports = { Reader };
