// SPDX-License-Identifier: GPL-3.0-or-later
#include "centre_output.h"
#include <cassert>
#include <vector>
#include <csignal>
#include <sys/resource.h>

int main() {
    const auto pid = static_cast<uint32_t>(getpid());
    display::Command cmd{17, pid, 'R', '2', 0};
    assert(cmd.valid());
    auto invalid = cmd;
    invalid.phase_ms = 400;
    assert(!invalid.valid());
    invalid = cmd;
    invalid.id = -17;
    assert(!invalid.valid());

    char file[128];
    std::snprintf(file, sizeof file, "../dist/native/mgu-video-turn-view-assist-%u-17", pid);
    const int fd = open(file, O_CREAT | O_EXCL | O_RDWR, 0600);
    assert(fd >= 0);
    std::vector<uint8_t> atlas(video::FrameBytes, 72);
    centre::Output out;
    // A rejected file keeps this request on the centre display. Even if
    // the file becomes valid, a heartbeat cannot reopen the failed writer.
    out.select(cmd, 0);
    assert(out.active());
    assert(!out.publish(atlas.data(), 1));
    assert(ftruncate(fd, 64 + 3 * video::FrameBytes) == 0);
    assert(out.renew(cmd, 2));
    assert(!out.publish(atlas.data(), 3));
    out.select({}, 4);
    assert(!out.active());

    out.select(cmd, 5);
    out.select({}, 6);
    assert(!out.publish(atlas.data(), 7)); // withdrawn during a live lease
    out.select(cmd, 8);
    invalid = cmd;
    ++invalid.bridge;
    assert(!out.renew(invalid, 9));
    assert(unlink(file) == 0); // A retired fd cannot follow the next request's name.
    auto verify = [&](uint32_t seq, bool lit) {
        uint32_t head[2];
        assert(pread(fd, head, 8, 16) == 8);
        assert(head[0] == seq && head[1] == seq % 3);
        const off_t pos = 64 + head[1] * video::FrameBytes +
                          (video::Height / 2 + 1) * video::Width - 1;
        uint8_t right = 0;
        assert(pread(fd, &right, 1, pos) == 1);
        assert(lit ? right > 180 : right == 72);
    };
    assert(out.publish(atlas.data(), 90000));
    verify(1, true);
    assert(out.publish(atlas.data(), 240000));
    verify(2, false);
    cmd.level = '1';
    out.renew(cmd, 300000);
    assert(out.publish(atlas.data(), 700000));
    verify(3, true);
    cmd.side = cmd.level = 0;
    out.renew(cmd, 800000);
    assert(out.publish(atlas.data(), 1499999));
    verify(4, false);
    assert(!out.publish(atlas.data(), 1500000));
    verify(4, false);

    // Constrain the next write to a partial slot. No sequence may be published.
    out.renew(cmd, 1600000);
    std::signal(SIGXFSZ, SIG_IGN);
    const rlimit limit{64 + 2 * video::FrameBytes + 8, 64 + 2 * video::FrameBytes + 8};
    assert(setrlimit(RLIMIT_FSIZE, &limit) == 0);
    assert(!out.publish(atlas.data(), 1600001));
    verify(4, false);
    assert(out.active());
    assert(out.renew(cmd, 1600002));
    assert(!out.publish(atlas.data(), 1600002));
    verify(4, false);
    out.select({}, 1700000);
    assert(!out.active());
    close(fd);
}
