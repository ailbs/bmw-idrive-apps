// SPDX-License-Identifier: GPL-3.0-or-later
#pragma once

#include "video_profile.h"
#include "decoder_msdk.h"
#include "packet_queue.h"
#include "rtp_h264.h"

// Each nonzero request has its own RTP assembly and MSDK reference surfaces.
// The request identifies the local capture interval, not the camera's SEI.
class Stream {
public:
    Stream(const char *device, woc::Decoder::FrameSink output) : device_(device), output_(output) {}

    bool select(int request, std::string *error) {
        request_ = request;
        stale_ = false;
        sawSps_ = false;
        rtp_ = woc::RtpH264();
        decoder_.shutdown();
        return !request || decoder_.init(device_, video::Width, video::Height, 0, false, error);
    }

    // A fresh decoder ignores dependent slices until a sequence header.
    bool hasSequenceHeader() const { return sawSps_; }

    bool push(const woc::PacketQueue::Packet &packet, std::string *error) {
        if (!request_ || packet.source != request_) return true;
        if (packet.waited_us > 120000) {
            stale_ = true;
            return true;
        }
        if ((stale_ || packet.dropped) && !select(request_, error)) return false;
        bool ok = true;
        const auto sink = [&](const uint8_t *nal, size_t size, bool end) {
            if (!ok) return;
            if (size && (nal[0] & 0x1f) == 7) sawSps_ = true;
            // A static scene still needs fresh frames for the display watchdog.
            decoder_.forget_last();
            ok = decoder_.feed_nal(nal, size, output_, error, end);
        };
        rtp_.push(packet.data.data(), packet.data.size(), sink);
        return ok;
    }

private:
    const char *device_;
    woc::Decoder::FrameSink output_;
    int request_ = 0;
    bool stale_ = false;
    bool sawSps_ = false;
    woc::Decoder decoder_;
    woc::RtpH264 rtp_;
};
