// SPDX-License-Identifier: GPL-3.0-or-later
#pragma once

#include "video_profile.h"
#include <algorithm>
#include <cmath>
#include <cstdint>
#include <cstring>

namespace centre {
// Convert the decoder's side-by-side chroma rows directly into a reusable
// I420 buffer. Neither the source atlas nor an already visible slot is modified.
inline void convert(uint8_t *dst, const uint8_t *atlas, char side, double brightness) {
    using video::Width;
    using video::Height;
    constexpr int Y = Width * Height;
    constexpr int C = Width / 2;
    auto u = dst + Y;
    auto v = u + Y / 4;
    std::memcpy(dst, atlas, Y);
    for (int row = 0; row < Height / 2; ++row) {
        const auto src = atlas + Y + row * Width;
        std::memcpy(u + row * C, src, C);
        std::memcpy(v + row * C, src + C, C);
    }
    if (!side || brightness == 0) return;

    // Same 2x2 colour samples and positive-value rounding as warning.js.
    constexpr int last = sizeof Edge / sizeof *Edge - 1;
    for (int row = 0; row < Height / 2; ++row) {
        const auto profile = Edge[std::min({row, Height / 2 - 1 - row, last})];
        for (int d = 0; d < EdgeWidth; d += 2) {
            if (!profile[d]) continue;
            const int x = side == 'L' ? d : Width - 2 - d;
            const double alpha = brightness * (profile[d] / 255.0);
            const double green = profile[d + 1];
            const double luma = 62.75 + 0.6142 * green;
            const auto blend = [alpha](uint8_t &pixel, double target) {
                pixel = static_cast<uint8_t>(std::round(pixel + (target - pixel) * alpha));
            };
            auto y = dst + 2 * row * Width + x;
            blend(y[0], luma);
            blend(y[1], luma);
            blend(y[Width], luma);
            blend(y[Width + 1], luma);
            const int index = row * C + x / 2;
            blend(u[index], 103.65 - 0.3386 * green);
            blend(v[index], 239.88 - 0.3990 * green);
        }
    }
}
} // namespace centre
