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
    static constexpr int Reach = 96, Radius = 12, Margin = 3;
    static constexpr float MaxSplitCost = 480.f;

    // The seam cost already handles motion and scene texture. A separate
    // constraint prevents a quiet gap between displaced silhouettes from
    // scoring better than a path around both.
    struct Outline {
        int first, last, peak;
        int mass() const { return std::abs(peak)*(last-first+1); }
        bool matches(Outline b, bool pooled, bool clipped) const {
            // Both lenses should see the same polarity and comparable
            // projected width and contrast, even if their exposure differs.
            const int w = last-first, v = b.last-b.first;
            const int a = std::abs(peak), c = std::abs(b.peak);
            if (peak*b.peak <= 0 || std::max(a,c) > 2*std::min(a,c) || v < 2) return false;
            // A clipped rear contour only provides a lower bound on its width.
            // Matching different scanlines adds one sample of uncertainty.
            const int tolerance = pooled ? 1 : 0;
            return w <= 2*v+tolerance && (clipped || (w >= 2 && v <= 2*w+tolerance));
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
        float exposure, preference, anchor, room;
        bool protectedRow;
    };
    const bool left_;
    std::array<Band, Rows> band_;
    int8_t path_[Rows][Cols];
    int cuts_[Rows], seam_[H], balance_[H];
    float wide_ = 0;
    float anchorScale_ = 1;
    bool history_ = false;
    float soft_ = 0, coverage_ = 0;

    // Weighted horizontal distribution of changes, independently per lens.
    // A single compact movement is useful. Scattered motion is ambiguous.
    struct Motion {
        int mass = 0, moment = 0, square = 0;
        uint16_t columns[Cols]{};
        // A mean can fall in a quiet gap between unrelated objects.
        bool crosses(int center) const {
            constexpr int radius = Cols/20;
            int weight = 0;
            for (int i = std::max(0,center-radius); i <= std::min(Cols-1,center+radius); ++i)
                weight += columns[i];
            return 16*weight >= mass;
        }
        static_assert(int64_t(64)*(Rows/3+1)*(Cols-1)*Cols*(2*Cols-1)/6 < INT32_MAX,
                      "motion moment needs a wider accumulator");
        void add(int i, int delta) {
            const int w = std::min(64, std::max(0, delta-20));
            columns[i] += w;
            mass += w;
            moment += w*i;
            square += w*i*i;
        }
        float mean() const { return float(moment)/mass; }
        float variance() const { return float(square)/mass-mean()*mean(); }
    };
    // Hand a crossing over as a unit only if it has traversed the middle
    // of the overlap and the previous seam would be in its way. The state
    // holds no images. It never delays rendering or alters the lens maps.
    struct Crossing {
        int entry = 0, remaining = 0, hold = 0;
        float bias = 0;

        void observe(const Motion &rear, const Motion &side, const Band &band, int cut) {
            constexpr int window = 9;
            constexpr float width = Cols*.30f;
            if (remaining && !--remaining) entry = 0;
            if (rear.mass > Cols*Rows/6 && side.mass > Cols*Rows/6 &&
                std::abs(rear.mean()-side.mean()) < width &&
                std::max(rear.variance(),side.variance()) < width*width) {
                const float mid = .5f*(band.first+band.last);
                const float span = band.last-band.first;
                const float delta = .5f*(rear.mean()+side.mean()) - mid;
                if (entry && entry*delta < -.015f*span && !hold &&
                    (cut-Start-Step*mid)*entry < 0 &&
                    rear.crosses(int(mid)) && side.crosses(int(mid))) {
                    bias = entry;
                    hold = window;
                    entry = remaining = 0;
                    return;
                }
                if (std::abs(delta) > .075f*span) {
                    entry = delta > 0 ? 1 : -1;
                    remaining = window;
                }
            } else {
                entry = remaining = 0;
            }
            if (hold) --hold;
            else bias = std::copysign(std::max(0.f, std::abs(bias)-.055f),bias);
        }
    } crossing_;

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

    static void outlines(const Band &r, const Line &a, const Line &b, const uint8_t *back, const uint8_t *mirror,
                         Outline &rear, Outline &side) {
        // Look beyond the allowed cuts to include partially visible contours.
        rear = outline(r.rear, 1, std::min(Cols-2, r.last+2*Margin));
        side = outline(r.side, std::max(1, r.first-2*Margin), Cols-2);
        if (!rear.peak && !side.peak) return;
        // A large disparity can put one copy outside the cut search. Only
        // extend the visible edge of that lens. Do not enlarge the region
        // where a cut can actually be made.
        constexpr int pad = Reach/Step;
        if ((!rear.peak || rear.first <= 2) && side.peak) {
            uint8_t row[Cols+pad];
            std::copy_n(r.rear, Cols, row+pad);
            for (int i = 0; i < pad; ++i) row[i] = a.read<1>(back, Start + (i-pad)*Step);
            rear = outline(row, 1, std::min(Cols-2, r.last+2*Margin)+pad);
            rear.first -= pad;
            rear.last -= pad;
        } else if (!side.peak || side.last >= Cols-3) {
            uint8_t row[Cols+pad];
            std::copy_n(r.side, Cols, row);
            for (int i = Cols; i < Cols+pad; ++i) row[i] = b.read<1>(mirror, Start + i*Step);
            side = outline(row, std::max(1, r.first-2*Margin), Cols+pad-2);
        }
    }

    // Vertical parallax can put the two silhouettes on different rows.
    // Require a consistent edge in each lens before pairing nearby rows.
    static Outline representative(const Outline *edges, int lo, int hi) {
        Outline best{};
        for (int i = lo; i <= hi; ++i)
            if (edges[i].mass() > best.mass()) best = edges[i];
        int support = 0;
        for (int i = lo; i <= hi; ++i) {
            const auto &edge = edges[i];
            support += edge.peak * best.peak > 0 && std::abs(best.first-edge.first) <= 1 &&
                       std::abs(best.last-edge.last) <= 1;
        }
        return support >= 3 ? best : Outline{};
    }

    Span protectedSpan(const Band &r, Outline rear, Outline side) const {
        const int lo = std::min(rear.first, side.first)-Margin;
        const int hi = std::max(rear.last, side.last)+Margin;
        // Rear pixels precede the cut, mirror pixels follow it. If the
        // mirror image comes first, a cut in the gap hides both copies.
        // Favour the same lens on every opening while that route fits.
        const bool clipped = wide_ > 0 && rear.first+Margin >= r.last && rear.last >= r.last && lo >= r.first;
        if (!rear.matches(side, wide_ > 0, clipped)) return {};
        if (hi <= r.last || (side.first < rear.first && !clipped)) return {lo, hi, true};
        // If neither side has space to go around both, minimise the
        // overlap with the unwanted copy, staying inside both lenses.
        return {lo, hi, hi-r.last < r.first-lo};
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
        Motion rearMotion, sideMotion;
        float preference[Rows];
        Outline backEdges[Rows], mirrorEdges[Rows];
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
                    const int da = i <= r.last ? std::abs(u-r.rear[i]) : 0;
                    const int db = i >= r.first ? std::abs(v-r.side[i]) : 0;
                    change = std::max(da,db);
                    if (j >= Rows/3 && j < 2*Rows/3) {
                        rearMotion.add(i,da);
                        sideMotion.add(i,db);
                    }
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
            outlines(r, a, b, back, mirror, backEdges[j], mirrorEdges[j]);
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
        if (history_)
            crossing_.observe(rearMotion,sideMotion,band_[Rows/2],cuts_[Rows/2]);
        // Require local support. An isolated flat scanline should not
        // suddenly pull the path across a textured neighbourhood.
        for (int j = 0; j < Rows; ++j) {
            float sum = 0;
            const int lo = std::max(0, j-5), hi = std::min(Rows-1, j+5);
            for (int i = lo; i <= hi; ++i) sum += preference[i];
            const float mean = sum / (hi-lo+1);
            auto &r = band_[j];
            Outline backEdge = backEdges[j], mirrorEdge = mirrorEdges[j];
            if (wide_ && (backEdge.peak || mirrorEdge.peak)) {
                backEdge = representative(backEdges, lo, hi);
                mirrorEdge = representative(mirrorEdges, lo, hi);
            }
            r.protect = protectedSpan(r, backEdge, mirrorEdge);
            const float weight = std::copysign(lens::smooth((std::abs(mean) - .35)/.45), mean);
            // A brief drop in texture should not swap lenses in a flat area.
            // Give a new foreground immediate priority.
            if (history_ && weight*r.preference >= 0 && std::abs(weight) < std::abs(r.preference))
                r.preference += .25f*(weight-r.preference);
            else r.preference = weight;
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
    int activity(int j, int *columns, int *prefix) const {
        const int first = j ? j+Radius : 0;
        for (int y = first; y <= j+Radius && y < Rows; ++y)
            for (int i = 0; i < Cols; ++i) columns[i] += band_[y].activity[i];
        if (j > Radius)
            for (int i = 0; i < Cols; ++i) columns[i] -= band_[j-Radius-1].activity[i];
        prefix[0] = 0;
        int occupied = 0;
        for (int i = 0; i < Cols; ++i) {
            prefix[i+1] = prefix[i] + columns[i];
            occupied += columns[i] > 0;
        }
        return occupied;
    }

    static int splitCost(const int *mass, int i) {
        constexpr int span = Reach / Step;
        const int before = mass[i+3] - mass[std::max(0, i-span)];
        const int after = mass[std::min(Cols-1, i+span)+1] - mass[i-2];
        return std::min(before, after);
    }

    // Avoid cutting an outline, but bound its influence in textured scenes.
    // Penalise jitter around the previous path. A larger jump can clear an
    // object. Resist large changes outside the local search radius.
    static float pathPenalty(int split, int motion, float inertia, int limit) {
        const float risk = .10f*split;
        const float beyond = std::max(0, std::abs(motion)-limit);
        const float jitter = .020f*std::min(40*40, motion*motion);
        return MaxSplitCost*risk/(MaxSplitCost+risk) + jitter + inertia*motion*motion + .125f*beyond*beyond;
    }

    // Check whether a strong vertical edge near the road also extends
    // into the upper field. Reuse this pair's coarse luminance samples.
    // A short bollard alone must not redirect the entire skyline.
    int uprightEdge(bool rear) const {
        constexpr int first = Rows*8/15, last = Rows*11/15, upper = Rows/6;
        constexpr int radius = Reach/(4*Step) + 1;
        int score[Cols]{};
        for (int j = first; j < last; ++j) {
            const auto &r = band_[j];
            const auto &line = rear ? r.rear : r.side;
            const int end = rear ? r.last+1 : Cols-1;
            for (int i = rear ? 1 : r.first; i < end; ++i)
                score[i] += std::min(56, gradient(line, i));
        }
        int pos = 0, high = 26*3*(last-first);
        for (int i = 2; i < Cols-2; ++i) {
            const int value = score[i-1] + score[i] + score[i+1];
            if (value > high) { pos = i; high = value; }
        }
        if (!pos) return 0;
        int previous = 0;
        for (int i = std::max(1,pos-radius); i <= std::min(Cols-2,pos+radius); ++i) {
            int sum = 0;
            for (int j = 0; j < upper; ++j) {
                const auto &r = band_[j];
                sum += std::min(56, gradient(rear ? r.rear : r.side, i));
            }
            // In glare an edge can spread across adjacent samples. Require
            // support from both columns for a weaker upper continuation.
            if (sum > 18*upper || sum+previous > 30*upper) return Start + pos*Step;
            previous = sum;
        }
        return 0;
    }

    // A vehicle or pole can extend over much of the image height.
    // Pick one side of its vertical edge for the whole path.
    struct Upright {
        int side, back;
        bool pair;
        float together;

        Upright(int mirror, int rear) : side(mirror), back(rear) {
            const int separation = std::abs(back-side);
            pair = back && side && separation <= Reach;
            // When the two edges meet, clear the nearer silhouette first.
            // Let the background follow as the projections move apart.
            together = pair ? 1-lens::smooth((separation/double(Reach)-.1)/.18) : 0;
        }

        float guide(float target, double near) const {
            constexpr float pivot = Start + Step*Cols/2 - .1f*Reach;
            if (side >= pivot) {
                const int firstEdge = pair ? std::min(side,back) : side;
                // Leave room for overhangs. Where the edges coincide, a
                // narrower clearance keeps the distant background in place.
                const double margin = .5 - .2*together*(1-near);
                target = std::min(target, float(firstEdge-margin*Reach));
            } else if (side) {
                const int lastEdge = pair ? std::max(side,back) : side;
                target = std::max(target, float(lastEdge+0.75*Reach));
                const double margin = .24 + .06*near;
                target += together*(1-.55*near)*(lastEdge+margin*Reach-target);
            } else if (back) {
                // The mirror may already have left the common footprint.
                if (back > pivot+.6*Reach) target = std::min(target,float(back-.55*Reach));
                else target = std::max(target,float(back+.55*Reach));
            }
            return target;
        }
    };

    // Minimise the accumulated disagreement along one continuous path.
    void chooseSeam() {
        const Upright upright = wide_ == 1 ? Upright(uprightEdge(false), uprightEdge(true)) : Upright(0, 0);
        if (wide_ < 1) {
            const float coverage = sideCoverage();
            const float rate = coverage > coverage_ ? .8f : .6f;
            coverage_ = history_ ? coverage_ + rate * (coverage - coverage_) : coverage;
        }
        const float splitWeight = (1+wide_)*MaxSplitCost/2;
        float costs[2][Cols] = {};
        int columns[Cols] = {};
        for (int j = 0; j < Rows; ++j) {
            const auto &r = band_[j];
            const int y = j*Step + 1;
            const double z = lens::altitude(y);
            float target;
            // Ease the transition between the high and low anchors over
            // a common span, even when the preferred lens changes rapidly.
            if (wide_ == 1) target = r.anchor;
            else if (left_) target = 412 + 165*lens::smooth(.5 + (z-82)/Reach)*(1-coverage_);
            else {
                const double h = soft_ + (1-soft_) * lens::smooth(.5 + (z+35)/Reach);
                target = 382 + 156*h - 56*coverage_*lens::smooth((z+45)/46);
            }
            // Keep the previous path while the grids settle. Move the
            // preferred cut at the same rate as the overlap changes.
            if (wide_ > 0 && wide_ < 1) target += wide_*(r.anchor-target);
            const double near = 1-wide_*lens::smooth((H*.435-y)/(H*.10));
            const float priority = near*std::abs(r.preference)*lens::smooth((z+115)/30);
            const float edge = r.preference > 0 ? Start + Step*r.first + 8 : Start + Step*r.last - 8;
            const float move = std::abs(crossing_.bias)*lens::smooth((H*.26f - std::abs(y-H/2))/(H*.13f));
            const float bound = Start+Step*(crossing_.bias > 0 ? r.last:r.first);
            const float destination = bound + (crossing_.bias > 0 ? -1:1)*Step*(r.last-r.first)*.36f;
            target += move*(destination-target)*near;
            // The upper field often shows two displaced copies of the skyline.
            // Keep the handover stable there even when a lower object crosses.
            const float sky = r.room*lens::smooth((H*.40f-y)/(H*.14f));
            target += sky*(Start+Step*r.last-Reach/3-target);
            target = upright.guide(target, near);
            const float nominal = target + (edge - target) * priority;
            const float weight = (.008 + .085*wide_) + .025*soft_*lens::smooth((-z-8)/45)
                               + .035*priority + .08f*move + .05f*sky;
            const auto prev = costs[1-j%2];
            auto row = costs[j%2];
            std::fill(row, row+Cols, 1e9f);
            const int first = j ? band_[j-1].first : r.first;
            const int last = j ? band_[j-1].last : r.last;
            int mass[Cols+1];
            const int occupied = activity(j, columns, mass);
            // When the whole window is busy, favour the previous path.
            const float mean = mass[Cols] / float(Cols*(2*Radius+1));
            // Discourage large jumps sooner when both outer thirds are
            // busy. Leave space to step past a single moving contour.
            constexpr int third = Cols/3;
            const int quieter = std::min(mass[third], mass[Cols]-mass[Cols-third]);
            const float busy = quieter / float(third*(2*Radius+1));
            // Only damp motion spread across the view. Two displaced
            // outlines can have high contrast but occupy few columns.
            const float background = lens::smooth(4.*occupied/Cols - 1);
            const float inertia = .003f + .024f*lens::smooth(mean/12)
                                + .045f*background*(1-wide_)*(1-move)*(1-r.room);
            const int limit = Reach - int((Reach*2/3)*lens::smooth((busy+mean)/5.f));
            // Adjacent candidates share a five-sample neighbourhood.
            // Accumulate the mismatch once per column.
            int sums[Cols+1];
            sums[r.first-2] = 0;
            for (int k = r.first-2; k <= r.last+2; ++k) {
                sums[k+1] = sums[k] + 4*std::abs(r.rear[k] - r.side[k]) +
                            std::max(gradient(r.rear,k), gradient(r.side,k));
            }
            const float inertiaScale = (1.f-move)*(upright.side ? .13f : 1.f);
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
                const int motion = history_ ? int((x - cuts_[j])*inertiaScale) : 0;
                const float diff = (sums[i+3] - sums[i-2]) * .25f;
                const float penalty = pathPenalty(splitCost(mass, i), motion, inertia, limit);
                row[i] = best + diff*.23f + weight*(x-nominal)*(x-nominal) +
                         (1-std::abs(r.preference))*penalty;
            }
            // Only a coherent group in this pair can override path history.
            const Span p = protection(j);
            band_[j].protectedRow = p.hi != 0;
            if (p.hi) {
                const int edge = p.rear ? std::min(r.last, p.hi) : std::max(r.first, p.lo);
                const int step = p.rear ? -1 : 1;
                for (int i = edge+step; i >= r.first && i <= r.last; i += step)
                    row[i] += splitWeight * (5 + std::abs(i-edge));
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
            float sum = 0, squares = 0;
            const int lo = std::max(0,j-16), hi = std::min(Rows-1,j+16);
            for (int m = lo; m <= hi; ++m) {
                const float value = band_[m].exposure;
                sum += value;
                squares += value*value;
            }
            // With room to hold the background still, a passing silhouette
            // can bias the measured exposure long before it reaches the cut.
            // Trust the correction only where neighbouring rows agree.
            const float mean = sum/(hi-lo+1);
            const float variance = std::max(0.f, squares/(hi-lo+1) - mean*mean);
            constexpr float range = 28.f;
            const float confidence = 1 - band_[j].room * variance/(range*range + variance);
            level[j] = int(mean * lens::smooth((2*range - std::abs(mean))/range) * confidence);
        }
        for (int y = 0; y < H; ++y) {
            const int v = std::max(0,y-1), k = v/Step, n = std::min(k+1, Rows-1), f = v%Step;
            int candidate = (smooth[k]*(Step-f) + smooth[n]*f + 1) / Step;
            const auto &r = band_[y/Step];
            // With enough overlap, hold the skyline and road steady
            // while the centre switches lenses around a passing vehicle.
            // Never pull the path back across a protected silhouette.
            if (r.room && !r.protectedRow) {
                const float upper = lens::smooth((H*.47-y)*anchorScale_/(H*.11));
                const float lower = lens::smooth((y-H*.625)*anchorScale_/(H*.25));
                const int anchor = Start + Step*(r.first+(r.last-r.first)*(upper ? .55 : .5));
                candidate += int((anchor-candidate)*r.room*(upper+lower)*(1-.25f*std::abs(r.preference)));
            }
            // Smoothing a jump across an object would put the cut back
            // through it. Limit interpolation to nearby paths.
            const int motion = history_ ? seam_[y]-candidate : 0;
            const float strength = std::max(0.f, std::min(1.f, 2.f - std::abs(motion)*(4.f/Reach)));
            const int cut = candidate + int(motion*strength*(1-std::abs(r.preference))/3);
            seam_[y] = std::max(Start+r.first*Step,std::min(Start+r.last*Step,cut));
            const int shift = (level[k]*(Step-f) + level[n]*f) / Step;
            balance_[y] = history_ ? (balance_[y]+shift)/2 : shift;
        }
    }

public:
    explicit Seam(bool left) : left_(left) {}
    void bounds(const Mesh &rear, const Mesh &side, float wideFraction) {
        // A new projection moves the samples even for a static scene.
        crossing_ = {};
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
            // then favour the mirror for nearby objects.
            r.room = (1-wide_)*lens::smooth(((r.last-r.first)*Step-2*Reach)/double(Reach));
            if (wide_) {
                const int center = Start + Step*(r.first + int((r.last-r.first)*.32));
                const float upper = lens::smooth((.48*H - (j*Step+1))/(H*.2));
                r.anchor = center + upper*(Start + Step*(r.first+.99*(r.last-r.first)) - center);
            }
        }
        // Only tighten the background transition if the middle of the
        // overlap covers the search band. Ramp over one projection cell.
        const auto &middle = band_[Rows/2];
        const int unused = (middle.first-2) + (Cols-3-middle.last);
        anchorScale_ = 1 + lens::smooth(1.-double(unused*Step)/lens::Grid);
    }
    void update(const Mesh &rear, const Mesh &side, const uint8_t *back, const uint8_t *mirror) {
        sample(rear, side, back, mirror);
        chooseSeam();
    }
    void reset() { history_ = false; crossing_ = {}; }
    int cut(int y) const { return seam_[y]; }
    int level(int y) const { return balance_[y]; }
};
} // namespace fusion
