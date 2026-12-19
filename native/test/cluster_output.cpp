// SPDX-License-Identifier: GPL-3.0-or-later
#include "cluster_session.h"
#include "cluster_receiver.h"
#include "cluster_render/protocol.h"
#include <algorithm>
#include <cassert>
#include <cerrno>
#include <cmath>
#include <csignal>
#include <cstdio>
#include <cstring>
#include <fcntl.h>
#include <functional>
#include <sys/socket.h>
#include <sys/un.h>
#include <unistd.h>

namespace {
using display::ClusterState;
constexpr int W = 1088, H = 408, Bytes = W * H * 3 / 2;

// Both endpoints run on one thread. The test controls time, input events and
// socket backpressure independently, without sleeping or a car-side daemon.
struct Renderer {
    cluster::Output out;
    int64_t now = 100;
    std::function<int32_t()> pump;
    int listener, peer = -1;
    std::string path, pending, ref;
    std::vector<uint8_t> atlas = std::vector<uint8_t>(Bytes);

    explicit Renderer(const char *name, std::function<int32_t()> sessionPoll = {})
        : out(name), pump(sessionPoll), path(name) {
        listener = socket(AF_UNIX, SOCK_STREAM, 0);
        assert(listener >= 0);
        sockaddr_un addr{};
        addr.sun_family = AF_UNIX;
        assert(path.size() < sizeof addr.sun_path);
        std::strcpy(addr.sun_path, name);
        assert(bind(listener, reinterpret_cast<sockaddr *>(&addr), sizeof addr) == 0);
        assert(listen(listener, 1) == 0);
        assert(fcntl(listener, F_SETFL, O_NONBLOCK) == 0);
        if (!pump) {
            pump = [this]() { out.poll(now); return 0; };
            connectClient();
        }
    }
    ~Renderer() {
        out.close();
        if (peer >= 0) close(peer);
        close(listener);
        unlink(path.c_str());
    }

    void connectClient() {
        frame(9);
        out.poll(now);
        assert(out.status() == ClusterState::Waiting);
        acceptClient();
    }

    void noClient() {
        assert(accept(listener, nullptr, nullptr) < 0 && (errno == EAGAIN || errno == EWOULDBLOCK));
    }

    void acceptClient() {
        peer = accept(listener, nullptr, nullptr);
        assert(peer >= 0);
        assert(control("hello").at("proto") == "1");
        quiet();
    }

    std::string receive(uint8_t expected) {
        size_t used, n;
        uint8_t type;
        const char *body;
        bool bad;
        while (!cr::next_message(pending.data(), pending.size(), &used, &type, &body, &n, &bad)) {
            assert(!bad);
            pump();
            char bytes[65536];
            ssize_t count = recv(peer, bytes, sizeof bytes, MSG_DONTWAIT);
            assert(count > 0);
            pending.append(bytes, count);
        }
        assert(type == expected);
        std::string result(body, n);
        pending.erase(0, used);
        return result;
    }

    void quiet() {
        char byte;
        assert(pending.empty());
        assert(recv(peer, &byte, 1, MSG_DONTWAIT) < 0 && (errno == EAGAIN || errno == EWOULDBLOCK));
    }

    cr::Json control(const char *op) {
        cr::Json msg;
        assert(cr::parse_json(receive(cr::kJson), &msg));
        assert(msg.at("op") == op);
        if (msg.at("op") == "layer") ref = msg.at("ref");
        else if (msg.at("op") != "hello") assert(msg.at("ref") == ref);
        return msg;
    }

    int32_t event(const std::string &body) {
        auto bytes = cr::encode(cr::kJson, body);
        assert(send(peer, bytes.data(), bytes.size(), 0) == ssize_t(bytes.size()));
        return pump();
    }

    void hello(const std::string &targets, bool fresh = false) {
        event(R"({"ev":"hello","proto":1,"backend":"id7","targets":")" + targets + R"(","repeat":1,"fresh_ms":)" + (fresh ? "1}" : "0}"));
    }
    int32_t layer(const std::string &state) {
        return event(R"({"ev":"layer","ref":)" + ref + R"(,"state":")" + state + R"("})");
    }
    int32_t target(const std::string &state) {
        return event(R"({"ev":"target","target":"map","state":")" + state + R"("})");
    }
    void refuse(const std::string &id, const std::string &reason) {
        event(R"({"ev":"error","op":"layer","ref":)" + id + R"(,"reason":")" + reason + R"("})");
    }

