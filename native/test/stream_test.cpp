// SPDX-License-Identifier: GPL-3.0-or-later
#include "stream.h"
#include "fake_msdk.h"
#include <cassert>
#include <cstdio>

int main() {
    using Bytes = std::vector<uint8_t>;
    Bytes frames;
    Stream stream("/dev/null", [&](const woc::VideoFrame &f) {
        assert(!f.corrupted && f.atlas && f.atlas->size() == 1088 * 408 * 3 / 2);
        frames.push_back(f.atlas->front());
    });
    std::string error;
    uint8_t seq = 0;
    auto picture = [&](int id, uint8_t value, bool key, int age = 0) {
        auto nal = [&](Bytes payload, bool end) {
            woc::PacketQueue::Packet p;
            p.source = id;
            p.waited_us = age;
            p.data = {0x80, uint8_t(end ? 0xe0 : 0x60), 0, ++seq, 0,0,0,value, 0,0,0,1};
            p.data.insert(p.data.end(), payload.begin(), payload.end());
            assert(stream.push(p, &error));
        };
        if (key) {
            nal({0x67,'1','2','8','0','x','4','8','0'}, false);
            nal({0x68,0x50}, false);
        }
        nal({uint8_t(key ? 0x65 : 0x41),uint8_t(key ? 0x88 : 0x98),value,0x80}, true);
    };
    fake_msdk::delay = 1;
    assert(stream.select(1, &error));
    picture(1, 31, true);
    picture(1, 32, false);
    assert(frames == Bytes{31});
    assert(stream.select(2, &error));
    picture(1, 33, true);  // delayed packet with old request ID
    picture(2, 34, false); // no reference pictures from the first request
    picture(2, 41, true);
    assert(frames == Bytes{31});
    picture(2, 42, false);
    assert((frames == Bytes{31,41})); // decoder did not flush buffered 32
    assert(stream.select(0, &error));
    picture(2, 43, true);
    fake_msdk::delay = 0;
    assert(stream.select(3, &error));
    picture(3, 35, true, 150000);
    picture(3, 36, true);
    picture(3, 36, false);
    assert((frames == Bytes{31,41,36,36}));
    // One SPS/PPS at turn onset. Promotion must preserve the reference chain.
    frames.clear();
    assert(stream.select(4, &error));
    picture(4, 31, true);
    for (int i = 32; i < 122; ++i) picture(4, i, false);
    assert(frames.size() == 91 && frames.back() == 121);
    assert(stream.select(5, &error));
    picture(4, 122, true);
    picture(5, 123, false);
    assert(!stream.hasSequenceHeader());
    picture(5, 124, true);
    assert(stream.hasSequenceHeader());
    assert(frames.size() == 92 && frames.back() == 124);
    puts("stream_test: ok");
}
