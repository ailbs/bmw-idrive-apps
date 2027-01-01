// SPDX-License-Identifier: GPL-3.0-or-later
#pragma once
#include "side_rear_map.h"

namespace fusion {
// Find a continuous handover in the current pair. History smooths the
// boundary and exposure only. It never changes the projection of a lens.
class Seam {
    using Mesh = lens::Mesh;
    using Line = Mesh::Line;
    static constexpr int W = video::Width, H = video::Height;
    static constexpr int Step = 3, Rows = H / Step, Cols = 118, Start = 329;
    // Span either side of the cut in output pixels. Aggregate a sliding
    // window of rows so the path also clears the top and bottom of an edge.
    static constexpr int Reach = 96, Radius = 12;
    static constexpr float MaxSplitCost = 480.f;

    // The seam cost already handles motion and scene texture. A separate
    // constraint prevents a quiet gap between displaced silhouettes from
    // scoring better than a path around both.
    struct Outline {
        int first, last, peak;
        bool matches(Outline b) const {
            // Both lenses should see the same polarity and comparable
            // projected width and contrast, even if their exposure differs.
            const int w = last-first, v = b.last-b.first;
            const int a = std::abs(peak), c = std::abs(b.peak);
            return peak*b.peak > 0 && std::min(w,v) >= 2 &&
                   std::max(w,v) <= 2*std::min(w,v) && std::max(a,c) <= 2*std::min(a,c);
        }
    };
    struct Span {
        int lo, hi;
        bool rear;
        bool agrees(Span other) const {
            return rear == other.rear && std::abs(lo-other.lo) <= 1 && std::abs(hi-other.hi) <= 1;
        }
    };
    struct Band {
        Span protect;
        uint8_t rear[Cols], side[Cols], activity[Cols];
        int first, last;
        float exposure, preference, anchor;
    };
    const bool left_;
    std::array<Band, Rows> band_;
    int8_t path_[Rows][Cols];
    int cuts_[Rows], seam_[H], balance_[H];
    float wide_ = 0;
    bool history_ = false;
    float soft_ = 0, coverage_ = 0;

    static int gradient(const uint8_t *row, int i) {
        return std::abs(row[std::min(i+1, Cols-1)] - row[std::max(i-1, 0)]);
    }

    struct Range {
        int low = 255, high = 0;
        void include(const uint8_t *row, int first, int last) {
            for (int i = first; i <= last; ++i) {
                low = std::min(low, int(row[i]));
                high = std::max(high, int(row[i]));
            }
        }
    };

    // Include an interior point so a foreground filling the entire
    // overlap is distinguishable from two flat, differently exposed tiles.
    static float contrast(const uint8_t *row, int first, int last, int interior) {
        Range levels{interior, interior};
        levels.include(row, first, last);
        return lens::smooth((levels.high - levels.low - 4) / 14.);
    }

    // Bracket all adjacent contours, including weaker neighbours. A single
    // sharp pulse contributes about four peak heights to this gradient.
    static Outline outline(const uint8_t *row, int first, int last) {
        constexpr int threshold = 10;
        int peak = 0, total = 0, start = last, end = first;
        for (int i = first; i <= last; ++i) {
            const int edge = std::abs(row[i+1] - row[i-1]);
            total += std::max(0, edge-2);
            peak = std::max(peak, edge);
            if (edge >= threshold) {
                if (i-start > Reach/Step) return {};
                start = std::min(start, i);
                end = i;
            }
        }
        if (peak < threshold || total > 8*peak) return {};
        // If the ends differ, one outline can be cropped by the nearer edge.
        if (std::abs(row[last]-row[first]) > peak/2) {
            if (start-first < last-end) start = first;
            else end = last;
        }
        if (end-start > Reach/Step) return {};
        // Measure polarity against the surrounding background. One edge
        // may lie beyond the lens, so its gradient alone is ambiguous.
        Range background;
        background.include(row, first, start-2);
        background.include(row, end+2, last);
        if (background.high-background.low > std::max(threshold, peak/4)) return {};
        Range group;
        group.include(row, start-1, end+1);
        const bool bright = group.high-background.high > background.low-group.low;
        return {start, end, bright ? peak : -peak};
    }

    static Span protectedSpan(const Band &r) {
        // Look beyond the allowed cuts to include partially visible contours.
        constexpr int margin = 3;
        const auto rear = outline(r.rear, 1, std::min(Cols-2, r.last+2*margin));
        if (!rear.peak) return {};
        const auto side = outline(r.side, std::max(1, r.first-2*margin), Cols-2);
        if (!rear.matches(side)) return {};
        const int lo = std::min(rear.first, side.first)-margin;
        const int hi = std::max(rear.last, side.last)+margin;
        // Rear pixels precede the cut, mirror pixels follow it. If the
        // mirror image comes first, a cut in the gap hides both copies.
        // Favour the same lens on every opening while that route fits.
        if (hi <= r.last || side.first < rear.first) return {lo, hi, true};
        if (lo >= r.first) return {lo, hi, false};
        return {};
    }

