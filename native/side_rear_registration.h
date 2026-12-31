// SPDX-License-Identifier: GPL-3.0-or-later
#pragma once
#include "side_rear_alignment.h"
#include "side_rear_vertical.h"

namespace fusion {
// A short observation window per request. Only measurements are retained.
// Drawing never waits for a second pair. Once blending starts, the original
// grids are no longer needed and the search stops.
class Registration {
    using Mesh = lens::Mesh;
    using Offset = lens::Offset;
    using Tilt = lens::Tilt;
    static constexpr int Window = 12, Step = 2*lens::Grid;

    int probes_ = 0, steps_ = 0, votes_ = 0;
    Offset shift_{}, pending_{};
    Tilt tilt_{};

    bool confirm(const Alignment::Estimate &fit) {
        const Offset d = fit.shift;
        if (probes_ == 1 && fit.clear) {
            shift_ = d;
            return true;
        }
        // Require three compatible measurements before moving a visible
        // panorama. Reject isolated matches and changes of direction.
        if (!votes_ || d.wide() != pending_.wide() || std::abs(pending_.x-d.x) > 2*Step ||
            std::abs(pending_.y-d.y) > Step) {
            pending_ = d;
            tilt_ = {};
            votes_ = 0;
        }
        if (++votes_ < 3) return false;
        shift_ = d;
        return true;
    }

    bool observe(const Mesh &rear, const Mesh &side, const uint8_t *back, const uint8_t *mirror) {
        const auto fit = Alignment::estimate(rear, side, back, mirror);
        if (fit.shift.x || fit.shift.y) return confirm(fit);
        if (std::abs(fit.localY) <= Step) return false;

        // Parallax can move a nearby car sideways without changing the
        // height of the horizon. Only refine the vertical component here.
        const int dy = int(std::round(double(fit.localY)/Step))*Step;
        const auto t = VerticalAlignment::estimate(rear, side, back, mirror, {0,dy});
        if (std::abs(t.scale) < .125f) return false;
        if (!tilt_.last || pending_.y != dy || std::abs(tilt_.scale-t.scale) > .0625f) {
            pending_ = {0,dy};
            votes_ = 0;
            tilt_ = t;
            return false;
        }
        shift_.y = dy;
        tilt_.scale = (t.scale+tilt_.scale)/2;
        tilt_.start = (t.start+tilt_.start)/2;
        tilt_.end = (t.end+tilt_.end)/2;
        return true;
    }

    int duration() const {
        if (probes_ == 1) return 1;
        return shift_.x ? 16 : 8;
    }

public:
    float wideFraction() const {
        return shift_.wide() ? float(steps_)/duration() : 0.f;
    }

    void discardPending() {
        if (!steps_) {
            votes_ = 0;
            pending_ = {};
            tilt_ = {};
        }
    }

    bool update(Mesh &rear, Mesh &side, bool left, const uint8_t *back, const uint8_t *mirror) {
        if (!steps_) {
            if (probes_ == Window) return false;
            ++probes_;
            if (!observe(rear, side, back, mirror)) return probes_ == 1;
        }
        // No transition on the first picture. Later corrections enter
        // progressively, with a longer transition for horizontal shifts.
        if (steps_ == duration()) return false;
        const double fraction = double(++steps_)/duration();
        rear.build(left, true, shift_, tilt_, fraction);
        side.build(left, false, shift_, tilt_, fraction);
        return true;
    }
};
} // namespace fusion
