// SPDX-License-Identifier: GPL-3.0-or-later
// Send synthetic decoded atlases through cr::Client with and without shared slots.
#include "cluster_pixels.h"
#include "display_command.h"
#include "cluster_receiver.h"
#include <chrono>
#include <cstdio>
#include <cstdlib>
#include <ctime>
#include <poll.h>
#include <sys/socket.h>
#include <thread>

using Clock = std::chrono::steady_clock;

static bool writeAll(const void *data, size_t n) {
    auto p = static_cast<const uint8_t *>(data);
    while (n) {
        ssize_t sent = send(3, p, n, 0);
        if (sent <= 0) return false;
        p += sent;
        n -= sent;
    }
    return true;
}

// Read the verified reference pixels once. The receiver's CPU is outside the measurement.
static int render(const char *path, bool shared, int frames) {
    alarm(20);
    test::Receiver sink(path);
    std::vector<uint8_t> expected(sink.Bytes);
    assert(std::fread(expected.data(), 1, expected.size(), stdin) == expected.size());
    std::puts("ready");
    std::fflush(stdout);
    sink.acceptClient();
    sink.json("hello");
    sink.event(R"({"ev":"hello","proto":1,"backend":"id7","targets":"map:1088x480","fresh_ms":1,"repeat":1,"bin_slot":1,"shm_frames":)" +
               std::to_string(shared) + "}");
    const auto id = sink.json("layer").at("ref");
    const uint32_t ref = std::stoul(id);
    if (shared) {
        sink.mapSlots(ref);
        sink.event(R"({"ev":"shm","ref":)" + id + R"(,"ok":1})");
        sink.event(R"({"ev":"layer","ref":)" + id + R"(,"state":"shown"})");
    }
    for (int i = 1; i <= frames; ++i) {
        expected[video::Width / 2] = i;
        if (shared) {
            const auto k = sink.slot(ref);
            sink.check(k, expected.data());
            __atomic_store_n(sink.busy + k, 0u, __ATOMIC_RELEASE);
        } else sink.whole(ref, expected.data());
    }
    sink.expectEnd();
    std::printf("%zu\n", sink.wire);
    return 0;
}

static void flush(cr::Client &client, const bool &ready = true) {
    do {
        client.poll(std::chrono::duration_cast<std::chrono::milliseconds>(Clock::now().time_since_epoch()).count());
        if (ready && client.connected() && !client.wants_write()) return;
        pollfd fd{client.fd(), short(POLLIN | (client.wants_write() ? POLLOUT : 0)), 0};
        if (fd.fd < 0 || poll(&fd, 1, 2000) <= 0) std::exit(1);
    } while (true);
}

int main(int argc, char **argv) {
    if (argc != 6) return 2;
    const bool shared = std::atoi(argv[2]), lit = std::atoi(argv[3]);
    const int frames = std::atoi(argv[4]);
    if (!std::strcmp(argv[1], "render")) return render(argv[5], shared, frames);
    // Do not include a pre-negotiation fallback frame in the shared-slot sample.
    bool ready = !shared;
    cr::Client client("turn-view-assist", argv[5]);
    cluster::Warning warning;
    flush(client);
    cr::LayerOptions l;
    l.target = "map";
    l.klass = "overlay";
    l.exclusive = l.contend = true;
    l.guide_hold = false;
    l.w = 1088;
    l.h = 480;
    l.sx = 480.0 / video::Height;
    cr::VideoOptions v;
    v.w = video::Width;
    v.h = video::Height;
    v.stall_ms = 1000;
    v.fresh_ms = 250;
    client.on_layer = [&](uint32_t, const std::string &, const std::string &) { ready = true; };
    const auto ref = client.video(l, v);
    flush(client, ready);
    warning.configure(true, l.sx);
    std::vector<uint8_t> source(video::FrameBytes), atlas;
    for (size_t i = 0; i < source.size(); i++) source[i] = (i * 197) ^ (i >> 7);
    const auto notice = display::clusterReply(1, display::ClusterState::Visible, false);
    auto next = Clock::now();
    const auto cpu = std::clock();
    for (int i = 0; i < frames; ++i) {
        // Avoid catch-up bursts after a host scheduling delay.
        std::this_thread::sleep_until(next);
        next = Clock::now() + std::chrono::microseconds(1000000 / 30);
        atlas = source;
        atlas[video::Width / 2] = i + 1;
        if (lit) warning.apply(atlas.data(), 1.0);
        if (!client.frame(ref, &atlas, 0)) return 1;
        flush(client);
        if (!writeAll(&notice, sizeof notice)) return 1;
    }
    std::printf("%.3f\n", 1e6 * (std::clock() - cpu) / CLOCKS_PER_SEC / frames);
}
