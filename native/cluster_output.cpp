// SPDX-License-Identifier: GPL-3.0-or-later
#include "cluster_output.h"
#include <algorithm>
#include <cstdio>
#include <cstdlib>
#include <limits>

namespace cluster {
namespace {
bool dimension(const char *&p, unsigned &size) {
    if (*p < '1' || *p > '9') return false;
    char *end;
    auto n = std::strtoul(p, &end, 10);
    if (n > std::numeric_limits<unsigned>::max()) return false;
    p = end;
    size = n;
    return true;
}

bool mapSize(const std::string &targets, unsigned &w, unsigned &h) {
    const std::string list = "," + targets;
    const auto pos = list.find(",map:");
    if (pos == std::string::npos) return false;
    const char *p = list.c_str() + pos + 5;
    return dimension(p, w) && *p++ == 'x' && dimension(p, h) && (!*p || *p == ',');
}

bool capacity(const std::string &reason) {
    for (const std::string prefix : {"too many video buffers on the display", "too many video layers"}) {
        if (reason.compare(0, prefix.size(), prefix) == 0 &&
            (reason.size() == prefix.size() || reason[prefix.size()] == ' ')) return true;
    }
    return false;
}
} // namespace

void Output::connect() {
    client_ = std::make_unique<cr::Client>("turn-view-assist", path_);
    // Discard stale candidates before poll flushes the socket. Drop layers only after it returns.
    client_->on_layer = [this](uint32_t ref, const std::string &state, const std::string &reason) {
        if (!ref_ || ref != ref_) return;
        if (state == "error") {
            std::fprintf(stderr, "Cluster layer failed: %s\n", reason.c_str());
            availability_ = ClusterState::Unavailable;
            client_->discard_waiting_frame(ref);
        }
        layer_ = state;
        updatePicture();
    };
    client_->on_target = [this](const std::string &name, const std::string &state,
                                const std::string &, const std::string &) {
        if (name != "map") return;
        inactive_ = state == "parked" || state == "waiting" || state == "unavailable";
        updatePicture();
    };
    client_->on_error = [this](const std::string &op, uint32_t ref, const std::string &reason) {
        if (op != "layer" || !ref_ || ref != ref_ || availability_ != ClusterState::Waiting) return;
        std::fprintf(stderr, "Cluster layer refused: %s\n", reason.c_str());
        availability_ = capacity(reason) ? ClusterState::Full : ClusterState::Unavailable;
        client_->discard_waiting_frame(ref);
    };
}

void Output::createLayer() {
    cr::LayerOptions layer;
    if (!mapSize(client_->targets, layer.w, layer.h)) {
        std::fprintf(stderr, "Cluster map unavailable: %s\n", client_->targets.c_str());
        availability_ = ClusterState::Unavailable;
        return;
    }
    cr::VideoOptions options;
    options.w = video::Width;
    options.h = video::Height;
    options.fps = 30;
    options.stall_ms = 1000;
    if (client_->takes_fresh_ms()) options.fresh_ms = 250;
    layer.target = "map";
    layer.klass = "overlay";
    layer.exclusive = layer.contend = true;
    layer.guide_hold = false;
    const double x = double(layer.w) / options.w, y = double(layer.h) / options.h;
    sx_ = std::max(x, y) / x;
    layer.sx = sx_;
    layer.sy = std::max(x, y) / y;
    ref_ = client_->video(layer, options);
}

void Output::drop() {
    if (ref_) client_->drop(ref_);
    ref_ = 0;
    layer_.clear();
    picture_ = Picture::None;
    progress_ = -1;
}

void Output::close() {
    // On withdrawal, let EOF remove a congested layer. Calling drop() on
    // the client could otherwise flush a partial picture before closing.
    if (client_ && client_->wants_write()) ref_ = 0;
    drop();
    client_.reset();
    inactive_ = false;
    availability_ = ClusterState::Waiting;
}

ClusterState Output::status() const {
    if (availability_ != ClusterState::Waiting) return availability_;
    const bool visible = layer_ == "shown" && !inactive_ && picture_ == Picture::Live;
    return visible ? ClusterState::Visible : ClusterState::Waiting;
}

void Output::updatePicture() {
    if (picture_ == Picture::Sending && client_->video_written() > beforePicture_) picture_ = Picture::Live;
    if (picture_ == Picture::Live && layer_ == "waiting" && inactive_ && client_->takes_fresh_ms()) {
        client_->discard_waiting_frame(ref_);
        picture_ = Picture::Paused;
        nextHidden_ = 0;
    } else if (picture_ == Picture::Paused && (layer_ != "waiting" || !inactive_)) {
        client_->discard_waiting_frame(ref_);
        picture_ = Picture::None; // Wait for a full write in the new display interval.
    }
}

void Output::checkConnection(int64_t now) {
    if (client_->connected()) {
        // A completed slot notification or whole frame counts. Queueing
        // more camera pictures on a blocked socket never buys more time.
        if (progress_ >= 0 && client_->video_written() != written_) {
            written_ = client_->video_written();
            progress_ = now;
        }
        updatePicture();
        return;
    }
    // Disconnects can occur inside frame() too. Forget cached pixels and
    // geometry before the upstream client can replay the old layer.
    drop();
    inactive_ = false;
    availability_ = ClusterState::Waiting;
}

void Output::poll(int64_t now) {
    if (!client_) return;
    client_->poll(now);
    if (client_->connected() && !ref_ && availability_ == ClusterState::Waiting) createLayer();
    if (availability_ == ClusterState::Unavailable) {
        drop();
        client_.reset();
        return;
    }
    if (availability_ == ClusterState::Full && ref_) {
        drop();
        retry_ = now + 5000;
    }
    checkConnection(now);
}

void Output::frame(std::vector<uint8_t> *atlas, char side, double brightness, int64_t now) {
    if (availability_ == ClusterState::Unavailable) return;
    if (!client_) {
        connect();
        poll(now);
    }
    if (availability_ == ClusterState::Full && now >= retry_) {
        availability_ = ClusterState::Waiting;
        createLayer();
    }
    if (!ref_) return;
    if (picture_ == Picture::Paused) {
        // The renderer may draw immediately when the map becomes free,
        // especially before the first draw. Keep real pixels fresh at 10 Hz.
        if (now < nextHidden_) return;
        nextHidden_ = now + 100;
    }
    if (side && brightness) {
        warning_.configure(side == 'L', sx_);
        warning_.apply(atlas->data(), brightness);
    }
    // A previous partial frame can finish after resume. Only count a
    // frame that started in this display interval.
    if (picture_ == Picture::None) beforePicture_ = client_->video_started();
    if (progress_ < 0) {
        written_ = client_->video_written();
        progress_ = now;
    }
    if (client_->frame(ref_, atlas, 0) && picture_ == Picture::None)
        picture_ = Picture::Sending;
    checkConnection(now);
}
} // namespace cluster
