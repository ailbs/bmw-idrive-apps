// SPDX-License-Identifier: GPL-3.0-or-later
#include "centre_pixels.h"
#include "display_command.h"
#include <cassert>
#include <cstdio>
#include <vector>

int main() {
    // Include the wrap and part of the second pulse.
    display::Lease lease;
    lease.renew({1, 0, 'L', '2', 0}, 0);
    for (int ms = 0; ms < 800; ++ms) {
        const double value = lease.brightness(ms * 1000);
        std::fwrite(&value, sizeof value, 1, stdout);
    }
    std::vector<uint8_t> atlas(video::FrameBytes);
    if (std::fread(atlas.data(), 1, atlas.size(), stdin) != atlas.size()) return 1;
    const auto original = atlas;
    std::vector<uint8_t> slot(video::FrameBytes + 2, 0x5a);
    for (int side; (side = std::getchar()) != EOF;) {
        double value;
        if (std::fread(&value, sizeof value, 1, stdin) != 1) return 1;
        centre::convert(slot.data() + 1, atlas.data(), static_cast<char>(side), value);
        assert(original == atlas);
        assert(slot.front() == 0x5a && slot.back() == 0x5a);
        std::fwrite(slot.data() + 1, 1, atlas.size(), stdout);
    }
}
