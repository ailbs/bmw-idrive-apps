// SPDX-License-Identifier: GPL-3.0-or-later
#pragma once

#include "cluster_render/client.h"
#include "cluster_render/protocol.h"
#include <cassert>
#include <cstring>
#include <cstdio>
#include <fcntl.h>
#include <sys/mman.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/un.h>
#include <unistd.h>

namespace test {
// A real Unix renderer endpoint. The regression test pumps its client on the
// same thread. The benchmark runs this receiver in its own unmeasured process.
class Receiver {
public:
    static constexpr size_t Bytes = 1088 * 408 * 3 / 2, Size = cr::kShmHeader + 2 * Bytes;
    explicit Receiver(const char *path, cr::Client *client = nullptr) : client_(client) {
        addr_.sun_family = AF_UNIX;
        assert(std::strlen(path) < sizeof addr_.sun_path);
        std::strcpy(addr_.sun_path, path);
        listener_ = socket(AF_UNIX, SOCK_STREAM, 0);
        assert(listener_ >= 0);
        assert(bind(listener_, reinterpret_cast<sockaddr *>(&addr_), sizeof addr_) == 0);
        assert(listen(listener_, 1) == 0);
    }
    void acceptClient() {
        peer_ = accept(listener_, nullptr, nullptr);
        assert(peer_ >= 0);
        close(listener_);
        unlink(addr_.sun_path);
    }
    ~Receiver() {
        if (map_) assert(munmap(map_, Size) == 0);
        close(peer_);
    }
    std::string receive(uint8_t expected) {
        uint8_t type;
        const char *body;
        size_t used, n;
        bool bad;
        while (!cr::next_message(pending_.data(), pending_.size(), &used, &type, &body, &n, &bad)) {
            assert(!bad);
            if (client_) client_->poll(0);
            char bytes[65536];
            iovec iov{bytes, sizeof bytes};
            alignas(cmsghdr) char control[CMSG_SPACE(sizeof(int))];
            msghdr msg{};
            msg.msg_iov = &iov;
            msg.msg_iovlen = 1;
            msg.msg_control = control;
            msg.msg_controllen = sizeof control;
            const ssize_t count = recvmsg(peer_, &msg, client_ ? MSG_DONTWAIT : 0);
            assert(count > 0 && !(msg.msg_flags & MSG_CTRUNC));
            if (auto c = CMSG_FIRSTHDR(&msg)) {
                assert(fd_ == -1 && c->cmsg_level == SOL_SOCKET && c->cmsg_type == SCM_RIGHTS);
                assert(c->cmsg_len == CMSG_LEN(sizeof fd_));
                std::memcpy(&fd_, CMSG_DATA(c), sizeof fd_);
            }
            pending_.append(bytes, count);
        }
        assert(type == expected);
        if (type == cr::kSlot) assert(used == 13);
        if (type == cr::kSlot || type == cr::kFrame) wire += used;
        std::string content(body, n);
        pending_.erase(0, used);
        return content;
    }
    cr::Json json(const char *op) {
        cr::Json fields;
        assert(cr::parse_json(receive(cr::kJson), &fields) && fields.at("op") == op);
        return fields;
    }
    void event(const std::string &body) {
        const auto packet = cr::encode(cr::kJson, body);
        assert(send(peer_, packet.data(), packet.size(), 0) == ssize_t(packet.size()));
        if (client_) client_->poll(0);
    }
    void mapSlots(uint32_t ref) {
        const auto offer = json("shm");
        assert(offer.at("ref") == std::to_string(ref) && offer.at("slots") == "2");
        struct stat info{};
        assert(fd_ >= 0 && fstat(fd_, &info) == 0 && info.st_size == off_t(Size));
#ifdef __linux__
        assert(fcntl(fd_, F_GET_SEALS) == (F_SEAL_SHRINK | F_SEAL_GROW | F_SEAL_SEAL));
#endif
        map_ = static_cast<uint8_t *>(mmap(nullptr, Size, PROT_READ | PROT_WRITE, MAP_SHARED, fd_, 0));
        assert(map_ != MAP_FAILED);
        close(fd_);
        busy = reinterpret_cast<uint32_t *>(map_);
    }
    void check(unsigned slot, const uint8_t *expected) {
        assert(slot < 2 && __atomic_load_n(busy + slot, __ATOMIC_ACQUIRE) == 1);
        assert(!std::memcmp(map_ + cr::kShmHeader + slot * Bytes, expected, Bytes));
    }
    uint32_t slot(uint32_t ref) {
        const auto bytes = receive(cr::kSlot);
        uint32_t r, k;
        assert(cr::parse_slot(bytes.data(), bytes.size(), &r, &k) && r == ref);
        return k;
    }
    void whole(uint32_t ref, const uint8_t *expected) {
        const auto bytes = receive(cr::kFrame);
        cr::FrameHeader f;
        assert(cr::parse_frame(bytes.data(), bytes.size(), &f));
        assert(f.ref == ref && f.rects.empty() && f.pixel_bytes == Bytes);
        if (f.pixels[544] != expected[544])
            std::fprintf(stderr, "Frame marker %u, expected %u\n", f.pixels[544], expected[544]);
        assert(!std::memcmp(f.pixels, expected, Bytes));
    }
    void expectEnd() {
        char extra;
        assert(pending_.empty() && recv(peer_, &extra, 1, 0) == 0);
    }
    uint32_t *busy = nullptr;
    size_t wire = 0;

private:
    sockaddr_un addr_{};
    cr::Client *client_;
    int listener_, peer_, fd_ = -1;
    std::string pending_;
    uint8_t *map_ = nullptr;
};
} // namespace test
