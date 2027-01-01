// SPDX-License-Identifier: GPL-3.0-or-later
#pragma once

#include "decoder_msdk.h"
#include "mosaic_tag.h"
#include "side_rear.h"
#include <algorithm>
#include <array>
#include <cstdio>
#include <string>
#include <vector>

namespace fusion {
struct Frame {
    uint32_t serial = 0, ticks = 0;
    int64_t arrived = 0;
    int tag = 0;
    bool permitsSide() const { return !tag || sideView(tag); }
    // 60 ms on both the 90 kHz RTP clock (including wrap) and the receiver.
    enum class Gap { None, Sequence, Rtp, Arrival };
    Gap gapFrom(const Frame &prior) const {
        const uint32_t elapsed = ticks - prior.ticks;
        const int64_t gap = arrived - prior.arrived;
        if (serial != prior.serial + 1) return Gap::Sequence;
        if (!elapsed || elapsed > 5400) return Gap::Rtp;
        if (gap < 0 || gap > 60000) return Gap::Arrival;
        return Gap::None;
    }
};

// Decode may hold, skip or reorder pictures. Index the actual submitted
// access units by the same sequence-local serial that MSDK carries back.
class Origins {
public:
    void submit(uint32_t serial, uint32_t ticks, int64_t arrived, const uint8_t *unit, size_t size) {
        if (serial == 1) {
            frames_ = {};
            requireOrigin_ = false;
        }
        latest_ = serial;
        auto &frame = frames_[serial % frames_.size()];
        frame = {serial, ticks, arrived, mosaicTag(unit, size)};
        if (!frame.permitsSide()) requireOrigin_ = true;
    }
    Frame at(int held) const {
        if (held < 0 || unsigned(held) >= frames_.size() || unsigned(held) >= latest_) return {};
        const auto serial = latest_ - held;
        const auto &frame = frames_[serial % frames_.size()];
        return frame.serial == serial ? frame : Frame{};
    }
    bool missingTimestamp(const woc::VideoFrame &f) const {
        return f.held < 0 || (requireOrigin_ && f.output_held < 0);
    }
    bool permitsSide(const woc::VideoFrame &f) const {
        if (!requireOrigin_) return true;
        const auto frame = at(f.held);
        return frame.serial && f.output_held == f.held && frame.permitsSide();
    }
private:
    std::array<Frame, 8> frames_{};
    uint32_t latest_ = 0;
    bool requireOrigin_ = false;
};

// One outstanding decoded surface, never a queue of pairs. A discontinuity
// invalidates both the spare picture and the previous seam.
class Pair {
public:
    explicit Pair(bool left) : pixels(video::FrameBytes), projection_(left), spare_(video::FrameBytes) {}
    std::vector<uint8_t> pixels;

    struct Counts {
        unsigned guard = 0, stale = 0, expired = 0;
        unsigned source = 0, replay = 0, tag = 0, same = 0, seq = 0, rtp = 0, gap = 0;
        int64_t maxAgeUs = 0;
    };
    const Counts &counts() const { return counts_; }

    // A decode sequence restarts on gaps and source changes. Keep each
    // sender's last output until this request ends, including A -> B -> A.
    // Slots without a published pair can be reused by the next sender.
    void restart(uint32_t ssrc) {
        discard();
        for (current_ = 0; current_ < sources_.size(); ++current_) {
            auto &source = sources_[current_];
            if (source.ssrc == ssrc || !source.published.serial) {
                source.ssrc = ssrc;
                break;
            }
        }
    }

    void discard() {
        previous_ = {};
        projection_.reset();
    }

