// SPDX-License-Identifier: GPL-3.0-or-later
#pragma once

#include "video_profile.h"
#include <cmath>
#include <cstdint>
#include <vector>

namespace cluster {
class Warning {
public:
    // Match the map's centred crop on the atlas's even chroma grid.
    void configure(bool left, double sx) {
        left_ = left;
        const double span = video::Width / sx;
        const int crop = 2 * static_cast<int>(std::floor((video::Width - span) / 4));
        edge_ = left ? crop : video::Width - crop;
        const int cells = static_cast<int>(std::round(span * (sx > 1 ? CroppedWidthRatio : WidthRatio)));
        if (cells == static_cast<int>(columns_.size())) return;
        columns_.resize(cells);
        for (int col = Core / 2; col < cells; ++col) {
            const double d = double(2 * col - Core) / (2 * cells - Core);
            columns_[col] = static_cast<uint8_t>(std::round(255 * HaloOpacity * ((1 - d) * (1 - d))));
        }
    }

    // The decoder gives us its writable atlas, with U and V side by side.
    void apply(uint8_t *atlas, double brightness) const {
        if (brightness == 0) return;
        constexpr int W = video::Width, H = video::Height;
        for (int row = 0; row < H / 2; ++row) {
            if (!Rows[row]) continue;
            const double strength = Rows[row] / (255.0 * 255);
            for (int col = 0; col < static_cast<int>(columns_.size()); ++col) {
                const int x = left_ ? edge_ + 2 * col : edge_ - 2 * col - 2;
                const double alpha = brightness * (col < Core / 2
                    ? Rim[row * (Core / 2) + col] / 255.0 : columns_[col] * strength);
                const auto blend = [alpha](uint8_t &pixel, int target) {
                    pixel = static_cast<uint8_t>(std::round(pixel + (target - pixel) * alpha));
                };
                auto y = atlas + 2 * row * W + x;
                auto u = atlas + W * H + row * W + x / 2;
                blend(y[0], 188);
                blend(y[1], 188);
                blend(y[W], 188);
                blend(y[W + 1], 188);
                blend(u[0], 33);
                blend(u[W / 2], 165);
            }
        }
    }

private:
    bool left_ = false;
    int edge_ = 0;
    std::vector<uint8_t> columns_;
};
} // namespace cluster
