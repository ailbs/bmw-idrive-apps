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

// Round a change in vertical magnification over two grid spans on
// either side. Match the original lines and slopes outside the interval.
inline double ramp(double x) {
    constexpr double r = 2 * Grid * 912. / W;
    if (x <= -r) return 0;
    if (x >= r) return x;
    return (x+r)*(x+r)/(4*r);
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
    static constexpr int NearRow = H*2/3;
    static constexpr int Columns = W / Grid + 1;
    static_assert(W % Grid == 0 && H % Grid == 0, "mesh must span all scanlines");
    std::array<Point, Columns * (H / Grid + 1)> nodes_;

    // The lens profile depends on the output column, not on scene content.
    // Calculate it once, then apply each row's pitch and parallax weights.
    struct ColumnCorrection {
        double extra = 0, lift = 0, elevation = 0;
        double parallax = 0, mirrorPitch = 0, mirrorYaw = 0;
    };

    static ColumnCorrection wideColumn(double t, bool rear, int dx, double fraction) {
        constexpr double first = .29, peak = .46, last = .56;
        const double shift = fraction*dx;
        ColumnCorrection c;
        const double out = std::max(0., std::min(1., (1.-t)/.375));
        const double spread = rear ? -.215*smooth(out) : .48*out*(1.+.55*out*(1.-out));
        // Match angular scale across the inner and outer halves
        // of the overlap before correcting the upper field.
        auto window = [t](double lo, double peak, double hi) {
            return smooth((t-lo)/(peak-lo))*smooth((hi-t)/(hi-peak));
        };
        // Spread the rear correction across the inner overlap and
        // finish the mirror adjustment before the next change in
        // bearing. Both profiles are constant down each column.
        const double balance = rear
            ? -0.0125*window(.37,.42,.46) - 0.045*window(.445,.515,.57)
            :  0.025*window(.415,.45,.465) + 0.065*window(.415,.45,.65)
               + 0.065*window(.47,.52,.58);
        c.extra = shift*(spread*smooth((t-.37)/.27) + balance);
        const double arc = rear ? 0.34*smooth((t-.31)/.24)*smooth((1.-t)/.37)
            : .16*smooth(t/.37)*smooth((.625-t)/.22)
            - .04*smooth((t-.36)/.16)*smooth((1.-t)/.37);
        c.lift = -shift*arc;
        // Fade the correction over four grid steps as the measured
        // displacement approaches the available overlap.
        const double margin = smooth(((last-first)*W - dx)/(4*Grid));
        const double extent = shift*margin;
        if (rear) {
            c.parallax = extent*.035*window(.405,.475,last);
            // Ease the outer pitch into the existing arc. End it
            // where horizontal parallax starts, leaving the road fixed.
            c.elevation = shift*.05*window(first,peak,last)
                      + extent*window(.125,.31,.405)/12;
        } else {
            // Express the shift in grid intervals on the inner mirror rays.
            c.mirrorYaw = extent/(32*Grid)*smooth((peak-t)/(peak-.42))*smooth(t/.37);
            c.mirrorPitch = extent*window(last,.625,.75)/16;
            const double tiltAcross = smooth((t-.445)/.075);
            c.elevation = shift*smooth(t/.38)*(.075-0.21*tiltAcross)*smooth((.56-t)/.055);
        }
        return c;
    }

public:
    Mesh(bool left, bool rear) { build(left, rear, {}); }
    // Keep the left and right boundaries fixed. Distribute the horizontal shift over
    // the panorama and split the vertical correction between the lenses.
    void build(bool left, bool rear, Offset d, Tilt tilt = {}, double fraction = 1) {
        const auto &calibration = left ? Left : Right;
        // Angular redistribution preserves the outside rays. Fade the vertical
        // correction towards the ground when there is a broad measured offset.
        const double strength = smooth(double(d.x)/(W/6)) * fraction;
        const bool wide = d.wide();
        // A large horizontal correction can change the apparent height at
        // the join. Trim the top and bottom equally while preserving width.
        const double trim = wide ? fraction*d.x/(16*W) : 0;
        double lean[H/Grid+1], row[H/Grid+1], upperWeight[H/Grid+1], nearField[H/Grid+1], roll[H/Grid+1];
        double taper[H/Grid+1], scale[H/Grid+1], shift[H/Grid+1], roof[H/Grid+1];
        const double rate = (wide ? .6 : .5)*strength*smooth(double(std::abs(d.y))/(H/8));
        // Saturate once the vertical alignment exceeds a small lens pitch.
        // A nearby height estimate may vary without changing magnification.
        const double nearScale = wide ? 0 : .25*strength*smooth(double(std::abs(d.y))/(H/12));
        for (int j = 0; j <= H/Grid; ++j) {
            const double t = smooth(double(j*Grid)/NearRow);
            // Distribute the crop between the lenses without moving the
            // top, centre or bottom relative to the symmetric trim.
            const double h = double(j*Grid)/H;
            const double curve = (rear ? 2. : -2.)*h*(1-h);
            row[j] = j*Grid + trim*(H*.5-j*Grid)*(1+curve);
            scale[j] = 1-rate*t;
            lean[j] = 19*t;
            // Reuse the main bearing down each column. Limit the
            // upper correction near the top to keep poles upright.
            const double upper = std::max(0., 1.-j*Grid/(H*(wide ? .54 : .5)));
            nearField[j] = wide ? 0 : smooth((j*Grid-H*.32)/(H*.24));
            // Apply the pitch correction after the lens curve so that
            // the existing vertical slope changes stay in place.
            taper[j] = smooth((.5*H-j*Grid)/(H*(wide ? .48 : .36)));
            // Ease the mirror correction out at the skyline and on the road.
            roll[j] = wide ? (1.-taper[j])*smooth((.59-h)/(.59-.375))
                           : smooth((j*Grid-H*.38)/(H*.24));
            roof[j] = wide ? upper*upper : 0;
            // Blend into the road with a continuous slope. Ease the
            // extra displacement towards the top of the rear tile.
            constexpr double band = .125;
            const double z = .5*upper;
            const double distance = z < band ? z*z/(2*band) : z-band*.5;
            upperWeight[j] = distance*(2 - distance);
            shift[j] = wide ? fraction*d.x*(rear ? .35 : .245)
                            : fraction*d.x*(1 + strength*distance);
        }
        double previousBearing = 0;
        const int lastChange = !d.x || wide ? 0 : int(H*.56);
        for (int i = 0; i < Columns; ++i) {
            const double t = (i * Grid + .5) / W;
            const double column = t + 0.08*strength*t*(1-t)*(2*t-1);
            ColumnCorrection c;
            if (wide) c = wideColumn(t, rear, d.x, fraction);
            else if (rear) c.elevation = -.22*strength*d.y;
            // Equalise near-field magnification between the two lenses.
            // Blend towards the horizon, preserving the existing skyline.
            const double angle = smooth((t-.31)/.2);
            const double mix = (rear ? nearScale : -nearScale) * smooth(t/.3)*smooth((.69-t)/.16);
            const double turn = mix*d.x*(.4*angle-.1);
            const double slope = -mix*std::copysign(H/8., d.y)*.55;
            // Reuse the horizontal mapping over all constant-shift rows.
            double u = 0, p = 0, q = 0, mirrorLean = 0;
            for (int j = 0; j <= H / Grid; ++j) {
                if (j*Grid < lastChange + Grid) {
                    const double dx = shift[j];
                    const double x = (column * (W-dx) + (rear ? 0 : dx) + c.extra + turn*nearField[j]) * 912 / W - .5;
                    u = bearing(x, rear ? calibration.rear : calibration.side);
                    // A wide profile has one bearing per column. Use the local
                    // spacing so the same shift keeps its apparent width as
                    // the magnification changes across the join.
                    if (wide && !rear) {
                        c.mirrorYaw *= i ? u - previousBearing : 0;
                        previousBearing = u;
                    }
                    p = smooth((x - 95) / 295);
                    q = smooth((866 - x) / 411);
                    if (!rear && !left) mirrorLean = smooth((565-x)/140);
                }
                const double pitch = (rear ? -.5 : .5)*fraction*scale[j]*tilt.delta(i*Grid, j*Grid, d.y);
                const double y = altitude(row[j] + (rear ? 0. : c.lift*roof[j]) + pitch);
                double a = u, b;
                if (rear) {
                    // Share one smooth displacement between both axes.
                    const double bias = c.parallax*upperWeight[j];
                    a -= bias;
                    if (left) a -= 12 * p;
                    b = 158 - .00016 * (a-213) * (a-213) + y * (.56 + (left ? .092 : .139) * p)
                        + p * (left ? 1 : 3) - p * (left ? 6 : 8) * smooth((-y - 8) / 62);
                    b += left ? -p * (smooth((y-12)/45) + .235 * ramp(y-55))
                              : p * .066 * ramp(-y-14);
                    // Keep the horizon correction outside the nonlinear lens curve.
                    b += .56*c.lift*roof[j];
                    b += .5*bias;
                } else {
                    // Spread the right mirror correction over the upper two
                    // thirds to avoid bending poles sharply. Use the output
                    // row so vertical alignment cannot shift them sideways.
                    a -= c.mirrorYaw*roll[j];
                    if (!left) a -= lean[j]*mirrorLean;
                    b = 167 - .00017 * (a-212) * (a-212) + y * (.571 + (left ? -.010 : .002) * q)
                        - q * 1.8 + q * 2 * smooth((-y - 6) / 65);
                    b += left ? q * 2 * smooth((y-10)/55) : -q * .163 * ramp(-y-12);
                    // Extend the pitch correction into the mirror, keeping
                    // the horizon and the outermost ray fixed.
                    b += c.mirrorPitch*roof[j];
                }
                b += c.elevation*taper[j] + slope*nearField[j]*(.18*(1+angle) + roll[j]*(.31*angle-.35));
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
        // U and V lie at the same point in the scene. Resolve the four
        // neighbours and their weights once for both components.
        struct Sample {
            int offset, fx, fy;
            uint8_t read(const uint8_t *tile) const {
                const auto a = tile + offset;
                const int top = a[0] * (64-fx) + a[1] * fx;
                const int bottom = a[W] * (64-fx) + a[W+1] * fx;
                return uint8_t((top * (64-fy) + bottom * fy + 2048) >> 12);
            }
        };
        template<int Scale> Sample sample(int x) const {
            const Point p = at<Scale>(x);
            const int u = std::max(0, std::min(p.x, (W / (2*Scale) - 1)*64 - 1));
            const int v = std::max(0, std::min(p.y, (H / Scale - 1)*64 - 1));
            return {W * (v >> 6) + (u >> 6), u & 63, v & 63};
        }
        template<int Scale> int read(const uint8_t *tile, int x) const {
            return sample<Scale>(x).read(tile);
        }
    };
};
} // namespace lens
} // namespace fusion
