// SPDX-License-Identifier: GPL-3.0-or-later
#include "avb_source.h"
#include "log.h"
#include "stream.h"
#include <cerrno>
#include <csignal>
#include <cstdio>
#include <cstring>
#include <sys/socket.h>
#include <sys/un.h>
#include <unistd.h>

namespace {
volatile std::sig_atomic_t stopped = 0;
void stop(int) { stopped = 1; }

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

int run(int fd, const char *bus, const char *device) {
    woc::PacketQueue queue(1024, 2u << 20);
    std::atomic<int> capture{0};
    woc::AvbSource avb;
    std::string error;
    if (!avb.start(bus, [&](const uint8_t *p, size_t n) {
        int id = capture.load();
        if (id) queue.push(p, n, id);
    }, &error)) {
        std::fprintf(stderr, "%s\n", error.c_str());
        return 1;
    }
    int32_t request = 0;
    bool connected = true;
    Stream stream(device, [&](const woc::VideoFrame &f) {
        if (!connected || f.corrupted || !f.atlas || f.atlas->size() != 1088 * 408 * 3 / 2) return;
        connected = send_all(fd, &request, sizeof request) && send_all(fd, f.atlas->data(), f.atlas->size());
    });
    // Both endpoints are on the same little-endian x86-64 host.
    if (!send_all(fd, "SC01", 4)) return 1;
    woc::PacketQueue::Packet packet;
    int32_t next = 0;
    size_t used = 0;
    while (!stopped && connected) {
        ssize_t n = recv(fd, reinterpret_cast<char *>(&next) + used, sizeof next - used, MSG_DONTWAIT);
        if (!n) return 0;
        if (n < 0 && errno != EAGAIN && errno != EINTR) return 1;
        if (n > 0) {
            used += n;
            if (used < sizeof next) continue;
            used = 0;
            capture.store(0);
            request = next;
            if (!stream.select(request, &error)) {
                std::fprintf(stderr, "%s\n", error.c_str());
                return 1;
            }
            capture.store(request);
            continue;
        }
        if (queue.pop(&packet, 10) && !stream.push(packet, &error)) {
            std::fprintf(stderr, "%s\n", error.c_str());
            return 1;
        }
    }
    return stopped ? 0 : 1;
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
    int result = run(fd, argv[1], argv[2]);
    close(fd);
    return result;
}
