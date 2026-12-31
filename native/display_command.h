// SPDX-License-Identifier: GPL-3.0-or-later
#pragma once

#include "video_profile.h"
#include <cstdint>

namespace display {
constexpr int64_t StallMs = 350;

// SC05. Request IDs occupy the low 27 bits. Negative words acknowledge
// preparation. Positive replies describe a frame or a renderer event.
constexpr int32_t Event = 0x08000000;
constexpr int32_t Centre = 0x40000000;

// Bits 28–29 follow the bridge's RVBE order. An event carries the same
// state as a frame but cannot refresh the last camera picture timestamp.
enum class ClusterState : int32_t { Waiting = 0, Visible = 1, Full = 2, Unavailable = 3 };
constexpr int32_t clusterReply(int32_t request, ClusterState state, bool event) {
    return request | (static_cast<int32_t>(state) << 28) | (event ? Event : 0);
}

struct Command {
    int32_t id;
    uint32_t bridge;
    char side;
    char level;
    uint16_t phase_ms;
    int32_t fusion = 0; // 0 = side only, 'L'/'R' = that side fused with rear.

    bool valid() const {
        if (id <= -Event || id >= Event) return false;
        if (fusion && (!id || (fusion != 'L' && fusion != 'R') || (side && side != fusion))) return false;
        if (id <= 0) return !bridge && !side && !level && !phase_ms;
        if (!side) return !level && !phase_ms;
        return (side == 'L' || side == 'R') && level >= '1' && level <= '4' && phase_ms < video::FlashMs;
    }
};
static_assert(sizeof(Command) == 16, "SC05 command layout");

class Lease {
public:
    void renew(const Command &cmd, int64_t now) {
        expires_ = now + 700000;
        side = cmd.side;
        steady_ = cmd.level == '1';
        since_ = now / 1000 - cmd.phase_ms;
    }
    bool expired(int64_t now) const { return now >= expires_; }
    double brightness(int64_t now) const {
        if (!side) return 0;
        if (steady_) return 1;
        return video::Flash[(now / 1000 - since_) % video::FlashMs];
    }
    char side = 0;
private:
    bool steady_ = false;
    int64_t expires_ = 0, since_ = 0;
};
} // namespace display