    void frame(uint8_t value, char side = 'L', double brightness = 0) {
        std::fill(atlas.begin(), atlas.end(), value);
        out.frame(&atlas, side, brightness, now);
        // The decoder may immediately reuse the returned storage.
        assert(atlas.size() == Bytes);
        std::fill(atlas.begin(), atlas.end(), 0);
    }

    std::vector<uint8_t> picture() {
        auto body = receive(cr::kFrame);
        cr::FrameHeader header;
        assert(cr::parse_frame(body.data(), body.size(), &header));
        assert(std::to_string(header.ref) == ref && header.rects.empty() && header.pixel_bytes == Bytes);
        return {header.pixels, header.pixels + Bytes};
    }

    void closed() {
        char byte;
        assert(pending.empty() && recv(peer, &byte, 1, MSG_DONTWAIT) == 0);
        close(peer);
        peer = -1;
    }
};

void overlay(const char *path) {
    Renderer r(path);
    r.frame(10);
    r.quiet(); // No guessed geometry or cached frame before the renderer hello.
    r.hello("panel:1920x720,map:1088x480,hud:800x480", true);
    auto map = r.control("layer");
    assert(map["target"] == "map" && map["kind"] == "video" && map["class"] == "overlay");
    assert(map["exclusive"] == "1" && map["contend"] == "1" && map["guide_hold"] == "0");
    assert(map["x"] == "0" && map["y"] == "0" && map["w"] == "1088" && map["h"] == "480");
    assert(map["vw"] == "1088" && map["vh"] == "408" && map["fps"] == "30");
    assert(map["stall_ms"] == "1000" && map["fresh_ms"] == "250");
    double sx = std::stod(map.at("sx"));
    assert(std::abs((sx - 1) * W / 2 - 96) < 0.01 && std::stod(map.at("sy")) == 1);
    auto visible = [sx](double fraction) { return std::abs(fraction - 0.5) * sx <= 0.5; };
    assert(!visible(.07) && visible(.08) && visible(.5) && visible(.92) && !visible(.93));
    r.layer("waiting");
    r.target("waiting");
    r.frame(71);
    assert(r.picture() == std::vector<uint8_t>(Bytes, 71));
    r.target("acquiring");
    r.frame(72, 'L', 1);
    auto left = r.picture();
    const int mid = H / 2 * W;
    assert(left[mid + 80] == 188 && left[mid + W - 81] == 72);
    r.layer("shown");
    r.event(R"({"ev":"target","target":"hud","state":"parked"})");
    r.event(R"({"ev":"layer","ref":999,"state":"hidden"})");
    assert(r.out.status() == ClusterState::Visible);

    for (auto state : {"parked", "waiting", "unavailable"}) {
        r.target(state);
        assert(r.out.status() == ClusterState::Waiting);
        r.layer("waiting");
        r.frame(73);
        assert(r.picture()[0] == 73);
        r.now += 99;
        r.frame(74);
        r.quiet();
        ++r.now;
        r.frame(75);
        assert(r.picture()[0] == 75);
        r.target("shown");
        r.layer("shown");
        assert(r.out.status() == ClusterState::Waiting);
        r.frame(182);
        assert(r.picture() == std::vector<uint8_t>(Bytes, 182));
        assert(r.out.status() == ClusterState::Visible);
    }

    // Stop draining the socket. A partially written frame must stay intact
    // while subsequent submissions replace the waiting frame with the latest.
    for (int i = 80; i <= 94; ++i) r.frame(i);
    r.layer("waiting");
    r.target("parked");
    r.target("shown");
    r.layer("shown");
    r.frame(95);
    r.frame(96);
    assert(r.out.status() == ClusterState::Waiting); // Still queued behind a partial write.
    int last = 79, count = 0;
    do {
        auto frame = r.picture();
        assert(frame[0] > last && frame[0] <= 96);
        assert(frame == std::vector<uint8_t>(Bytes, frame[0]));
        last = frame[0];
        ++count;
    } while (last != 96);
    assert(count >= 2 && count < 17);
    assert(r.out.status() == ClusterState::Visible);

    r.frame(97);
    r.frame(98);
    close(r.peer);
    r.out.poll(r.now);
    assert(r.out.status() == ClusterState::Waiting);
    r.now += 2000;
    r.connectClient();
    r.hello("map:1440x480"); // Older renderer without freshness support.
    auto wide = r.control("layer");
    assert(!wide.count("fresh_ms") && wide["w"] == "1440" && wide["h"] == "480");
    assert(std::stod(wide.at("sx")) == 1 && std::stod(wide.at("sy")) * 480 == 540);
    r.quiet();
    r.target("parked");
    r.layer("waiting");
    r.frame(99, 'R', 1);
    auto right = r.picture();
    assert(right[mid] == 99 && right[mid + W - 1] == 188);
    r.frame(100);
    assert(r.picture() == std::vector<uint8_t>(Bytes, 100));
    r.out.close();
    r.control("drop");
    r.closed();
}

int nextSocket() {
    // Single-threaded: the client socket takes the next available descriptor.
    const int sender = open("/dev/null", O_RDONLY);
    assert(sender >= 0 && close(sender) == 0);
    return sender;
}

void pressure(const char *path) {
    Renderer r(path, [] { return 0; });
    r.pump = [&] { r.out.poll(r.now); return 0; };
    const int sender = nextSocket();
    r.connectClient();
    int limit = 32768;
    assert(setsockopt(sender, SOL_SOCKET, SO_SNDBUF, &limit, sizeof limit) == 0);
    r.hello("map:1088x480", true);
    r.control("layer");
    for (int i = 10; i <= 30; ++i) r.frame(i);
    assert(r.picture()[0] == 10);
    r.layer("shown");
    assert(r.out.status() == ClusterState::Visible); // The first picture arrived while newer ones are pending.

    for (int i = 31; i <= 50; ++i) r.frame(i);
    r.layer("waiting");
    r.target("parked");
    // Finish an in-flight F for framing, but discard the unsent candidate.
    for (;;) {
        r.out.poll(r.now);
        char bytes[65536];
        const auto n = recv(r.peer, bytes, sizeof bytes, MSG_DONTWAIT);
        if (n < 0 && (errno == EAGAIN || errno == EWOULDBLOCK)) break;
        assert(n > 0);
        r.pending.append(bytes, n);
    }
    while (!r.pending.empty()) assert(r.picture()[0] < 50);
    r.frame(51);
    assert(r.picture()[0] == 51);
    r.target("shown");
    r.layer("shown");
    assert(r.out.status() == ClusterState::Waiting);
    r.frame(52);
    assert(r.picture()[0] == 52);
    assert(r.out.status() == ClusterState::Visible);
}

// Parking the target before its first draw does not guarantee fresh_ms.
// The layer may be drawn immediately when the map becomes available.
void occupied(const char *path) {
    Renderer r(path);
    r.hello("map:1088x480", true);
    r.control("layer");
    r.layer("waiting");
    r.target("parked");
    r.frame(80);
    assert(r.picture()[0] == 80);
    for (int i = 1; i <= 15; ++i) {
        r.now += 100;
        r.frame(80 + i);
        assert(r.picture()[0] == 80 + i);
        assert(r.out.status() == ClusterState::Waiting);
    }
    r.target("shown");
    r.layer("shown");
    assert(r.out.status() == ClusterState::Waiting);
    r.frame(200);
    assert(r.picture()[0] == 200 && r.out.status() == ClusterState::Visible);
}

// Renewals and decoded frames continue, but the renderer stops reading.
// A complete picture made it through earlier, so status started at V.
void stalled(const char *path, bool shared) {
    constexpr int32_t id = 17, visible = id | 0x10000000, waiting = id | display::Event;
    const display::Command cmd{id, 0, 0, 0, 0};
    int64_t now = 1000000;
    cluster::Session view(path);
    std::unique_ptr<Renderer> plain;
    std::unique_ptr<test::Receiver> slots;
    if (shared) slots.reset(new test::Receiver(path));
    else plain.reset(new Renderer(path, [&] { return view.poll(now, true); }));
    std::vector<uint8_t> atlas(Bytes);
    auto frame = [&](int value) {
        std::fill(atlas.begin(), atlas.end(), value);
        return view.frame(&atlas, now);
    };
    const int sender = nextSocket();
    view.select(cmd, now);
    assert(frame(1) == id);
    int limit = 32768; // Force a partial write on the first ordinary frame.
    assert(setsockopt(sender, SOL_SOCKET, SO_SNDBUF, &limit, sizeof limit) == 0);
    if (shared) {
        slots->acceptClient();
        slots->json("hello");
        slots->event(R"({"ev":"hello","targets":"map:1088x480","shm_frames":1,"bin_slot":1})");
        assert(!view.poll(now, true));
        const auto ref = std::stoul(slots->json("layer").at("ref"));
        slots->mapSlots(ref);
        slots->event(R"({"ev":"shm","ref":)" + std::to_string(ref) + R"(,"ok":1})");
        assert(!view.poll(now, true));
        assert(frame(2) == id && slots->slot(ref) == 0);
        __atomic_store_n(slots->busy, 0u, __ATOMIC_RELEASE);
        slots->event(R"({"ev":"layer","ref":)" + std::to_string(ref) + R"(,"state":"shown"})");
        assert(view.poll(now, true) == (visible | display::Event));
        // A slot notification counts as progress. Once both are busy,
        // subsequent frames take the same backpressured socket as above.
        now += 100000;
        assert(frame(3) == visible);
        now += 100000;
        assert(frame(4) == visible);
        slots->check(0, std::vector<uint8_t>(Bytes, 3).data());
        slots->check(1, std::vector<uint8_t>(Bytes, 4).data());
    } else {
        plain->acceptClient();
        plain->hello("map:1088x480", true);
        plain->control("layer");
        assert(frame(2) == id && plain->picture()[0] == 2);
        assert(plain->layer("shown") == (visible | display::Event));
    }
    for (int i = 0; i < 10; ++i) {
        now += 35000;
        assert(view.renew(cmd, now) && !view.poll(now, true));
        assert(frame(i + 5) == visible);
    }
    now += 1000;
    // A split command must not defer the stall deadline.
    assert((shared ? frame(16) : view.poll(now, false)) == waiting);
    assert(!view.poll(now, true) && !frame(17));
    if (plain) {
        // No stale frame can finish on this connection, even if it drains.
        char bytes[65536];
        ssize_t total = 0, n;
        while ((n = recv(plain->peer, bytes, sizeof bytes, MSG_DONTWAIT)) > 0) total += n;
        assert(!n && total > 0 && total < Bytes);
        plain->closed();
        now += 119999;
        assert(!frame(18));
        plain->noClient();
        ++now;
        assert(frame(19) == id);
        plain->acceptClient();
        plain->hello("map:1088x480", true);
        plain->control("layer");
        assert(frame(20) == id && plain->picture()[0] == 20);
        assert(plain->layer("shown") == (visible | display::Event));
    }
}

void capacity(const char *path) {
    Renderer r(path);
    r.hello("map:1280x480");
    auto map = r.control("layer");
    assert(std::stod(map.at("sx")) == 1 && std::stod(map.at("sy")) == 1);
    const auto old = r.ref;
    const std::string reason = "too many video buffers on the display (at most 2)";
    r.refuse("999", reason);
    assert(r.out.status() == ClusterState::Waiting);
    r.frame(13);
    r.picture();
    r.refuse(old, reason);
    assert(r.out.status() == ClusterState::Full);
    r.control("drop");
    r.now += 4999;
    r.frame(14);
    r.quiet();
    assert(r.out.status() == ClusterState::Full);
    ++r.now;
    r.frame(15);
    r.control("layer");
    assert(r.ref != old);
    assert(r.picture() == std::vector<uint8_t>(Bytes, 15));
    r.layer("shown");
    r.refuse(old, reason);
    assert(r.out.status() == ClusterState::Visible);
    r.layer("error");
    assert(r.out.status() == ClusterState::Unavailable);
    r.control("drop");
    r.now += 6000;
    r.frame(16);
    assert(r.out.status() == ClusterState::Unavailable);
    r.closed();
}

void errors(const char *path) {
    for (auto target : {"panel:1920x720", "map:0x480", "map:bad"}) {
        Renderer r(path);
        r.hello(target);
        r.now += 6000;
        r.frame(42);
        assert(r.out.status() == ClusterState::Unavailable);
        r.closed();
    }
    for (std::string reason : {"unknown target", "too many video layers"}) {
        Renderer r(path);
        r.hello("map:1088x480");
        r.control("layer");
        r.refuse(r.ref, reason);
        assert(r.out.status() == (reason == "unknown target" ? ClusterState::Unavailable : ClusterState::Full));
        r.control("drop");
        if (reason == "unknown target") r.closed();
        else r.quiet();
    }
}

void session(const char *path) {
    constexpr int32_t id = 17, ready = id | display::Event, visible = ready | 0x10000000;
    const display::Command left{id, 0, 'L', '1', 0}, centre{id, 21, 0, 0, 0};
    assert(left.valid() && centre.valid());
    for (int32_t reserved : {display::Event, -display::Event, display::Centre}) {
        display::Command invalid{reserved, 0, 0, 0, 0};
        assert(!invalid.valid());
    }

    int64_t now = 1000000; // The session clock is in microseconds.
    cluster::Session view(path);
    bool complete = true;
    Renderer r(path, [&] { return view.poll(now, complete); });
    auto frame = [&] {
        std::fill(r.atlas.begin(), r.atlas.end(), 37);
        return view.frame(&r.atlas, now);
    };
    auto open = [&] {
        assert(frame() == id);
        r.acceptClient();
        r.hello("map:1280x480");
        r.control("layer");
    };
    auto dropped = [&] {
        r.control("drop");
        r.closed();
    };

    view.select({-id, 0, 0, 0, 0}, now); // Preparing is not authorization.
    assert(!frame() && !view.poll(now, true));
    view.select(left, now);
    assert(!view.renew(centre, now) && !view.renew({id + 1, 0, 0, 0, 0}, now));
    assert(!view.poll(now, true));
    r.noClient();
    open();
    constexpr int mid = H / 2 * W;
    assert(frame() == id && r.picture()[mid] == 188);
    // A fragmented heartbeat holds the client until the command completes.
    complete = false;
    assert(!r.layer("shown"));
    complete = true;
    assert(view.renew(left, now) && r.pump() == visible && !r.layer("shown"));
    assert(r.target("parked") == ready && r.target("shown") == visible);

    // Lamp renewals change the same layer in place, without a new connection.
    assert(view.renew({id, 0, 'R', '2', 90}, now));
    assert(frame() == (id | 0x10000000));
    auto right = r.picture();
    assert(right[mid] == 37 && right[mid + W - 1] == 188);
    now += 150000;
    assert(frame() == (id | 0x10000000));
    assert(r.picture() == std::vector<uint8_t>(Bytes, 37)); // Flash phase 240.
    const display::Command off{id, 0, 0, 0, 0};
    assert(view.renew(off, now));
    now += 250000; // The next pulse would otherwise be fully lit.
    assert(frame() == (id | 0x10000000));
    assert(r.picture() == std::vector<uint8_t>(Bytes, 37));

    // Neither renewals nor renderer events can keep stale camera pixels alive.
    now += 300000;
    const auto renewed = now;
    assert(view.renew(off, now));
    assert(r.layer("waiting") == ready && r.layer("shown") == visible);
    now += 50000;
    assert(!view.poll(now, true));
    r.quiet();
    ++now;
    assert(view.poll(now, true) == ready);
    dropped();
    now += 119999;
    assert(!frame());
    r.noClient();
    ++now;
    open(); // New camera frame after the restart guard, still authorized.
    now += 300000;
    assert(frame() == id);
    r.picture();
    now = renewed + 699999;
    assert(frame() == id);
    r.picture();
    assert(r.layer("shown") == visible);
    ++now;
    assert(frame() == ready && !view.poll(now, true)); // New frames cannot renew the lease.
    dropped();
    now += 1000000;
    assert(!view.poll(now, true) && !frame());
    r.noClient();

    // A long hardware wait can deliver a frame before the next poll.
    view.select(left, now);
    open();
    assert(frame() == id);
    r.picture();
    assert(r.layer("shown") == visible);
    now += 400000;
    assert(frame() == ready);
    dropped();
    assert(!frame());
    r.noClient();

    view.select(left, now);
    assert(frame() == id);
    r.acceptClient();
    auto waitForOutput = [&](int32_t expected) {
        for (int i = 0; i < 4; ++i) {
            now += 200000;
            assert(view.renew(left, now) && !view.poll(now, true));
            assert(frame() == expected);
            r.quiet();
        }
    };
    waitForOutput(id); // The first handshake is not a stalled write.
    r.hello("map:1088x480", true);
    r.control("layer");
    assert(frame() == id);
    r.picture();
    r.refuse(r.ref, "too many video layers");
    r.control("drop");
    waitForOutput(id | 0x20000000); // Capacity retry remains five seconds.
    view.select({}, now);
    r.closed();

    view.select(left, now);
    open();
    assert(r.layer("error") == (ready | 0x30000000));
    dropped();
    assert(view.renew(left, now) && !view.poll(now, true) && !frame());
    r.noClient();

    for (const auto &next : {centre, display::Command{}}) {
        view.select(left, now);
        open();
        view.select(next, now);
        dropped();
        assert(!view.renew(left, now) && !frame());
        r.noClient();
    }
}
} // namespace

int main(int argc, char **argv) {
    assert(argc == 2);
    std::signal(SIGPIPE, SIG_IGN);
    stalled(argv[1], false);
    stalled(argv[1], true);
    occupied(argv[1]);
    overlay(argv[1]);
    pressure(argv[1]);
    session(argv[1]);
    capacity(argv[1]);
    errors(argv[1]);
    std::puts("OK: cluster overlay, frames, warning edges, occupied map, socket and shared slot stalls, reconnect, refusal, "
              "session authorization, deadlines and teardown");
}
