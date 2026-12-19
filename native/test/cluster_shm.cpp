// SPDX-License-Identifier: GPL-3.0-or-later
#include "cluster_receiver.h"
#include <cstdio>

namespace {
constexpr size_t Bytes = test::Receiver::Bytes;

void exercise(bool acceptSlots, bool binary) {
    char path[96];
    std::snprintf(path, sizeof path, "../dist/native/cluster-shm-%d.sock", getpid());
    cr::Client client("turn-view-assist", path);
    test::Receiver sink(path, &client);
    client.poll(0);
    assert(client.fd() >= 0);
    sink.acceptClient();
    sink.json("hello");
    sink.event(R"({"ev":"hello","proto":1,"targets":"map:1088x480","shm_frames":1,"bin_slot":)" +
          std::to_string(binary) + "}");
    cr::LayerOptions layer;
    layer.target = "map";
    cr::VideoOptions video;
    video.h = 408;
    const auto ref = client.video(layer, video);
    assert(sink.json("layer").at("ref") == std::to_string(ref));
    sink.mapSlots(ref);
    auto pattern = [](unsigned seq) {
        std::vector<uint8_t> pixels(Bytes);
        for (size_t i = 0; i < Bytes; ++i) pixels[i] = (i * 197) ^ (i >> 7) ^ seq;
        return pixels;
    };
    uint64_t written = 0;
    auto sendFrame = [&](unsigned seq) {
        auto atlas = pattern(seq);
        assert(client.frame(ref, &atlas, 0));
    };
    auto whole = [&](unsigned seq) {
        sendFrame(seq);
        sink.whole(ref, pattern(seq).data());
        assert(client.video_written() == ++written);
    };
    auto shared = [&](unsigned slot, unsigned seq) {
        sendFrame(seq);
        if (binary) {
            assert(sink.slot(ref) == slot);
        } else {
            const auto msg = sink.json("slot");
            assert(msg.at("ref") == std::to_string(ref) && msg.at("slot") == std::to_string(slot));
        }
        sink.check(slot, pattern(seq).data());
        assert(client.video_written() == ++written);
    };
    whole(1);  // Still waiting for acknowledgement.
    sink.event(R"({"ev":"shm","ref":)" + std::to_string(ref) + R"(,"ok":)" + std::to_string(acceptSlots) + "}");
    if (acceptSlots) {
        shared(0, 2);
        shared(1, 3);
        whole(4);  // Both slots are busy. Neither may be overwritten.
        sink.check(0, pattern(2).data());
        sink.check(1, pattern(3).data());
        __atomic_store_n(sink.busy, 0u, __ATOMIC_RELEASE);
        shared(0, 5);
        sink.check(1, pattern(3).data());
    } else {
        whole(2);
        assert(!sink.busy[0] && !sink.busy[1]);
    }
}
} // namespace

int main() {
    exercise(true, true);
    exercise(true, false);
    exercise(false, true);
    std::puts("Cluster shared slots: descriptor, binary/JSON notifications, busy and refused fallback OK");
}
