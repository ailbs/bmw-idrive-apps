// SPDX-License-Identifier: GPL-3.0-or-later
#include "cluster_pixels.h"
#include <cassert>
#include <cstdio>
#include <cstring>
#include <vector>

int main() {
    std::vector<uint8_t> source(video::FrameBytes);
    if (std::fread(source.data(), 1, source.size(), stdin) != source.size()) return 1;
    std::vector<uint8_t> frame(source.size() + 2, 0x5a);
    cluster::Warning warning;
    for (int side; (side = std::getchar()) != EOF;) {
        double sx, brightness;
        if (std::fread(&sx, sizeof sx, 1, stdin) != 1 ||
            std::fread(&brightness, sizeof brightness, 1, stdin) != 1) return 1;
        std::memcpy(frame.data() + 1, source.data(), source.size());
        warning.configure(side == 'L', sx);
        if (brightness == 0) warning.apply(nullptr, 0); // The dark phase must skip pixel access.
        warning.apply(frame.data() + 1, brightness);
        assert(frame.front() == 0x5a && frame.back() == 0x5a);
        if (std::fwrite(frame.data() + 1, 1, source.size(), stdout) != source.size()) return 1;
    }
}
