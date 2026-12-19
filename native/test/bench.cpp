// SPDX-License-Identifier: GPL-3.0-or-later
// Host-only post-decode workload. Node supplies one end of a Unix socket pair.
#include "centre_ring.h"
#include "display_command.h"
#include <chrono>
#include <cstdio>
#include <cstdlib>
#include <ctime>
#include <sys/socket.h>
#include <thread>
#include <vector>

static bool sendAll(const void *p, size_t left) {
    auto ptr = static_cast<const uint8_t *>(p);
    while (left) {
        ssize_t n = send(3, ptr, left, 0);
        if (n <= 0) return false;
        ptr += n;
        left -= n;
    }
    return true;
}

int main(int argc, char **argv) {
    if (argc != 4) return 2;
    const char side = std::atoi(argv[1]) ? 'L' : 0;
    const int frames = std::atoi(argv[2]);
    centre::Ring ring;
    if (!ring.open(argv[3])) { perror("ring"); return 1; }
    std::vector<uint8_t> atlas(video::FrameBytes);
    for (size_t j = 0; j < atlas.size(); ++j) atlas[j] = (j * 197) ^ (j >> 7);

    const uint32_t header = display::Centre | 1;
    if (!sendAll("SC04", 4)) return 1;
    const auto start = std::chrono::steady_clock::now();
    const auto cpu = std::clock();
    for (int i = 0; i < frames; ++i) {
        std::this_thread::sleep_until(start + std::chrono::microseconds(i * 1000000LL / 30));
        atlas[video::Width / 2] = i + 1;
        if (!ring.publish(atlas.data(), side, 1)) return 1;
        if (!sendAll(&header, sizeof header)) return 1;
    }
    std::printf("%.3f\n", 1e6 * (std::clock() - cpu) / CLOCKS_PER_SEC / frames);
}
