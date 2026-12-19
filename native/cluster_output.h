// SPDX-License-Identifier: GPL-3.0-or-later
#pragma once

#include "cluster_pixels.h"
#include "display_command.h"
#include "cluster_render/client.h"
#include <memory>

namespace cluster {
using display::ClusterState;
// One exclusive overlay per authorized side. The upstream client owns the
// socket, backoff, frame buffers and shared-memory negotiation.
class Output {
public:
    explicit Output(const std::string &path) : path_(path) {}
    void poll(int64_t now_ms);
    void frame(std::vector<uint8_t> *atlas, char side, double brightness, int64_t now_ms);
    ClusterState status() const;
    bool stalled(int64_t now_ms, int64_t limit_ms) const {
        return progress_ >= 0 && now_ms - progress_ > limit_ms;
    }
    void close();

private:
    enum class Picture { None, Sending, Live, Paused };
    void connect();
    void createLayer();
    void drop();
    void updatePicture();
    void checkConnection(int64_t now_ms);

    std::string path_;
    std::unique_ptr<cr::Client> client_;
    uint32_t ref_ = 0;
    uint64_t beforePicture_ = 0, written_ = 0;
    bool inactive_ = false;
    std::string layer_;
    Picture picture_ = Picture::None;
    ClusterState availability_ = ClusterState::Waiting;
    int64_t retry_ = 0, nextHidden_ = 0, progress_ = -1;
    double sx_ = 1;
    Warning warning_;
};
} // namespace cluster
