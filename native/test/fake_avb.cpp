// SPDX-License-Identifier: GPL-3.0-or-later
// Synthetic RTP packets for the host process test. See upstream/test/fake_msdk.h.
#include <atomic>
#include <cassert>
#include <chrono>
#include <cstring>
#include <thread>
#include <vector>

namespace {
std::thread producer;
std::atomic<bool> running{false};
}
extern "C" {
struct IasAvbPacket {
    uint32_t size;
    void *data;
};
void *ias_avbbridge_create_receiver(const char *, const char *stream) {
    assert(std::strcmp(stream, "media_transport.avb_streaming.1") == 0);
    return &producer;
}
int ias_avbbridge_register_H264_cb(void *handle, void (*callback)(void *, const IasAvbPacket *, void *), void *user) {
    running = true;
    producer = std::thread([=] {
        uint8_t seq = 0, ts = 0;
        auto emit = [&](std::vector<uint8_t> nal, bool end) {
            std::vector<uint8_t> packet{0x80, uint8_t(end ? 0xe0 : 0x60), 0, ++seq, 0,0,0,ts, 0,0,0,1};
            packet.insert(packet.end(), nal.begin(), nal.end());
            IasAvbPacket input{uint32_t(packet.size()), packet.data()};
            callback(handle, &input, user);
        };
        while (running) {
            ++ts;
            emit({0x67,'1','2','8','0','x','4','8','0'}, false);
            emit({0x68,0x50}, false);
            emit({0x65,0x88,71,0x80}, true);
            std::this_thread::sleep_for(std::chrono::milliseconds(30));
        }
    });
    return 0;
}
void ias_avbbridge_destroy_receiver(void *) {
    running = false;
    producer.join();
}
}
