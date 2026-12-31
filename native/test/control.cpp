// SPDX-License-Identifier: GPL-3.0-or-later
#include "display_control.h"
#include <cassert>
#include <sys/socket.h>
#include <unistd.h>
#include <vector>

int main() {
    using display::Command;
    using display::Control;
    using display::ClusterState;
    using Result = Control::Result;
    // SC05 interop with frames.js, including the last valid request ID.
    constexpr int32_t id = 0x07ffffff;
    static_assert(display::clusterReply(id, ClusterState::Waiting, false) == 0x07ffffff, "R");
    static_assert(display::clusterReply(id, ClusterState::Visible, false) == 0x17ffffff, "V");
    static_assert(display::clusterReply(id, ClusterState::Full, false) == 0x27ffffff, "B");
    static_assert(display::clusterReply(id, ClusterState::Unavailable, false) == 0x37ffffff, "E");
    static_assert(display::clusterReply(id, ClusterState::Visible, true) == 0x1fffffff, "event");
    static_assert(video::FrameBytes == video::Width * video::Height * 3 / 2, "YUV 4:2:0 frame");
    const Command lastPhase{17, 0, 'R', '2', 399};
    assert(lastPhase.valid());
    display::Lease lease;
    lease.renew(lastPhase, 1000000);
    assert(lease.brightness(1001000) == 1 && lease.brightness(1201000) == 0);
    const Command stop{}, prepare{-18, 0, 0, 0, 0}, next{18, 0, 0, 0, 0};
    const Command centre{17, 42, 'L', '1', 0}, cluster{17, 0, 'R', '2', 90};
    const Command left{-19, 0, 0, 0, 0, 'L'}, fusedCentre{19, 42, 0, 0, 0, 'L'};
    const Command right{-20, 0, 0, 0, 0, 'R'}, fusedCluster{20, 0, 'R', '2', 1, 'R'};
    int fd[2];
    assert(socketpair(AF_UNIX, SOCK_STREAM, 0, fd) == 0);
    auto push = [&](const Command &cmd) {
        assert(write(fd[1], &cmd, sizeof cmd) == sizeof cmd);
    };
    Control input(fd[0]);
    std::vector<Command> seen;
    auto apply = [&](Command cmd) {
        seen.push_back(cmd);
        return true;
    };

    // Both displays drain the entire burst before a ready picture is inspected.
    assert(input.drain(apply) == Result::Empty && seen.empty());
    for (const auto &view : {centre, cluster, fusedCentre, fusedCluster}) {
        for (const auto &change : {stop, prepare, next, centre, left, right}) {
            seen.clear();
            push(view);
            push({view.id, view.bridge, 0, 0, 0, view.fusion});
            push(change);
            assert(input.drain(apply) == Result::Empty);
            assert(seen.size() == 3 && seen[0].bridge == view.bridge && seen[0].side == view.side);
            assert(seen[0].level == view.level && seen[0].phase_ms == view.phase_ms);
            assert(seen[0].fusion == view.fusion && seen[1].fusion == view.fusion);
            assert(seen[2].fusion == change.fusion);
            assert(!seen[1].side && seen[1].bridge == view.bridge);
            assert(seen[2].id == change.id && seen[2].bridge == change.bridge);
        }
    }

    // Even the first bytes of a stop inhibit publication. Apply it exactly once.
    const auto *bytes = reinterpret_cast<const char *>(&stop);
    for (size_t n = 1; n < sizeof stop; ++n) {
        seen.clear();
        push(centre);
        assert(write(fd[1], bytes, n) == ssize_t(n));
        assert(input.drain(apply) == Result::Partial);
        assert(input.drain(apply) == Result::Partial && seen.size() == 1);
        assert(write(fd[1], bytes + n, sizeof stop - n) == ssize_t(sizeof stop - n));
        assert(input.drain(apply) == Result::Empty && seen.size() == 2 && !seen.back().id);
    }
    push(cluster);
    assert(input.drain([](Command) { return false; }) == Result::Error);
    assert(shutdown(fd[1], SHUT_WR) == 0);
    assert(input.drain(apply) == Result::Closed);
    close(fd[0]);
    close(fd[1]);

    assert(socketpair(AF_UNIX, SOCK_STREAM, 0, fd) == 0);
    Control invalid(fd[0]);
    const Command malformed[] = {
        {17, 0, 'R', '2', 400}, {17, 0, 'R', '2', 10, 'L'},
        {0, 0, 0, 0, 0, 'R'}, {-17, 42, 0, 0, 0, 'R'}, {-17, 0, 0, 0, 0, 'X'},
    };
    for (const auto &cmd : malformed) {
        push(cmd);
        assert(invalid.drain(apply) == Result::Error);
    }
    close(fd[0]);
    close(fd[1]);

    Control bad(-1);
    assert(bad.drain(apply) == Result::Error);
}