    // Extend the constraint one sample above and below a supported
    // group. Otherwise the smoothed path can clip its top and bottom.
    Span protection(int j) const {
        constexpr int required = 5;
        for (int offset : {0, -1, 1}) {
            const int y = j+offset;
            if (y < 0 || y >= Rows) continue;
            const Span p = band_[y].protect;
            if (!p.hi) continue;
            int count = 1;
            for (int k = y-1; k >= 0 && count < required && p.agrees(band_[k].protect); --k) ++count;
            for (int k = y+1; k < Rows && count < required && p.agrees(band_[k].protect); ++k) ++count;
            if (count == required) return p;
        }
        return {};
    }

    void sample(const Mesh &rear, const Mesh &side, const uint8_t *back, const uint8_t *mirror) {
        float preference[Rows];
        int rearDetail = 0, sideDetail = 0;
        for (int j = 0; j < Rows; ++j) {
            Band &r = band_[j];
            Line a(rear, j*Step+1, 1), b(side, j*Step+1, 1);
            for (int i = 0; i < Cols; ++i) {
                const int x = Start + Step*i;
                const int u = a.read<1>(back, x), v = b.read<1>(mirror, x);
                // Motion outside the common footprint still matters: a vehicle
                // may already extend beyond the edge of the other lens.
                int change = 0;
                if (history_) {
                    if (i <= r.last) change = std::abs(u - r.rear[i]);
                    if (i >= r.first) change = std::max(change, std::abs(v - r.side[i]));
                }
                // Give a stationary mismatch more tolerance for exposure differences.
                const int mismatch = i >= r.first && i <= r.last ? std::abs(u-v) - 32 : 0;
                r.activity[i] = uint8_t(std::max(0, std::max(change, mismatch) - 18));
                r.rear[i] = u;
                r.side[i] = v;
            }
            // Also protect a strong edge when both cameras see it and
            // neither one has moved since the last frame.
            for (int i = 0; i < Cols; ++i) {
                const int detail = std::max(i <= r.last ? gradient(r.rear, i) : 0,
                                            i >= r.first ? gradient(r.side, i) : 0);
                r.activity[i] = std::max(int(r.activity[i]), detail - 36);
            }
            // Retain detail visible to only one lens, even from a cold
            // start or when the object has stopped moving in the image.
            preference[j] = contrast(r.side, r.first, Cols-1, b.read<1>(mirror, W*3/4)) -
                            contrast(r.rear, 0, r.last, a.read<1>(back, W/4));
            r.protect = protectedSpan(r);
            int delta = 0;
            for (int i = 37; i < 62; ++i) delta += r.rear[i] - r.side[i+5];
            r.exposure = delta / 25.f;
            if (!left_ && j >= 33 && j < 51) {
                for (int i = 29; i < 64; ++i) {
                    rearDetail += gradient(r.rear,i) + std::abs(r.rear[i] - band_[j-2].rear[i]);
                    sideDetail += gradient(r.side,i) + std::abs(r.side[i] - band_[j-2].side[i]);
                }
            }
        }
        // Require local support. An isolated flat scanline should not
        // suddenly pull the path across a textured neighbourhood.
        for (int j = 0; j < Rows; ++j) {
            float sum = 0;
            const int lo = std::max(0, j-5), hi = std::min(Rows-1, j+5);
            for (int i = lo; i <= hi; ++i) sum += preference[i];
            const float mean = sum / (hi-lo+1);
            band_[j].preference = std::copysign(lens::smooth((std::abs(mean) - .35)/.45), mean);
        }
        if (!left_) {
            const double ratio = 4. / (.86 * 18 * 35);
            const double soft = lens::smooth(((rearDetail-sideDetail)*ratio+6)/19) *
                                lens::smooth((46-sideDetail*ratio)/18);
            soft_ = history_ ? soft_ + .4*(soft-soft_) : soft;
        }
    }

