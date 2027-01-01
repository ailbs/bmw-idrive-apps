// SPDX-License-Identifier: GPL-3.0-or-later
#include "receiver.h"
#include "centre_output.h"
#include "cluster_session.h"
#include "display_control.h"
#include "log.h"
#include <atomic>
#include <cerrno>
#include <csignal>
#include <fcntl.h>
#include <cstdio>
#include <cstring>
#include <poll.h>
#include <sys/socket.h>
#include <sys/un.h>
#include <unistd.h>

namespace {
std::atomic<bool> stopped{false};
void stop(int) { stopped = true; }

bool send_all(int fd, const void *bytes, size_t len) {
    auto p = static_cast<const uint8_t *>(bytes);
    while (len) {
        ssize_t n = send(fd, p, len, 0);
        if (n <= 0) return false;
        p += n;
        len -= n;
    }
    return true;
}

// One best-effort write after withdrawal. Never wait for a log reader or
// put a partial record on the stream carrying display acknowledgements.
void reportCapture(const char *path, const std::string &line) {
    sockaddr_un addr{};
    addr.sun_family = AF_UNIX;
    if (std::strlen(path) + 4 >= sizeof addr.sun_path) return;
    std::snprintf(addr.sun_path, sizeof addr.sun_path, "%s.log", path);
    const int fd = socket(AF_UNIX, SOCK_STREAM, 0);
    if (fd < 0) return;
    if (fcntl(fd, F_SETFL, O_NONBLOCK) == 0 &&
        connect(fd, reinterpret_cast<sockaddr *>(&addr), sizeof addr) == 0) {
        const auto record = line + "\n";
        if (send(fd, record.data(), record.size(), 0) != ssize_t(record.size()))
            std::fprintf(stderr, "Incomplete fusion report\n");
    }
    close(fd);
}

int run(int fd, const char *bus, const char *device, const std::string &clusterPath, const char *path) {
    // Display resources are destroyed before joining the decoder thread.
    Receiver receiver;
    if (!receiver.start(bus, device, [path](const std::string &line) { reportCapture(path, line); })) return 1;
    centre::Output centreScreen;
    cluster::Session clusterScreen(clusterPath);
    display::Control control(fd);
    Receiver::Picture picture;
    using Clock = woc::PacketQueue;
    int32_t selected = 0, fusion = 0;
    auto apply = [&](const display::Command &cmd) {
        const auto now = Clock::now_us();
        // A renewal or promotion must keep the original source.
        if ((cmd.id == selected || cmd.id == -selected) && cmd.fusion != fusion) return false;
        if (cmd.id == selected) {
            if (selected <= 0) return true;
            return centreScreen.active() ? centreScreen.renew(cmd, now)
                                         : clusterScreen.renew(cmd, now);
        }
        // Revoke the previous view here, even while MSDK is still waiting.
        clusterScreen.select(cmd, now);
        centreScreen.select(cmd, now);
        selected = cmd.id;
        fusion = cmd.fusion;
        receiver.select(selected, cmd.fusion);
        return true;
    };
    auto reply = [&](int32_t word) {
        return !word || send_all(fd, &word, sizeof word);
    };

    // Both endpoints are on the same little-endian x86-64 host.
    if (!send_all(fd, "SC05", 4)) return 1;
    pollfd fds[] = {{fd, POLLIN, 0}, {receiver.readyFd(), POLLIN, 0}};
    bool commandComplete = true;
    while (!stopped) {
        const bool clusterActive = selected > 0 && !centreScreen.active();
        // Renderer events and the stall deadline must progress without input.
        // Do not spin on the receiver's wake byte while a command is split.
        fds[1].events = commandComplete ? POLLIN : 0;
        const int count = poll(fds, 2, clusterActive ? 10 : 250);
        if (count < 0) {
            if (errno == EINTR) continue;
            std::perror("Display poll");
            return 1;
        }
        if (stopped) break;
        if (count) {
            const auto result = control.drain(apply);
            if (result == display::Control::Result::Closed) return 0;
            if (result == display::Control::Result::Error) return 1;
            if (fds[1].revents & (POLLERR | POLLHUP | POLLNVAL)) return 1;
            commandComplete = result != display::Control::Result::Partial;
        }
        if (selected > 0 && !centreScreen.active() &&
            !reply(clusterScreen.poll(Clock::now_us(), commandComplete))) return 1;
        if (!commandComplete || !(fds[1].revents & POLLIN)) continue;
        if (!receiver.take(picture)) return 1;
        if (picture.id != selected) continue;
        if (selected < 0) {
            if (!reply(selected)) return 1;
            continue;
        }
        const auto now = Clock::now_us();
        if (now - picture.arrived > display::StallMs * 1000) continue;
        if (centreScreen.active()) {
            if (centreScreen.publish(picture.pixels.data(), now) &&
                !reply(selected | display::Centre)) return 1;
        } else if (!reply(clusterScreen.frame(&picture.pixels, now))) return 1;
    }
    return 0;
}
}  // namespace

int main(int argc, char **argv) {
    if (argc != 4 || std::strlen(argv[3]) >= sizeof(sockaddr_un::sun_path)) {
        std::fprintf(stderr, "usage: turn-view-assist-decoder AVB_STREAM DRM_DEVICE FRAME_SOCKET\n");
        return 2;
    }
    std::signal(SIGPIPE, SIG_IGN);
    cld::log_name = "turn-view-assist";
    std::signal(SIGTERM, stop);
    int fd = socket(AF_UNIX, SOCK_STREAM, 0);
    if (fd < 0) { perror("socket"); return 1; }
    sockaddr_un addr{};
    addr.sun_family = AF_UNIX;
    std::snprintf(addr.sun_path, sizeof addr.sun_path, "%s", argv[3]);
    timeval timeout{0, 250000};
    if (setsockopt(fd, SOL_SOCKET, SO_SNDTIMEO, &timeout, sizeof timeout) ||
        connect(fd, reinterpret_cast<sockaddr *>(&addr), sizeof addr)) {
        perror("turn-view-assist bridge");
        close(fd);
        return 1;
    }
#ifdef TVA_HOST_TEST
    const std::string clusterPath = std::string(argv[3]) + ".cluster";
#else
    const std::string clusterPath = cr::kDefaultSocket;
#endif
    int result = run(fd, argv[1], argv[2], clusterPath, argv[3]);
    close(fd);
    return result;
}
