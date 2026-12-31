// SPDX-License-Identifier: GPL-3.0-or-later
#pragma once
#include "video_profile.h"
#include <algorithm>
#include <array>
#include <cmath>
#include <cstdint>

namespace fusion {
namespace lens {
// Fitted to the 4:3 recorder sample, not a factory vehicle calibration.
// x runs from the rear towards the selected mirror. The reference output
// spans 912 x 342, each source tile spans 426 x 320. The decoder rescales
// the two tiles together. Never let a filter tap cross the tile boundary.
constexpr int W = video::Width, H = video::Height;
constexpr int Grid = 8;
static_assert(W == 1088 && H == 408, "recalibrate the side and rear projection");
inline double smooth(double value) {
    const double t = std::max(0., std::min(1., value));
    return t * t * (3 - 2 * t);
}
inline double altitude(double y) { return (y + .5) * 912 / W - 152; }

// Monotone cubic interpolation of the lens landmarks. Only evaluated
// while building the mesh, never in the frame loop.
inline double bearing(double x, const int (&values)[8]) {
    constexpr int knots[] = {0, 138, 250, 333, 425, 550, 760, 911};
    auto span = [&](int i) { return knots[i + 1] - knots[i]; };
    auto slope = [&](int i) { return double(values[i + 1] - values[i]) / span(i); };
    auto tangent = [&](int i) {
        if (i == 0) return slope(0) + (slope(0) - slope(1)) * span(0) / (span(0) + span(1));
        if (i == 7) return slope(6) + (slope(6) - slope(5)) * span(6) / (span(6) + span(5));
        const int a = 2 * span(i) + span(i - 1), b = span(i) + 2 * span(i - 1);
        return (a + b) / (a / slope(i - 1) + b / slope(i));
    };
    int i = 0;
    while (i < 6 && x > knots[i + 1]) ++i;
    const double t = (x - knots[i]) / span(i), r = 1 - t;
    return values[i] + (values[i + 1] - values[i]) * t * t * (3 - 2 * t) +
           t * r * span(i) * (r * tangent(i) - t * tangent(i + 1));
}

// A small vertical scale change and a linear tilt across the common
// footprint. Fade the correction towards the outer edges of the panorama.
struct Tilt {
    static constexpr int Pivot = 120, Top = 52, Bottom = 254;
    float first = 0, last = 0, scale = 0, start = 0, end = 0;
    float delta(int x, int y, int dy = 0) const {
        if (!last) return dy;
        const float t = std::max(0.f, std::min(1.f, (x-first)/(last-first)));
        const float fade = std::max(0.f, std::min(1.f, (240 + std::min(x-first, last-x))/160));
        // The two grids meet halfway. Solve z = d + scale*(y - z/2 - Pivot).
        const float d = start + t*(end-start);
        const float shift = (d + scale*(y-Pivot))/(1+.5f*scale);
        const float local = dy + smooth((y-Top)/96.)*smooth((Bottom-y)/96.)*shift;
        return fade*std::max(-32.f, std::min(32.f, local));
    }
};

struct Offset {
    int x = 0, y = 0;
    bool wide() const { return x > W/6; }

