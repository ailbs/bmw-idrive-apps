'use strict';
const net = require('net');

// qrlog keeps 300 characters per message. Repeat the identity if a
// particularly noisy request needs a second line, never split a field.
function record(log, report) {
    if (report.length <= 300) return log.info(report);
    const fields = report.split(' ');
    const prefix = fields.slice(0, 3).join(' ');
    let line = prefix;
    for (const field of fields.slice(3)) {
        if (line.length + field.length + 1 > 300) {
            log.info(line);
            line = prefix;
        }
        line += ' ' + field;
    }
    log.info(line);
}

function observe(path, log) {
    let subscribed = false, closing = false;
    const socket = net.createConnection(path, () => {
        subscribed = true;
        socket.write('D\n');
    });
    let pending = '';
    socket.on('data', bytes => {
        const lines = (pending + bytes.toString('ascii')).split('\n');
        pending = lines.pop();
        for (const line of lines) record(log, line);
        if (pending.length > 768) socket.destroy();
    });
    socket.on('end', () => {
        if (!closing) log.warn('Fusion log disconnected');
    });
    socket.on('error', e => log.warn('Fusion log: ' + e.message));
    return () => {
        closing = true;
        if (!subscribed || socket.destroyed) return socket.destroy();
        // A read-only observer must never keep the app or the control lease
        // alive. Give the bridge a chance to flush the last numeric record.
        socket.unref();
        socket.setTimeout(350, () => socket.destroy());
    };
}

module.exports = { observe };
