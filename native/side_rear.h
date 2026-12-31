// SPDX-License-Identifier: GPL-3.0-or-later
#pragma once
#include "side_rear_seam.h"
#include "side_rear_registration.h"

namespace fusion {
// A single direction belongs to a single capture. Work in the decoder's
// planar YUV atlas. No RGB intermediate, extra decoder or frame queue.
class Projection {
    using Mesh = lens::Mesh;
    using Line = Mesh::Line;
    static constexpr int W = video::Width, H = video::Height;
    const bool left_;
    Mesh rear_, side_;
    Registration registration_;
    Seam seam_;

    // Keep edges sharp over a narrow transition while distributing the
    // low-frequency exposure change over a wider band.
    template<int Scale>
    void plane(const uint8_t *back, const uint8_t *mirror, uint8_t *out) const {
        constexpr int width = W/Scale, radius = 16/Scale, edge = 4/Scale;
        const int step = left_ ? -1 : 1;
        for (int y = 0; y < H/Scale; ++y) {
            const Line a(rear_, y, Scale), b(side_, y, Scale);
            const int cut = seam_.cut(y*Scale) / Scale;
            auto p = out + y*W + (left_ ? width-1 : 0);
            for (int i = 0; i < cut-radius; ++i) p[i*step] = uint8_t(a.read<Scale>(back, i));
            int delta = 0;
            for (int i = cut-edge; i < cut+edge; ++i) delta += b.read<Scale>(mirror, i) - a.read<Scale>(back, i);
            delta /= 2*edge;
            for (int i = cut-radius; i < cut+radius; ++i) {
                const int t = std::max(0, std::min(2*edge, i-cut+edge));
                const int high = (2*edge-t)*a.read<Scale>(back, i) + t*b.read<Scale>(mirror, i);
                const int low = delta * (i-cut+radius - (radius/edge)*t);
                const int value = ((radius/edge)*high + low + radius) / (2*radius);
                p[i*step] = uint8_t(std::max(0,std::min(255, value)));
            }
            for (int i = cut+radius; i < width; ++i) p[i*step] = uint8_t(b.read<Scale>(mirror, i));
            if (Scale == 1) {
                const int level = seam_.level(y);
                for (int dx = -160; dx < 160; ++dx) {
                    const int d = std::abs(dx);
                    const int adjust = level * std::min(160-d,d*10) / 320;
                    auto &px = p[(cut+dx)*step];
                    px = uint8_t(std::max(0,std::min(255,px + (dx < 0 ? -adjust : adjust))));
                }
            }
        }
    }

public:
    explicit Projection(bool left)
        : left_(left), rear_(left, true), side_(left, false), seam_(left) {}
    // A gap breaks observations, not an already confirmed correction.
    void reset() {
        registration_.discardPending();
        seam_.reset();
    }
    void render(const uint8_t *frontRear, const uint8_t *leftRight, uint8_t *dst) {
        const auto rear = frontRear + W/2;
        const auto side = leftRight + (left_ ? 0 : W/2);
        if (registration_.update(rear_, side_, left_, rear, side))
            seam_.bounds(rear_, side_, registration_.wideFraction());
        seam_.update(rear_, side_, rear, side);
        plane<1>(rear, side, dst);
        for (int offset : {W*H, W*H + W/2})
            plane<2>(frontRear+offset+W/4, leftRight+offset+(left_ ? 0 : W/4), dst+offset);
    }
};
} // namespace fusion
