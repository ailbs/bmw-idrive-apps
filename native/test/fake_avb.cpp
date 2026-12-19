// SPDX-License-Identifier: GPL-3.0-or-later
// Synthetic RTP packets for the host process test. See upstream/test/fake_msdk.h.
#include "../upstream/test/fake_msdk.h"
#include <cstdlib>
#include <atomic>
#include <cassert>
#include <chrono>
#include <cstring>
#include <thread>
#include <poll.h>
#include <unistd.h>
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
    const bool delayed = std::getenv("TEST_DELAYED") != nullptr;
    fake_msdk::delay = delayed ? 2 : 0;
    fake_msdk::timestamps = !std::getenv("TEST_NO_TIMESTAMP");
    running = true;
    producer = std::thread([=] {
        uint8_t seq = 0, ts = 0;
        auto emit = [&](std::vector<uint8_t> nal, bool end) {
            std::vector<uint8_t> packet{0x80, uint8_t(end ? 0xe0 : 0x60), 0, ++seq, 0,0,0,ts, 0,0,0,1};
            packet.insert(packet.end(), nal.begin(), nal.end());
            IasAvbPacket input{uint32_t(packet.size()), packet.data()};
            callback(handle, &input, user);
        };
        // A high bit changes the image without starting a fresh sequence.
        uint8_t value = 0;
        while (running) {
            ++ts;
            pollfd input{STDIN_FILENO, POLLIN, 0};
            if (poll(&input, 1, 0) > 0 && (input.revents & POLLIN)) {
                if (read(STDIN_FILENO, &value, 1) != 1) return;
                if (value & 0x80) {
                    value &= 0x7f;
                    emit({0x41,0x98,value,0x80}, true);
                } else {
                    emit({0x67,'1','2','8','0','x','4','8','0'}, false);
                    emit({0x68,0x50}, false);
                    emit({0x65,0x88,value,0x80}, true);
                }
            } else if (value) {
                emit({0x41,0x98,value,0x80}, true);
            }
            std::this_thread::sleep_for(std::chrono::milliseconds(delayed ? 90 : 30));
        }
    });
    return 0;
}
void ias_avbbridge_destroy_receiver(void *) {
    running = false;
    producer.join();
}
}

// The host harness holds a decoded picture in flight while it sends a
// control command on the real bridge socket. Only the decoder thread waits.
void test_pause() {
    if (!std::getenv("TEST_PAUSE")) return;
    pollfd gate{3, POLLIN, 0};
    if (poll(&gate, 1, 0) <= 0) return;
    char c;
    if (read(3, &c, 1) != 1 || c != 'P' || write(3, "P", 1) != 1 ||
        read(3, &c, 1) != 1 || c != 'R') std::abort();
}
