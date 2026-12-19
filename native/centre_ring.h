// SPDX-License-Identifier: GPL-3.0-or-later
#pragma once

#include "centre_pixels.h"
#include <cerrno>
#include <cstdio>
#include <fcntl.h>
#include <memory>
#include <sys/stat.h>
#include <unistd.h>

namespace centre {
// The bridge owns the file and initial MGVF header. Keep a write-only fd:
// pwrite reports a full tmpfs as an error instead of a mapped-page SIGBUS.
class Ring {
public:
    Ring() = default;
    Ring(const Ring &) = delete;
    Ring &operator=(const Ring &) = delete;
    ~Ring() { close(); }

    bool open(const char *path) {
        fd_ = ::open(path, O_WRONLY | O_CLOEXEC | O_NOFOLLOW | O_NONBLOCK);
        if (fd_ < 0) return false;
        struct stat st{};
        if (fstat(fd_, &st) != 0 || !S_ISREG(st.st_mode) || st.st_nlink != 1 ||
            st.st_size != 64 + 3 * video::FrameBytes || st.st_uid != Owner) {
            close();
            errno = EINVAL;
            return false;
        }
        pixels_.reset(new uint8_t[video::FrameBytes]);
        seq_ = 0;
        return true;
    }
    void close() {
        if (fd_ >= 0) ::close(fd_);
        fd_ = -1;
        pixels_.reset();
    }
    bool publish(const uint8_t *atlas, char side, double brightness) {
        if (fd_ < 0) return false;
        convert(pixels_.get(), atlas, side, brightness);
        const uint32_t slot = ++seq_ % 3;
        // The renderer checks seq before reading the index of the completed slot.
        if (writeAt(pixels_.get(), video::FrameBytes, 64 + slot * video::FrameBytes)
            && writeAt(&slot, sizeof slot, 20) && writeAt(&seq_, sizeof seq_, 16)) return true;
        std::perror("Centre video write");
        close();
        return false;
    }

private:
#ifdef TVA_HOST_TEST
    const uid_t Owner = getuid();
#else
    static constexpr uid_t Owner = 0;
#endif
    bool writeAt(const void *data, size_t size, off_t offset) {
        const auto n = pwrite(fd_, data, size, offset);
        if (n >= 0 && size_t(n) != size) errno = EIO;
        return n == ssize_t(size);
    }
    int fd_ = -1;
    uint32_t seq_ = 0;
    std::unique_ptr<uint8_t[]> pixels_;
};
} // namespace centre