    // Large differences that span many neighbouring blocks below the
    // horizon favour the wider side view. Compare both lenses on this
    // pair, without accumulating a motion score or moving mesh points.
    float sideCoverage() const {
        constexpr int Block = 8, Across = 7, Down = 6;
        // The mirror footprints differ. Sample inside both lenses,
        // avoiding the clamped columns at the edge of each tile.
        const int top = left_ ? 74 : 58, sideStart = left_ ? 32 : 24;
        int different = 0;
        for (int y = 0; y < Down; ++y) {
            for (int x = 0; x < Across; ++x) {
                int diff = 0;
                for (int j = 0; j < Block; ++j) {
                    const Band &r = band_[top + y*Block + j];
                    for (int i = x*Block; i < (x+1)*Block; ++i)
                        diff += r.rear[10+i] - r.side[sideStart+i];
                }
                different += std::abs(diff) > 23*Block*Block;
            }
        }
        return lens::smooth((different / float(Across*Down) - .23) / .20);
    }

    // When the two views place a moving silhouette on opposite sides of
    // a candidate seam, even a perfect colour match in the gap is misleading.
    // Route the boundary around both outlines. Aggregate neighbouring rows
    // to keep the path outside the top and bottom edges as well.
    void activity(int j, int *columns, int *prefix) const {
        const int first = j ? j+Radius : 0;
        for (int y = first; y <= j+Radius && y < Rows; ++y)
            for (int i = 0; i < Cols; ++i) columns[i] += band_[y].activity[i];
        if (j > Radius)
            for (int i = 0; i < Cols; ++i) columns[i] -= band_[j-Radius-1].activity[i];
        prefix[0] = 0;
        for (int i = 0; i < Cols; ++i) prefix[i+1] = prefix[i] + columns[i];
    }

    static int splitCost(const int *mass, int i) {
        constexpr int span = Reach / Step;
        const int before = mass[i+3] - mass[std::max(0, i-span)];
        const int after = mass[std::min(Cols-1, i+span)+1] - mass[i-2];
        return std::min(before, after);
    }

    // Avoid cutting an outline, but bound its influence in textured scenes.
    // Penalise jitter around the previous path. A larger jump can clear an
    // object, but moving beyond the measured neighbourhood is unreliable.
    static float pathPenalty(int split, int motion, float inertia) {
        const float risk = .10f*split;
        const float beyond = std::max(0, std::abs(motion)-Reach);
        const float jitter = .020f*std::min(40*40, motion*motion);
        return MaxSplitCost*risk/(MaxSplitCost+risk) + jitter + inertia*motion*motion + .125f*beyond*beyond;
    }

    // Minimise the accumulated disagreement along one continuous path.
    // The upper and lower portions have different overlap at vehicle height.
    void chooseSeam() {
        if (wide_ < 1) {
            const float coverage = sideCoverage();
            const float rate = coverage > coverage_ ? .8f : .6f;
            coverage_ = history_ ? coverage_ + rate * (coverage - coverage_) : coverage;
        }
        float costs[2][Cols] = {};
        int columns[Cols] = {};
        for (int j = 0; j < Rows; ++j) {
            const auto &r = band_[j];
            const int y = j*Step + 1;
            const double z = lens::altitude(y);
            float target;
            if (wide_ == 1) target = r.anchor;
            else if (left_) target = 412 + 165*lens::smooth((z-44)/75)*(1-coverage_);
            else {
                const double h = soft_ + (1-soft_) * lens::smooth((z+48)/26);
                target = 382 + 156*h - 56*coverage_*lens::smooth((z+45)/46);
            }
            // Keep the previous path while the grids settle. Move the
            // preferred cut at the same rate as the overlap changes.
            if (wide_ > 0 && wide_ < 1) target += wide_*(r.anchor-target);
            const float priority = std::abs(r.preference)*lens::smooth((z+115)/30);
            const float edge = r.preference > 0 ? Start + Step*r.first + 8 : Start + Step*r.last - 8;
            const float nominal = target + (edge - target) * priority;
            const float weight = (.008 + .042*wide_) + .025*soft_*lens::smooth((-z-8)/45) + .035*priority;
            const auto prev = costs[1-j%2];
            auto row = costs[j%2];
            std::fill(row, row+Cols, 1e9f);
            const int first = j ? band_[j-1].first : r.first;
            const int last = j ? band_[j-1].last : r.last;
            int mass[Cols+1];
            activity(j, columns, mass);
            // When the whole window is busy, favour the previous path.
            const float mean = mass[Cols] / float(Cols*(2*Radius+1));
            const float inertia = .003f + .024f*lens::smooth((mean - 6)/12);
            // Adjacent candidates share a five-sample neighbourhood.
            // Accumulate the mismatch once per column.
            int sums[Cols+1];
            sums[r.first-2] = 0;
            for (int k = r.first-2; k <= r.last+2; ++k) {
                sums[k+1] = sums[k] + 4*std::abs(r.rear[k] - r.side[k]) +
                            std::max(gradient(r.rear,k), gradient(r.side,k));
            }
            for (int i = r.first; i <= r.last; ++i) {
                float best = 1e10f;
                int source = i;
                for (int k = std::max(first,i-3); k <= std::min(last,i+3); ++k) {
                    const int step = std::abs(i-k);
                    const float value = prev[k] + step*(2.f + .25f*step);
                    if (value < best) { best = value; source = k; }
                }
                path_[j][i] = int8_t(source - i);
                const int x = Start + Step*i;
                const int motion = history_ ? x - cuts_[j] : 0;
                const float diff = (sums[i+3] - sums[i-2]) * .25f;
                const float penalty = pathPenalty(splitCost(mass, i), motion, inertia);
                row[i] = best + diff*.23f + weight*(x-nominal)*(x-nominal) +
                         (1-std::abs(r.preference))*penalty;
            }
            // Only a coherent group in this pair can override path history.
            const Span p = protection(j);
            if (p.hi) {
                const int edge = p.rear ? std::min(r.last, p.hi) : std::max(r.first, p.lo);
                const int step = p.rear ? -1 : 1;
                for (int i = edge+step; i >= r.first && i <= r.last; i += step)
                    row[i] += (MaxSplitCost/2) * (5 + std::abs(i-edge));
            }
        }
        const float *last = costs[(Rows-1)%2];
        int best = int(std::min_element(last,last+Cols) - last);
        for (int j = Rows-1; j >= 0; --j) {
            cuts_[j] = Start + Step*best;
            best += path_[j][best];
        }
        smoothPath();
        history_ = true;
    }

