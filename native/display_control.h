// SPDX-License-Identifier: GPL-3.0-or-later
#pragma once

#include "display_command.h"
#include <cerrno>
#include <sys/socket.h>

namespace display {
// Always drain control first. A split command may be a withdrawal, so a
// ready frame waits until the entire command has been applied.
class Control {
public:
    explicit Control(int fd) : fd_(fd) {}
    enum class Result { Empty, Partial, Closed, Error };

    template<class Apply>
    Result drain(Apply apply) {
        for (;;) {
            const ssize_t n = recv(fd_, reinterpret_cast<char *>(&cmd_) + used_,
                                   sizeof cmd_ - used_, MSG_DONTWAIT);
            if (!n) return Result::Closed;
            if (n < 0) {
                if (errno == EINTR) continue;
                if (errno != EAGAIN) return Result::Error;
                return used_ ? Result::Partial : Result::Empty;
            }
            used_ += n;
            if (used_ != sizeof cmd_) continue;
            used_ = 0;
            if (!cmd_.valid() || !apply(cmd_)) return Result::Error;
        }
    }

private:
    int fd_;
    Command cmd_{};
    size_t used_ = 0;
};
} // namespace display