    // Every input must advance past the newest picture already shown.
    // Unsigned half-range ordering permits a normal 32-bit RTP wrap.
    int64_t push(Frame frame, std::vector<uint8_t> &atlas, int64_t after, int64_t now) {
        // Never evict a known clock to admit an untracked source.
        if (current_ == sources_.size()) {
            ++counts_.source;
            return 0;
        }
        // Check the pending frame even if both frames have expired. A
        // pre-guard arrival is never attributed to slow decoding.
        const auto fresh = [&](const Frame &f, unsigned &late) {
            if (f.arrived < after) {
                ++counts_.guard;
                return false;
            }
            const auto age = now - f.arrived;
            counts_.maxAgeUs = std::max(counts_.maxAgeUs, age);
            if (age <= 120000) return true;
            ++late;
            return false;
        };
        const bool pending = previous_.tag && fresh(previous_, counts_.expired);
        auto &published = sources_[current_].published;
        const uint32_t advance = frame.ticks - published.ticks;
        if (!fresh(frame, counts_.stale)) {
            discard();
            return 0;
        }
        if (!mosaicView(frame.tag)) {
            ++counts_.tag;
            discard();
            return 0;
        }
        if (published.serial && (!advance || advance >= 0x80000000u)) {
            ++counts_.replay;
            discard();
            return 0;
        }
        if (pending && matches(frame)) {
            const auto started = previous_.arrived;
            const bool rearFirst = previous_.tag == 9;
            previous_ = {};
            published = frame;
            pixels.resize(video::FrameBytes);
            projection_.render(rearFirst ? spare_.data() : atlas.data(),
                               rearFirst ? atlas.data() : spare_.data(), pixels.data());
            return started;
        }
        if (previous_.tag || (published.serial && frame.gapFrom(published) != Frame::Gap::None)) discard();
        previous_ = frame;
        spare_.swap(atlas);
        return 0;
    }

private:
    bool matches(const Frame &frame) {
        if (previous_.tag == frame.tag) {
            ++counts_.same;
            return false;
        }
        switch (frame.gapFrom(previous_)) {
        case Frame::Gap::None: return true;
        case Frame::Gap::Sequence: ++counts_.seq; break;
        case Frame::Gap::Rtp: ++counts_.rtp; break;
        case Frame::Gap::Arrival: ++counts_.gap; break;
        }
        return false;
    }
    Counts counts_;
    Projection projection_;
    struct Source {
        uint32_t ssrc = 0;
        Frame published;
    };
    std::array<Source, 8> sources_{};
    size_t current_ = 0;
    Frame previous_;
    std::vector<uint8_t> spare_;
};

// Lives only for the active fused request, on the decoder thread. Keep
// camera layout and pairing policy out of RTP, MSDK and screen control.
class Capture {
public:
    Capture(bool left, int request, int64_t started)
        : pair_(left), request_(request), started_(started), side_(left ? 'L' : 'R') {}
    std::string report() const {
        std::string line = "Fusion request=" + std::to_string(request_) + " side=" + side_;
        line.reserve(240);
        const auto field = [&](const char *name, int64_t value) {
            line += name;
            line += std::to_string(value);
        };
        field(" rear=", rear_);
        field(" sides=", sides_);
        field(" unknown=", unknown_);
        field(" unmatched=", unmatched_);
        field(" layout=", layout_);
        field(" pairs=", pairs_);
        if (pairs_) {
            field(" firstMs=", firstMs_);
            field(" gapUs=", gapUs_);
        }
        const auto &c = pair_.counts();
        field(" guard=", c.guard);
        field(" stale=", c.stale);
        field(" expired=", c.expired);
        field(" maxAgeUs=", c.maxAgeUs);
        if (c.source) field(" source=", c.source);
        if (c.replay) field(" replay=", c.replay);
        if (c.tag) field(" tag=", c.tag);
        if (c.same) field(" same=", c.same);
        if (c.seq) field(" seq=", c.seq);
        if (c.rtp) field(" rtp=", c.rtp);
        if (c.gap) field(" gap=", c.gap);
        return line;
    }
    void submitted(Frame frame, uint32_t ssrc) {
        if (frame.serial == 1) pair_.restart(ssrc);
        if (frame.tag == 9) ++rear_;
        else if (frame.tag == 10) ++sides_;
        else ++unknown_;
    }
    int64_t compose(const woc::VideoFrame &f, Frame frame, int64_t after, int64_t now) {
        // Two adjacent 4:3 views. A scaled atlas alone cannot prove the
        // input geometry, or that VPP returned the same decoded surface.
        if (!f.source_h || f.source_w * 3 != f.source_h * 8) {
            ++layout_;
        } else if (!frame.serial || f.output_held != f.held) {
            ++unmatched_;
        } else {
            const auto older = pair_.push(frame, *f.atlas, after, now);
            if (older && !pairs_++) {
                firstMs_ = (now - started_) / 1000;
                gapUs_ = frame.arrived - older;
                std::fprintf(stderr, "First fusion request=%d gap_us=%lld elapsed_ms=%lld\n",
                             request_, (long long)gapUs_, (long long)firstMs_);
            }
            return older;
        }
        pair_.discard();
        return 0;
    }
    std::vector<uint8_t> &pixels() { return pair_.pixels; }

private:
    Pair pair_;
    const int request_;
    const int64_t started_;
    const char side_;
    int64_t firstMs_ = 0, gapUs_ = 0;
    unsigned rear_ = 0, sides_ = 0, unknown_ = 0, unmatched_ = 0, layout_ = 0, pairs_ = 0;
};
} // namespace fusion
