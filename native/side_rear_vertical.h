// SPDX-License-Identifier: GPL-3.0-or-later
#pragma once
#include "side_rear_map.h"

namespace fusion {
// Look for a residual vertical scale and offset after the coarse shift.
// Use signed row gradients, so parallax along a curb matters less than
// the difference in its height in the two images.
class VerticalAlignment {
    using Mesh = lens::Mesh;
    using Tilt = lens::Tilt;
    static constexpr int Strips = 9, Taps = 9, K = 4, D = 4;
    // The two-row gradient needs a neighbour beyond each scored sample.
    static constexpr int Height = Tilt::Bottom/2 + (K*((Tilt::Bottom-Tilt::Pivot)/2)+8)/16 + 2*D + 2;
    static_assert(Tilt::Top/2 - (K*((Tilt::Pivot-Tilt::Top)/2)+8)/16 - 2*D >= 1, "top margin");
    static_assert(2*(Height-1) + video::Height/16 < video::Height, "bottom margin");
    struct Profile { int16_t up[Height], down[Height]; };

    static int column(int x, bool rear, int shift) {
        return x - (x*shift + video::Width/2)/video::Width + (rear ? 0 : shift);
    }

    static void sample(Profile *profiles, const Mesh &map, const uint8_t *tile, bool rear,
                       int first, int last, lens::Offset shift) {
        uint8_t ring[2][Strips][Taps] = {};
        int xs[Strips][Taps];
        for (int j = 0; j < Strips; ++j) {
            const int x = first + (last-first)*j/(Strips-1);
            for (int i = 0; i < Taps; ++i) xs[j][i] = column(x+(i-Taps/2)*4, rear, shift.x);
        }
        for (int y = 0; y < Height; ++y) {
            Mesh::Line line(map, std::max(0, 2*y + (rear ? -shift.y : shift.y)/2), 1);
            for (int j = 0; j < Strips; ++j) {
                int up = 0, down = 0;
                for (int i = 0; i < Taps; ++i) {
                    const int next = line.read<1>(tile, xs[j][i]);
                    auto &prior = ring[y%2][j][i];
                    const int g = std::max(-32, std::min(32, next-prior));
                    prior = uint8_t(next);
                    if (g > 0) up += g;
                    else down -= g;
                }
                if (y >= 2) {
                    profiles[j].up[y-1] = int16_t(up);
                    profiles[j].down[y-1] = int16_t(down);
                }
            }
        }
    }

    // One sample per two output rows. Compare the central region, retaining
    // enough padding for all candidate scales and translations.
    static float score(const Profile &a, const Profile &b, int k, int d) {
        int dot = 0, p = 256*Taps*Taps, q = p;
        for (int y = Tilt::Top/2; y <= Tilt::Bottom/2; ++y) {
            const int j = (16*y + k*(y-Tilt::Pivot/2) + 8)/16 + 2*d;
            dot += a.up[y]*b.up[j] + a.down[y]*b.down[j];
            p += a.up[y]*a.up[y] + a.down[y]*a.down[y];
            q += b.up[j]*b.up[j] + b.down[j]*b.down[j];
        }
        return dot/std::sqrt(float(p)*q);
    }

public:
    static Tilt estimate(const Mesh &rear, const Mesh &side, const uint8_t *back,
                         const uint8_t *mirror, lens::Offset shift) {
        // Estimate on the original grids, then apply both corrections in a
        // single rebuild. Keep a margin at the edges of the common area.
        int first = 0, last = video::Width-1;
        auto valid = [](int u) { return u >= 0 && u < (video::Width/2-1)*64; };
        for (int y = 0; y < video::Height; y += lens::Grid) {
            Mesh::Line a(rear, y, 1), b(side, y, 1);
            while (!valid(a.at<1>(column(last, true, shift.x)).x)) --last;
            while (!valid(b.at<1>(column(first, false, shift.x)).x)) ++first;
        }
        first += 40;
        last -= 40;
        Profile a[Strips], b[Strips];
        sample(a, rear, back, true, first, last, shift);
        sample(b, side, mirror, false, first, last, shift);
        float baseline[Strips], base = 0;
        for (int i = 0; i < Strips; ++i) {
            baseline[i] = score(a[i], b[i], 0, 0);
            base += std::max(.3f, baseline[i]);
        }
        // Fit one vertical scale and two endpoint displacements. Require
        // a clear gain over the original and agreement across the view.
        float best = std::max(.56f, base/Strips + .10f);
        Tilt result;
        for (int k = -K; k <= K; ++k) {
            float votes[Strips][2*D+1];
            for (int i = 0; i < Strips; ++i)
                for (int d = -D; d <= D; ++d)
                    votes[i][d+D] = score(a[i], b[i], k, d);
            for (int d = 0; d <= 2*D; ++d) for (int e = 0; e <= 2*D; ++e) {
                if (std::abs(d-e) > 5) continue;
                float support = 0;
                int agreed = 0;
                for (int i = 0; i < Strips; ++i) {
                    const int j = (d*(Strips-1-i) + e*i + Strips/2)/(Strips-1);
                    const float local = votes[i][j];
                    support += local;
                    agreed += local >= .45f && local > baseline[i] + .04f;
                }
                const int cost = k*k + 2*((d-D)*(d-D) + (e-D)*(e-D));
                const float value = support/Strips - .00072f*cost;
                if (value > best && agreed > Strips/2) {
                    best = value;
                    result = {float(first), float(last), k/16.f, (d-D)*4.f, (e-D)*4.f};
                }
            }
        }
        // Ignore residuals within half a coarse grid step. Reject after ranking
        // so a larger, less plausible alternative cannot win by default.
        if (!result.scale && std::max(std::abs(result.start), std::abs(result.end)) <= lens::Grid/2) return {};
        return result;
    }
};
} // namespace fusion
