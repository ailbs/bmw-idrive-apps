// SPDX-License-Identifier: GPL-3.0-or-later
#pragma once
#include "side_rear_map.h"

namespace fusion {
// Measure one pair against the original camera grids. Capture history
// and the timing of any correction belong to Registration.
class Alignment {
    using Mesh = lens::Mesh;
    static constexpr int Pitch = lens::Grid, Cols = video::Width/Pitch, Rows = video::Height/Pitch;
    struct View {
        int8_t dx[Rows][Cols], dy[Rows][Cols];
        int first, end;
        int edges = 0;

        bool enoughDetail(int fraction) const {
            return edges*fraction >= (end-first)*(Rows-2);
        }

        void sample(const Mesh &map, const uint8_t *tile, bool rear) {
            uint8_t luma[Rows][Cols];
            first = rear ? Cols/8 : Cols/4;
            end = rear ? Cols*9/16 : Cols*7/8;
            // Retain the columns inside the tile on every scanline.
            for (int y = 0; y < Rows; ++y) {
                Mesh::Line line(map, y*Pitch, 1);
                for (int x = first; x < end; ++x) {
                    const int u = line.at<1>(x*Pitch).x;
                    if (u < 2*64 || u > (video::Width/2-2)*64) {
                        if (rear) end = x;
                        else first = x+1;
                    } else luma[y][x] = line.read<1>(tile, x*Pitch);
                }
            }
            ++first;
            --end;
            // Compare edge directions across different exposures. Suppress
            // flat regions and give long horizontal road markings less weight.
            for (int y = 1; y < Rows-1; ++y) {
                for (int x = first; x < end; ++x) {
                    int u = 0, v = 0;
                    for (int i = -1; i <= 1; ++i) {
                        u += luma[y+i][x+1] - luma[y+i][x-1];
                        v += luma[y+1][x+i] - luma[y-1][x+i];
                    }
                    const int strength = std::abs(u) + std::abs(v);
                    edges += strength > 120;
                    const int norm = std::max(120, strength);
                    dx[y][x] = int8_t(64*u/norm);
                    dy[y][x] = int8_t(32*v/norm);
                }
            }
        }
    };

    struct Match {
        float upper, lower, total;
        float support() const { return total + .5f * std::min(upper,lower); }
    };
    struct Terms {
        int dot = 0, p = 0, q = 0;
        float score() const {
            constexpr int regularizer = 40*64*64;
            return dot / std::sqrt(float(p+regularizer)*(q+regularizer));
        }
    };

    // Keep the two halves separate. A road marking or a distant skyline
    // alone is a poor indication of how the two lenses overlap.
    static Match match(const View &a, const View &b, int dx, int dy, int first, int end) {
        Terms top, bottom;
        for (int y = std::max(4, 1-dy); y < std::min(Rows-4, Rows-1-dy); y += 2) {
            int dot = 0, p = 0, q = 0;
            for (int x = first; x < end; ++x) {
                const int u = a.dx[y][x], v = a.dy[y][x];
                const int r = b.dx[y+dy][x+dx], s = b.dy[y+dy][x+dx];
                dot += u*r + v*s;
                p += u*u + v*v;
                q += r*r + s*s;
            }
            auto &part = y < Rows/2 ? top : bottom;
            part.dot += dot;
            part.p += p;
            part.q += q;
        }
        const Terms all{top.dot + bottom.dot, top.p + bottom.p, top.q + bottom.q};
        return {top.score(), bottom.score(), all.score()};
    }

    // The search is finer vertically. Group neighbours before ranking
    // so a single sharp edge cannot displace an entire view.
    static constexpr int MinX = -Cols/32, MaxX = Cols*3/20, MaxY = Rows/6;
    using Scores = Match[MaxX-MinX+1][2*MaxY+1];

    static bool distinct(const Scores &scores, int x, int y, float peak) {
        for (int i = MinX; i <= MaxX; ++i)
            for (int j = -MaxY; j <= MaxY; ++j)
                if ((std::abs(i-x) > 2 || std::abs(j-y) > 3) &&
                    scores[i-MinX][j+MaxY].total*1.2f > peak) return false;
        return true;
    }

public:
    struct Estimate {
        lens::Offset shift;
        int localY = 0;
        bool clear = false;
    };

    static Estimate estimate(const Mesh &rear, const Mesh &side,
                             const uint8_t *back, const uint8_t *mirror) {
        View a, b;
        a.sample(rear, back, true);
        b.sample(side, mirror, false);
        // Require full-strength gradients in both views. A wide change
        // needs twice as much evidence as a local height correction.
        if (!a.enoughDetail(16) || !b.enoughDetail(16)) return {};
        Scores scores;
        int localY = 0;
        float strength = .10f;
        for (int dx = MinX; dx <= MaxX; ++dx) {
            const int first = std::max(a.first, b.first-2*dx), end = std::min(a.end, b.end-2*dx);
            for (int dy = -MaxY; dy <= MaxY; ++dy) {
                const auto v = match(a, b, 2*dx, dy, first, end);
                scores[dx-MinX][dy+MaxY] = v;
                if (dx >= 0 && 2*dx < Cols/8 && std::abs(dy) <= Rows/8 && v.total > strength) {
                    strength = v.total;
                    localY = dy*Pitch;
                }
            }
        }

        float best = 0;
        int x = 0, y = 0;
        Match support{};
        for (int dx = MinX+1; dx < MaxX; ++dx) {
            for (int dy = 1-MaxY; dy < MaxY; ++dy) {
                float value = 0;
                Match sum{};
                for (int i = dx-1; i <= dx+1; ++i) {
                    for (int j = dy-1; j <= dy+1; ++j) {
                        const auto &v = scores[i-MinX][j+MaxY];
                        value += v.support();
                        sum.upper += v.upper;
                        sum.lower += v.lower;
                        sum.total += v.total;
                    }
                }
                if (value > best) {
                    best = value;
                    x = dx;
                    y = dy;
                    support = sum;
                }
            }
        }

        // Preserve a precise, isolated match when it spans both halves.
        const float peak = scores[x-MinX][y+MaxY].total;
        if (peak > .3f && x >= 0) {
            const int first = std::max(a.first, b.first-2*x), end = std::min(a.end, b.end-2*x);
            const int mid = (first+end)/2;
            if (std::min(support.upper, support.lower) < .15f || !distinct(scores, x, y, peak) ||
                match(a, b, 2*x, y, first, mid).total < .1f ||
                match(a, b, 2*x, y, mid, end).total < .1f) return {};
            return {{2*x*Pitch, y*Pitch}, 0, true};
        }

        // For a broad peak, only compensate a displacement that exceeds
        // the normal overlap tolerance in both axes. Quantise it at the
        // scale of the search neighbourhood, not the winning pixel.
        const float low = std::min(support.upper, support.lower)/9;
        const float mean = support.total/9;
        if (2*x < Cols/8 || std::abs(y) < Rows/12 || mean < .055f || low < .02f ||
            !a.enoughDetail(8) || !b.enoughDetail(8)) return {{}, localY};

        // A strong upper match can justify a larger correction in the
        // distance. Otherwise stay within the original overlap.
        const bool far = support.upper/9 > .08f && support.upper > support.lower && low > .04f;
        const int span = std::min((x+2)/4*8, (MaxX/4-1)*8);
        const int dx = far ? span : std::min(span, Cols/6);
        const int dy = std::min((std::abs(y)+1)/2*2, Rows/8);
        return {{dx*Pitch, (y < 0 ? -dy : dy)*Pitch}, 0, mean >= .065f && low >= .035f};
    }
};
} // namespace fusion
