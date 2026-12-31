// SPDX-License-Identifier: GPL-3.0-or-later
#pragma once

#include "decoder_msdk.h"
#include "mosaic_tag.h"
#include "side_rear.h"
#include <array>
#include <cstdio>
#include <vector>

namespace fusion {
struct Frame {
    uint32_t serial = 0, ticks = 0;
    int64_t arrived = 0;
    int tag = 0;
    bool permitsSide() const { return !tag || sideView(tag); }
    // 60 ms on both the 90 kHz RTP clock (including wrap) and the receiver.
    bool adjacentTo(const Frame &prior) const {
        const uint32_t elapsed = ticks - prior.ticks;
        const int64_t gap = arrived - prior.arrived;
        return serial == prior.serial + 1 && elapsed && elapsed <= 5400 && gap >= 0 && gap <= 60000;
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

    void reset() {
        published_ = {};
        discard();
    }

    // Bad metadata or a gap breaks continuity, but only a new decoder
    // sequence can restart the source clock.
    void discard() {
        previous_ = {};
        projection_.reset();
    }

    // Every input must advance past the newest picture already shown.
    // Unsigned half-range ordering permits a normal 32-bit RTP wrap.
    int64_t push(Frame frame, std::vector<uint8_t> &atlas) {
        const uint32_t advance = frame.ticks - published_.ticks;
        if (!mosaicView(frame.tag) || (published_.serial && (!advance || advance >= 0x80000000u))) {
            discard();
            return 0;
        }
        if (previous_.tag && previous_.tag != frame.tag && frame.adjacentTo(previous_)) {
            const auto started = previous_.arrived;
            const bool rearFirst = previous_.tag == 9;
            previous_ = {};
            published_ = frame;
            pixels.resize(video::FrameBytes);
            projection_.render(rearFirst ? spare_.data() : atlas.data(),
                               rearFirst ? atlas.data() : spare_.data(), pixels.data());
            return started;
        }
        if (previous_.tag || (published_.serial && !frame.adjacentTo(published_))) discard();
        previous_ = frame;
        spare_.swap(atlas);
        return 0;
    }

private:
    Projection projection_;
    Frame previous_, published_;
    std::vector<uint8_t> spare_;
};

// Lives only for the active fused request, on the decoder thread. Keep
// camera layout and pairing policy out of RTP, MSDK and screen control.
class Capture {
public:
    Capture(bool left, int request, int64_t started)
        : pair_(left), request_(request), started_(started) {}
    ~Capture() {
        std::fprintf(stderr, "Fusion request=%d rear=%u sides=%u unknown=%u unmatched=%u layout=%u pairs=%u\n",
                     request_, rear_, sides_, unknown_, unmatched_, layout_, pairs_);
    }
    void submitted(Frame frame) {
        if (frame.serial == 1) pair_.reset();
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
        } else if (frame.arrived >= after && now - frame.arrived <= 120000) {
            const auto older = pair_.push(frame, *f.atlas);
            if (older && !pairs_++)
                std::fprintf(stderr, "First fusion request=%d gap_us=%lld elapsed_ms=%lld\n",
                             request_, (long long)(frame.arrived - older), (long long)((now - started_) / 1000));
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
    unsigned rear_ = 0, sides_ = 0, unknown_ = 0, unmatched_ = 0, layout_ = 0, pairs_ = 0;
};
} // namespace fusion
