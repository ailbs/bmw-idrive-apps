// SPDX-License-Identifier: GPL-3.0-or-later
#pragma once

#include "centre_ring.h"
#include "display_command.h"
#include <cstdio>

namespace centre {
class Output {
public:
    // A failed centre writer must not redirect this request to the cluster.
    bool active() const { return bridge_ != 0; }

    void select(const display::Command &cmd, int64_t now) {
        ring_.close();
        bridge_ = cmd.bridge;
        if (!active()) return;
        char path[128];
#ifdef TVA_HOST_TEST
        const char *dir = "../dist/native";
#else
        const char *dir = "/dev/shm";
#endif
        std::snprintf(path, sizeof path, "%s/mgu-video-turn-view-assist-%u-%d", dir, bridge_, cmd.id);
        // A cancelled request may already have been unlinked. Never fall
        // back to an atlas or retry a different file for this request.
        if (!ring_.open(path)) std::perror("Centre video open");
        renew(cmd, now);
    }

    bool renew(const display::Command &cmd, int64_t now) {
        if (cmd.bridge != bridge_) return false;
        lease_.renew(cmd, now);
        return true;
    }

    bool publish(const uint8_t *atlas, int64_t now) {
        return !lease_.expired(now) && ring_.publish(atlas, lease_.side, lease_.brightness(now));
    }
private:
    Ring ring_;
    uint32_t bridge_ = 0;
    display::Lease lease_;
};
} // namespace centre
