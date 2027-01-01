// SPDX-License-Identifier: GPL-3.0-or-later
#pragma once

#include "video_profile.h"
#include "decoder_msdk.h"
#include "packet_queue.h"
#include "rtp_h264.h"
#include <cstring>

// Each nonzero request has its own RTP assembly and MSDK reference surfaces.
// The request identifies the local capture interval, not the camera's SEI.
class Stream {
public:
    Stream(const char *device, woc::Decoder::FrameSink output) : device_(device), output_(output) {}

    void onUnit(woc::Decoder::UnitSink sink) { decoder_.on_unit(std::move(sink)); }
    uint32_t timestamp() const { return rtp_.timestamp(); }
    uint32_t ssrc() const {
        return uint32_t(source_[0]) << 24 | uint32_t(source_[1]) << 16 |
               uint32_t(source_[2]) << 8 | source_[3];
    }
    int64_t arrived() const { return arrived_; }

    struct InputStats {
        unsigned queuedOut = 0, gaps = 0, bad = 0;
        uint64_t overflow = 0;
        bool sawSps = false;
    };
    const InputStats &stats() const { return stats_; }

    bool select(int request, std::string *error, bool strict = false) {
        stats_ = {};
        request_ = request;
        strict_ = strict;
        resetTransport();
        return resetDecoder(error);
    }

    bool hasSequenceHeader() const { return sawSps_; }

    bool push(const woc::PacketQueue::Packet &packet, std::string *error) {
        if (!request_ || packet.source != request_) return true;
        stats_.overflow += packet.dropped;
        if (packet.waited_us > 120000) {
            ++stats_.queuedOut;
            stale_ = true;
            return true;
        }
        const auto &data = packet.data;
        if (strict_ && data.size() >= 12 && haveSource_ && std::memcmp(source_, data.data() + 8, 4))
            stale_ = true;
        if (stale_ || packet.dropped) {
            resetTransport();
            // Strict streams feed nothing until an SPS. Joining halfway
            // through a fragmented picture must not reopen VA per fragment.
            if ((!strict_ || sawSps_) && !resetDecoder(error)) return false;
        }
        if (strict_ && !haveSource_ && data.size() >= 12) {
            std::memcpy(source_, data.data() + 8, 4);
            haveSource_ = true;
        }
        // An FU-A only calls the NAL sink on its last fragment.
        const auto previousArrival = arrived_;
        if (strict_ && !arrived_) arrived_ = packet.arrived_us;
        // Keep the synchronous RTP sink to two pointers so std::function
        // can store it inline instead of allocating on every datagram.
        struct Input {
            std::string *error;
            int64_t arrived;
            uint64_t dropped;
            bool ok;
        } input{error, packet.arrived_us, rtp_.stats().dropped, true};
        const auto sink = [this, &input](const uint8_t *nal, size_t size, bool end) {
            if (!input.ok || stale_) return;
            const int type = size ? nal[0] & 0x1f : 0;
            if (strict_) {
                // NalReader starts the next picture on SEI after a slice.
                // Do not carry a trailing tag into another RTP timestamp.
                if (rtp_.stats().dropped != input.dropped || (type == 6 && hasSlice_)) {
                    stale_ = true;
                    return;
                }
                if (type == 6) hasSei_ = true;
                if (type >= 1 && type <= 5) hasSlice_ = true;
                // With no slice, end_au would retain the tag. Drop decoder
                // input here so the new timestamp can still begin with SPS.
                if (end && hasSei_ && !hasSlice_ && sawSps_) input.ok = resetDecoder(input.error);
            }
            if (type == 7) stats_.sawSps = sawSps_ = true;
            if (!strict_ || sawSps_) {
                decoder_.forget_last();
                input.ok = decoder_.feed_nal(nal, size, output_, input.error, end);
            }
            if (strict_ && end) {
                // A timestamp change ends the previous picture on the first
                // packet of the next, which may itself be a fragment.
                arrived_ = rtp_.ended_by_marker() ? 0 : input.arrived;
                hasSei_ = hasSlice_ = false;
            }
        };
        const auto gaps = rtp_.stats().gaps;
        const auto duplicates = rtp_.stats().duplicates;
        const bool parsed = rtp_.push(data.data(), data.size(), sink, strict_);
        // A repeated marker cannot be the start of the next picture.
        if (strict_ && rtp_.stats().duplicates != duplicates) arrived_ = previousArrival;
        // on_gap suppressed every callback, including a possible new SPS.
        // Start the fresh assembler with this packet. Its first sequence
        // number cannot cause another gap.
        if (strict_ && rtp_.stats().gaps != gaps) {
            ++stats_.gaps;
            return push(packet, error);
        }
        if (strict_ && (!parsed || rtp_.stats().dropped != input.dropped)) {
            ++stats_.bad;
            stale_ = true;
        }
        return input.ok;
    }

private:
    void resetTransport() {
        stale_ = haveSource_ = hasSei_ = hasSlice_ = false;
        arrived_ = 0;
        rtp_ = woc::RtpH264();
        if (strict_) rtp_.on_gap = [this](const woc::RtpH264::Gap &) { stale_ = true; };
    }
    bool resetDecoder(std::string *error) {
        sawSps_ = false;
        if (!request_) {
            decoder_.shutdown();
            return true;
        }
        return decoder_.init(device_, video::Width, video::Height, 0, false, error);
    }

    const char *device_;
    woc::Decoder::FrameSink output_;
    InputStats stats_;
    int request_ = 0;
    bool stale_ = false, sawSps_ = false, strict_ = false, haveSource_ = false;
    bool hasSei_ = false, hasSlice_ = false;
    uint8_t source_[4]{};
    int64_t arrived_ = 0;
    woc::Decoder decoder_;
    woc::RtpH264 rtp_;
};
