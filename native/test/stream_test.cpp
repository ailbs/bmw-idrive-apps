// SPDX-License-Identifier: GPL-3.0-or-later
#include "stream.h"
#include "fake_msdk.h"
#include <cassert>
#include <cstdio>

using Bytes = std::vector<uint8_t>;

static void strict_stream() {
    fake_msdk::delay = 0;
    fake_msdk::calls.clear();
    std::string error;
    Bytes frames;
    Stream stream("/dev/null", [&](const woc::VideoFrame &f) {
        assert(!f.corrupted && f.atlas);
        frames.push_back(f.atlas->front());
    });
    int64_t arrival = 0;
    uint32_t timestamp = 0;
    stream.onUnit([&](uint32_t, const uint8_t *, size_t) {
        arrival = stream.arrived();
        timestamp = stream.timestamp();
    });
    // Make the first fragment after the key picture and its dependent
    // picture cross both RTP counters.
    uint16_t seq = 65518;
    uint32_t tick = 0xfffffffdu;
    uint8_t source = 1;
    int64_t now = 10000;
    auto send = [&](Bytes payload, bool marker = false, bool repeat = false) {
        woc::PacketQueue::Packet packet;
        packet.source = 6;
        packet.arrived_us = now++;
        ++seq;
        packet.data = {0x80, uint8_t(marker ? 0xe0 : 0x60), uint8_t(seq >> 8), uint8_t(seq),
                       uint8_t(tick >> 24), uint8_t(tick >> 16), uint8_t(tick >> 8), uint8_t(tick),
                       0,0,0,source};
        packet.data.insert(packet.data.end(), payload.begin(), payload.end());
        assert(stream.push(packet, &error));
        if (repeat) {
            packet.arrived_us = now++;
            assert(stream.push(packet, &error));
        }
        return packet;
    };
    const Bytes slice{0x41,0x98,81,0x80}, sei{0x06,1,1,0x40,0x80};
    auto key = [&] {
        ++tick;
        send({0x67,'1','2','8','0','x','4','8','0'});
        send({0x68,0x50});
        send({0x65,0x88,71,0x80}, true);
        assert(stream.ssrc() == source);
        assert(frames == Bytes{71});
        frames.clear();
        ++tick;
    };

    // Before SPS, neither dependent frames nor a train of orphan FU-A
    // fragments should consume or reopen a hardware session.
    assert(stream.select(6, &error, true));
    send(slice, true);
    for (int i = 0; i < 12; ++i) send({0x5c,1,81});
    assert(!stream.hasSequenceHeader());
    key();
    assert(fake_msdk::count("session") == 1);

    // No further SPS. A duplicate marker must not reopen the decoder or
    // timestamp the next frame. A duplicate fragment must not break an FU.
    auto old = send(slice, true, true);
    ++tick;
    const int64_t fresh = now;
    send({0x5c,0x81,0x98}, false, true);
    assert(seq == 0 && tick == 0);
    old.arrived_us = now++;
    assert(stream.push(old, &error)); // seq=65535, ts=0xffffffff after 0/0
    send({0x5c,0x41,82,0x80}, true);
    assert((frames == Bytes{81,82}));
    assert(arrival == fresh && timestamp == tick);
    assert(fake_msdk::count("session") == 1);
    frames.clear();
    ++tick;

    // The next timestamp finishes an unmarked picture and begins another
    // on its first FU-A fragment. Keep both original receive times.
    const int64_t first = now;
    send(slice);
    ++tick;
    const int64_t fragment = now;
    send({0x5c,0x81,0x98});
    assert(arrival == first && timestamp + 1 == tick);
    send({0x5c,0x41,82,0x80}, true);
    assert(arrival == fragment && timestamp == tick);
    assert((frames == Bytes{81,82}));
    frames.clear();

    // Repeating an earlier packet within one picture must not tear down
    // the reference chain or split a live access unit.
    ++tick;
    old = send(sei);
    send({0x09,0x10});
    old.arrived_us = now++;
    assert(stream.push(old, &error));
    send(slice, true);
    assert(frames == Bytes{81} && fake_msdk::count("session") == 1);
    frames.clear();

    // Neither an orphaned SEI nor a trailing SEI belongs to the next slice.
    ++tick;
    send(sei);
    ++tick;
    send(slice, true);
    assert(!stream.hasSequenceHeader());
    key();
    send(slice);
    send(sei);
    ++tick;
    send(slice, true);
    assert(!stream.hasSequenceHeader());
    key();

    // A malformed last member must suppress the valid leading slice too.
    send({0x78,0,4,0x41,0x98,84,0x80,0,3,0x06}, true);
    key();
    send({0x78,0,2,0x09,0x10,0,4,0x41,0x98,85,0x80}, true);
    assert(frames == Bytes{85});
    frames.clear();

    // Drop reference pictures on a source change or sequence gap. Once
    // reset, further missing FU starts need only reset the RTP assembler.
    ++source;
    send(slice, true);
    assert(!stream.hasSequenceHeader());
    key();
    const int sessions = fake_msdk::count("session");
    ++seq;
    send(slice, true);
    for (int i = 0; i < 12; ++i) send({0x5c,1,81});
    key();
    assert(fake_msdk::count("session") == sessions + 1);

    // A gap can be followed immediately by a complete SPS/PPS/IDR.
    // Discard the old unmarked slice but keep this first recovery point.
    send(slice);
    ++seq;
    key();
    send(slice, true);
    assert(frames == Bytes{81});
    frames.clear();
    // The SPS itself may start as a fragment after a gap.
    ++seq;
    ++tick;
    const int64_t restart = now;
    send({0x7c,0x87,'1','2','8','0'});
    send({0x7c,0x47,'x','4','8','0'});
    send({0x68,0x50});
    send({0x65,0x88,76,0x80}, true);
    assert(frames == Bytes{76} && arrival == restart && timestamp == tick);
    assert(stream.stats().sawSps && stream.stats().gaps >= 3 && stream.stats().bad);
    woc::PacketQueue::Packet expired;
    expired.source = 6;
    expired.dropped = 7;
    expired.waited_us = 120001;
    assert(stream.push(expired, &error));
    assert(stream.stats().queuedOut == 1 && stream.stats().overflow == 7);
    assert(stream.select(7, &error, true));
    assert(!stream.stats().queuedOut && !stream.stats().overflow && !stream.stats().sawSps);
}

int main() {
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
    assert(stream.select(0, &error));
    strict_stream();
    puts("stream_test: ok");
}
