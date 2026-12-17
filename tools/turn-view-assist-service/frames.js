'use strict';

// SC02: int32 LE request (0 = idle) from the bridge. Each response carries
// a negative prepare acknowledgement or a positive ID and one Y/U/V atlas.
const W = 1088, H = 408, SIZE = W * H * 3 / 2;

function receive(socket, route) {
    const header = Buffer.alloc(4);
    let hello = true, buf = header, offset = 0, request;
    socket.on('data', (chunk) => {
        for (let i = 0; i < chunk.length;) {
            const n = chunk.copy(buf, offset, i);
            offset += n;
            i += n;
            if (offset !== buf.length) continue;
            if (hello) {
                if (buf.toString('latin1') !== 'SC02') return socket.destroy();
                hello = false;
                route.connect((request) => {
                    const word = Buffer.alloc(4);
                    word.writeInt32LE(request, 0);
                    socket.write(word);
                });
            } else if (buf === header) {
                request = header.readInt32LE(0);
                if (request < 0) route.prepared(-request);
                else if (request > 0) buf = Buffer.allocUnsafe(SIZE);
                else return socket.destroy();
            } else {
                route.frame(request, buf);
                buf = header;
            }
            offset = 0;
        }
    });
    socket.on('close', () => route.disconnect());
}
module.exports = { W, H, SIZE, receive };
