'use strict';

// SC01: int32 LE request (0 = idle) from the bridge. Each response carries
// that request followed by one fixed-size Y + side-by-side U/V atlas.
const W = 1088, H = 408, SIZE = W * H * 3 / 2;

function receive(socket, route) {
    let hello = true, buf = Buffer.alloc(4), offset = 0;
    socket.on('data', (chunk) => {
        for (let i = 0; i < chunk.length;) {
            const n = chunk.copy(buf, offset, i);
            offset += n;
            i += n;
            if (offset !== buf.length) continue;
            if (hello) {
                if (buf.toString('latin1') !== 'SC01') return socket.destroy();
                hello = false;
                route.connect((request) => {
                    const word = Buffer.alloc(4);
                    word.writeInt32LE(request, 0);
                    socket.write(word);
                });
            } else {
                route.frame(buf.readInt32LE(0), buf.slice(4));
            }
            buf = Buffer.allocUnsafe(SIZE + 4);
            offset = 0;
        }
    });
    socket.on('close', () => route.disconnect());
}
module.exports = { W, H, SIZE, receive };
