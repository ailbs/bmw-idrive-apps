// SPDX-License-Identifier: GPL-3.0-or-later
#pragma once

#include "avb_source.h"
#include "packet_queue.h"
#include <atomic>
#include <mutex>
#include <string>
#include <thread>
#include <vector>

// The worker alone owns MSDK and the RTP assembler. Its only output is a
// preparation acknowledgement or the newest decoded picture for a request.
class Receiver {
public:
    struct Picture {
        int32_t id = 0;
        int64_t arrived = 0;
        std::vector<uint8_t> pixels;
    };

    ~Receiver();
    bool start(const char *bus, const char *device);
    void select(int32_t id);
    int readyFd() const { return ready_[0]; }
    bool take(Picture &out);

private:
    void decode(const char *device, std::string &error);
    void post(int32_t id, int64_t arrived, std::vector<uint8_t> *pixels);

    woc::PacketQueue queue_{1024, 2u << 20};
    std::atomic<int32_t> wanted_{0}, capture_{0};
    woc::AvbSource avb_;
    std::thread worker_;
    int ready_[2] = {-1, -1};
    std::mutex mutex_;
    Picture latest_;
};
