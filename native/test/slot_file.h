// SPDX-License-Identifier: GPL-3.0-or-later
#pragma once
#include <cassert>
#include <cstdlib>
#include <unistd.h>

// macOS test only. The renderer must obtain the descriptor over SCM_RIGHTS.
// Linux uses the client's actual sealed memfd.
inline int test_slot_file(size_t bytes) {
    char file[] = "../dist/native/cluster-shm-XXXXXX";
    const int fd = mkstemp(file);
    assert(fd >= 0);
    assert(unlink(file) == 0);
    assert(ftruncate(fd, static_cast<off_t>(bytes)) == 0);
    return fd;
}
