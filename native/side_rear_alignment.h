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
    static constexpr int Bin = 4;
    static constexpr int FirstX = (Cols/8+1)/2, FirstY = Rows/12;
    using Scores = Match[MaxX-MinX+1][2*MaxY+1];

    static float neighbourhood(const Scores &scores, int dx, int dy, float &support) {
        float value = 0, upper = 0, lower = 0;
        for (int i = dx-1; i <= dx+1; ++i) {
            for (int j = dy-1; j <= dy+1; ++j) {
                const auto &v = scores[i-MinX][j+MaxY];
                value += v.support();
                upper += v.upper;
                lower += v.lower;
            }
        }
        support = std::min(upper,lower);
        return value;
    }

    // Near and distant surfaces give different horizontal matches. When
    // no isolated peak wins, estimate the displacement of the whole band
    // instead of selecting the depth of whichever object happens to cross.
    struct Cluster {
        float strength = 0;
        int x = 0, y = 0;

        void consider(int dx, int dy, float value, float support) {
            if (dx >= FirstX && std::abs(dy) >= FirstY &&
                support >= 9*0.02f && value > strength) {
                x = 2*dx;
                y = dy;
                strength = value;
            }
        }

        // Verify the pitch against the unshifted rows. The upper overlap
        // avoids the fast relative movement of road markings near the car.
        bool agrees(const View &a, const View &b, const Mesh &rear, const Mesh &side,
                    const uint8_t *back, const uint8_t *mirror) const {
            int error = 0, squared = 0, nominal = 0, count = 0;
            for (int j = MaxY; j < Rows/2; j += 3) {
                Mesh::Line base(rear, j*Pitch, 1), level(side, j*Pitch, 1);
                Mesh::Line tilted(side, (j+y)*Pitch, 1);
                for (int i = a.first; i < a.end; i += 3) {
                    if (i+x < b.first || i+x >= b.end) continue;
                    const int reference = base.read<1>(back, i*Pitch);
                    nominal += std::abs(reference - level.read<1>(mirror, (i+x)*Pitch));
                    const int diff = reference - tilted.read<1>(mirror, (i+x)*Pitch);
                    squared += diff*diff;
                    error += std::abs(diff);
                    ++count;
                }
            }
            return squared <= 44*44*count && 8*error < 7*nominal;
        }

        // Check the quantised shift itself. A prominent response at a
        // different depth must not lock the initial projection on its own.
        static bool supported(const Scores &scores, lens::Offset d) {
            const int x = d.x/(2*Pitch), y = d.y/Pitch;
            int votes = 0;
            for (int i = std::max(FirstX, x-Bin); i <= std::min(MaxX, x+Bin); ++i) {
                for (int j = y-2; j <= y+2; ++j) {
                    const auto &m = scores[i-MinX][j+MaxY];
                    votes += std::min(m.upper, m.lower) >= .02f;
                }
            }
            return votes >= Bin;
        }

        lens::Offset displacement(const Scores &scores, int overlap) const {
            const int direction = y < 0 ? -1 : 1;
            float mass = 0, horizontal = 0, vertical = 0;
            for (int i = FirstX; i <= MaxX; ++i) {
                for (int j = FirstY; j <= MaxY; ++j) {
                    const auto &m = scores[i-MinX][MaxY+direction*j];
                    const float w = std::max(0.f, m.total);
                    mass += w;
                    horizontal += 2*i*w;
                    vertical += j*w;
                }
            }
            constexpr int samples = (MaxX-FirstX+1)*(MaxY-FirstY+1);
            if (mass < samples*0.015f) return {};
            // Keep the normal projection until measured parallax exceeds
            // the common field by at least half its width.
            const float cellsAcross = horizontal / mass;
            const int cells = std::min(int(std::ceil(cellsAcross/(2*Bin))), MaxX/Bin-1)*2*Bin;
            const int dx = cellsAcross > 1.5f*overlap ? cells : std::min(cells, Cols/6);
            const int dy = std::min(int(vertical/(2*mass)+.5f)*2, Rows/8);
            return {dx*Pitch, direction*dy*Pitch};
        }
    };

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
        float support = 0;
        Cluster cluster;
        for (int dx = MinX+1; dx < MaxX; ++dx) {
            for (int dy = 1-MaxY; dy < MaxY; ++dy) {
                float localSupport;
                const float value = neighbourhood(scores, dx, dy, localSupport);
                cluster.consider(dx, dy, value, localSupport);
                if (value > best) {
                    best = value;
                    x = dx;
                    y = dy;
                    support = localSupport;
                }
            }
        }

        // Preserve a precise, isolated match when it spans both halves.
        const float peak = scores[x-MinX][y+MaxY].total;
        if (peak > .3f && x >= 0) {
            const int first = std::max(a.first, b.first-2*x), end = std::min(a.end, b.end-2*x);
            const int mid = (first+end)/2;
            if (support < .15f || !distinct(scores, x, y, peak) ||
                match(a, b, 2*x, y, first, mid).total < .1f ||
                match(a, b, 2*x, y, mid, end).total < .1f) return {};
            return {{2*x*Pitch, y*Pitch}, 0, true};
        }

        if (a.enoughDetail(8) && b.enoughDetail(8) &&
            cluster.strength >= std::max(.7f*best, 9*.05f) &&
            cluster.agrees(a, b, rear, side, back, mirror)) {
            const auto d = cluster.displacement(scores, a.end-b.first);
            if (d.x) return {d, 0, Cluster::supported(scores, d)};
        }
        return {{}, localY};
    }
};
} // namespace fusion