    // A shift greater than the normal overlap can hide near objects
    // if applied to every row. Ease down to a constant, smaller shift
    // in the bottom third, without a kink at the transition.
    static constexpr int NearRow = H*2/3;
    double horizontal(int row) const {
        if (!wide()) return x;
        const double t = std::max(0., 1. - double(row)/NearRow);
        return W/12 + (x - W/12)*t*t;
    }
};
struct Point { int x, y; }; // 1/64 of a luma pixel
struct Landmarks {
    int rear[8], side[8];
};
constexpr Landmarks Left = {
    {134, 213, 277, 324, 383, 476, 677, 768},
    {-234, -140, -65, -2, 59, 138, 247, 338}
};
constexpr Landmarks Right = {
    {135, 209, 263, 318, 394, 494, 665, 770},
    {-171, -98, -25, 18, 50, 121, 242, 330}
};

class Mesh {
    static constexpr int Columns = W / Grid + 1;
    static_assert(W % Grid == 0 && H % Grid == 0, "mesh must span all scanlines");
    std::array<Point, Columns * (H / Grid + 1)> nodes_;
public:
    Mesh(bool left, bool rear) { build(left, rear, {}); }
    // Keep the outside edges fixed. Distribute the horizontal shift over
    // the panorama and split the vertical correction between the lenses.
    void build(bool left, bool rear, Offset d, Tilt tilt = {}, double fraction = 1) {
        const auto &calibration = left ? Left : Right;
        for (int i = 0; i < Columns; ++i) {
            const double column = (i * Grid + .5) / W;
            // Reuse the horizontal mapping over all constant-shift rows.
            double x = 0, u = 0, p = 0, q = 0;
            for (int j = 0; j <= H / Grid; ++j) {
                if (!j || (d.wide() && j*Grid < Offset::NearRow + Grid)) {
                    const double dx = fraction*d.horizontal(j*Grid);
                    x = (column * (W-dx) + (rear ? 0 : dx)) * 912 / W - .5;
                    u = bearing(x, rear ? calibration.rear : calibration.side);
                    p = smooth((x - 95) / 295);
                    q = smooth((866 - x) / 411);
                }
                const double y = altitude(j * Grid + (rear ? -.5 : .5)*fraction*tilt.delta(i*Grid, j*Grid, d.y));
                double a = u, b;
                if (rear) {
                    if (left) a -= 12 * p;
                    b = 158 - .00016 * (a-213) * (a-213) + y * (.56 + (left ? .092 : .139) * p)
                        + p * (left ? 1 : 3) - p * (left ? 6 : 8) * smooth((-y - 8) / 62);
                    b += left ? -p * (smooth((y-12)/45) + .235 * std::max(y-55, 0.))
                              : p * .066 * std::max(-y-14, 0.);
                } else {
                    // Fixed near-field correction for the right mirror.
                    // Image brightness must not change sample coordinates.
                    if (!left) a -= 19 * smooth((y+58)/55) * smooth((565-x)/140);
                    b = 167 - .00017 * (a-212) * (a-212) + y * (.571 + (left ? -.010 : .002) * q)
                        - q * 1.8 + q * 2 * smooth((-y - 6) / 65);
                    b += left ? q * 2 * smooth((y-10)/55) : q * .163 * std::min(y+12, 0.);
                }
                if (left == rear) a = 425 - a;
                nodes_[j * Columns + i] = {
                    int(std::round(((a+.5) * (W/2) / 426 - .5) * 64)),
                    int(std::round(((b+.5) * H / 320 - .5) * 64))};
            }
        }
    }

    // Interpolate a single scanline. Chroma samples use the centre of
    // the corresponding 2 x 2 luma block on both source and destination.
    class Line {
        static constexpr int Period = 2 * Grid;
        Point points_[Columns];
        static int mix(int a, int b, int f) { return a + ((b - a) * f + Grid) / Period; }
    public:
        Line(const Mesh &mesh, int y, int scale) {
            const int py = y * scale * 2 + scale - 1;
            const Point *row = &mesh.nodes_[py / Period * Columns];
            for (int i = 0; i < Columns; ++i) {
                const auto &a = row[i], &b = row[i + Columns];
                auto coord = [&](int s, int t) {
                    return (mix(s, t, py % Period) - (scale - 1) * 32) / scale;
                };
                points_[i] = {coord(a.x, b.x), coord(a.y, b.y)};
            }
        }
        template<int Scale> Point at(int x) const {
            const int px = 2 * x * Scale + Scale - 1;
            const Point &a = points_[px / Period], &b = points_[px / Period + 1];
            return {mix(a.x,b.x,px % Period), mix(a.y,b.y,px % Period)};
        }
        template<int Scale> int read(const uint8_t *tile, int x) const {
            const Point p = at<Scale>(x);
            const int u = std::max(0, std::min(p.x, (W / (2*Scale) - 1)*64 - 1));
            const int v = std::max(0, std::min(p.y, (H / Scale - 1)*64 - 1));
            const auto a = tile + W * (v >> 6) + (u >> 6);
            const int fx = u & 63, fy = v & 63;
            const int t = a[0] * (64-fx) + a[1] * fx;
            const int b = a[W] * (64-fx) + a[W+1] * fx;
            return (t * (64-fy) + b * fy + 2048) >> 12;
        }
    };
};
} // namespace lens
} // namespace fusion