    void smoothPath() {
        int smooth[Rows], level[Rows];
        for (int j = 0; j < Rows; ++j) {
            const int k = std::max(0,j-1), n = std::min(j+1,Rows-1);
            smooth[j] = (cuts_[k] + 2*cuts_[j] + cuts_[n]+2) / 4;
            float sum = 0;
            const int lo = std::max(0,j-16), hi = std::min(Rows-1,j+16);
            for (int m = lo; m <= hi; ++m) sum += band_[m].exposure;
            // A large difference may be a foreground object visible to
            // only one lens. Fade out the exposure correction in that case.
            const float mean = sum/(hi-lo+1);
            level[j] = int(mean * lens::smooth((56 - std::abs(mean))/28));
        }
        for (int y = 0; y < H; ++y) {
            const int v = std::max(0,y-1), k = v/Step, n = std::min(k+1, Rows-1), f = v%Step;
            const int candidate = (smooth[k]*(Step-f) + smooth[n]*f + 1) / Step;
            const auto &r = band_[y/Step];
            // Smoothing a jump across an object would put the cut back
            // through it. Limit interpolation to nearby paths.
            const int cut = history_ && std::abs(candidate-seam_[y]) < Reach/2
                ? candidate + int((seam_[y]-candidate)*(1-std::abs(r.preference))/3) : candidate;
            seam_[y] = std::max(Start+r.first*Step,std::min(Start+r.last*Step,cut));
            const int shift = (level[k]*(Step-f) + level[n]*f) / Step;
            balance_[y] = history_ ? (balance_[y]+shift)/2 : shift;
        }
    }

public:
    explicit Seam(bool left) : left_(left) {}
    void bounds(const Mesh &rear, const Mesh &side, float wideFraction) {
        wide_ = wideFraction;
        // Recompute only when the projection grids change.
        // Reserve two neighbours on either side for the path cost.
        for (int j = 0; j < Rows; ++j) {
            Band &r = band_[j];
            Line a(rear, j*Step+1, 1), b(side, j*Step+1, 1);
            r.first = 2;
            r.last = Cols-3;
            constexpr int low = 7*64, high = (W/2-8)*64;
            // Each scanline is monotonic from one lens to the other.
            while (r.first < r.last) {
                const int u = b.at<1>(Start + Step*r.first).x;
                if (left_ ? u >= low : u <= high) break;
                ++r.first;
            }
            while (r.last > r.first) {
                const int u = a.at<1>(Start + Step*r.last).x;
                if (left_ ? u >= low : u <= high) break;
                --r.last;
            }
            // The upper overlap can contain two very different outlines of
            // the same distant structure. Stay on the rear lens longer there,
            // then move back to the centre for nearby objects.
            if (wide_) {
                const int center = Start + Step*(r.first+r.last)/2;
                const float upper = lens::smooth((H/2. - (j*Step+1))/(H/4.));
                r.anchor = center + upper*(Start + Step*r.last - center - 32);
            }
        }
    }
    void update(const Mesh &rear, const Mesh &side, const uint8_t *back, const uint8_t *mirror) {
        sample(rear, side, back, mirror);
        chooseSeam();
    }
    void reset() { history_ = false; }
    int cut(int y) const { return seam_[y]; }
    int level(int y) const { return balance_[y]; }
};
} // namespace fusion
