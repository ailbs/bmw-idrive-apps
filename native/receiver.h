// SPDX-License-Identifier: GPL-3.0-or-later
#pragma once

#include "avb_source.h"
#include "packet_queue.h"
#include <atomic>
#include <functional>
#include <mutex>
#include <string>
#include <thread>
#include <vector>

// The worker owns MSDK and RTP assembly. A closed capture reports its
// counters separately, never through the replaceable picture slot.
class Receiver {
public:
    struct Picture {
        int32_t id = 0;
        int64_t arrived = 0;
        std::vector<uint8_t> pixels;
    };

    ~Receiver();
    using Report = std::function<void(const std::string &)>;
    bool start(const char *bus, const char *device, Report report);
    void select(int32_t id, int32_t fusion);
    int readyFd() const { return ready_[0]; }
    bool take(Picture &out);

private:
    void decode(const char *device, std::string &error, const Report &report);
    void post(int32_t id, int64_t arrived, std::vector<uint8_t> *pixels);

    woc::PacketQueue queue_{1024, 2u << 20};
    // One atomic selection so a new ID can never use the previous camera.
    struct Selection { int32_t id, fusion; };
    std::atomic<Selection> wanted_{{0, 0}};
    std::atomic<int32_t> capture_{0};
    woc::AvbSource avb_;
    std::thread worker_;
    int ready_[2] = {-1, -1};
    std::mutex mutex_;
    Picture latest_;
};
