// SPDX-License-Identifier: GPL-3.0-or-later
#pragma once

#include "cluster_output.h"
#include "display_command.h"

namespace cluster {
// The decoder owns the display connection. Renderer events can change
// visibility but must never extend the deadline for a real camera frame.
class Session {
public:
    explicit Session(const std::string &path) : output_(path) {}

    void select(const display::Command &cmd, int64_t now) {
        output_.close();
        request_ = cmd.id > 0 && !cmd.bridge ? cmd.id : 0;
        last_ = resume_ = 0;
        reported_ = ClusterState::Waiting;
        if (request_) lease_.renew(cmd, now);
    }

    bool renew(const display::Command &cmd, int64_t now) {
        if (cmd.bridge || cmd.id != request_) return false;
        lease_.renew(cmd, now);
        return true;
    }

    int32_t poll(int64_t now, bool commandComplete) {
        if (!last_ || reported_ == ClusterState::Unavailable) return 0;
        // Client::poll also flushes queued video. A split command may be a
        // stop. Keep the expiry clock running without flushing queued frames.
        if (!expire(now) && commandComplete) output_.poll(now / 1000);
        return notice(true);
    }

    int32_t frame(std::vector<uint8_t> *atlas, int64_t now) {
        if (!request_ || reported_ == ClusterState::Unavailable || now < resume_) return 0;
        // A hardware wait may span the entire no-frame deadline.
        if (last_ && expire(now)) return notice(true);
        if (!last_ && lease_.expired(now)) return 0;
        last_ = now;
        output_.frame(atlas, lease_.side, lease_.brightness(now), now / 1000);
        return notice(false);
    }
private:
    bool expire(int64_t now) {
        // Check both clocks before poll or frame can flush an old picture.
        if (!lease_.expired(now) && now - last_ <= display::StallMs * 1000 &&
            !output_.stalled(now / 1000, display::StallMs)) return false;
        output_.close();
        last_ = 0;
        resume_ = now + 120000;
        return true;
    }
    int32_t notice(bool event) {
        const auto state = output_.status();
        if (event && reported_ == state) return 0;
        reported_ = state;
        return display::clusterReply(request_, state, event);
    }
    Output output_;
    display::Lease lease_;
    int32_t request_ = 0;
    int64_t last_ = 0, resume_ = 0;
    ClusterState reported_ = ClusterState::Waiting;
};
} // namespace cluster
