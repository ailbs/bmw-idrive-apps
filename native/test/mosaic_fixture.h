// SPDX-License-Identifier: GPL-3.0-or-later
#pragma once

#include <cstdint>
#include <vector>

// Synthetic ICAM2 user_data_unregistered NAL, without the Annex B start code.
inline std::vector<uint8_t> mosaicSei(uint8_t perspective) {
    return {0x06, 5, 20,
            0xb6, 0x2c, 0x66, 0x63, 0x35, 0x62, 0x42, 0x6c,
            0xfb, 0x62, 0x5e, 0xf1, 0x45, 0xd3, 0x41, 0x53,
            1, 51, 50, perspective, 0x80};
}
