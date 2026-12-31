// SPDX-License-Identifier: GPL-3.0-or-later
#pragma once

#include <algorithm>
#include <cstddef>
#include <cstdint>
#include <cstring>

namespace fusion {
// A legacy stream may have no ICAM2 metadata. Never treat a rejected
// header or conflicting views as an untagged side picture.
constexpr int InvalidTag = -1;
inline bool mosaicView(int tag) { return tag == 9 || tag == 10; }
inline bool sideView(int tag) { return tag == 3 || tag == 4; }

namespace detail {
// SEI payload lengths count unescaped bytes. Keep only the ICAM2 header,
// even when the camera attaches telemetry after the perspective.
class MosaicSei {
public:
    MosaicSei(const uint8_t *begin, const uint8_t *end) : p_(begin), end_(end) {}

    bool read(int &tag) {
        static constexpr uint8_t camera[] = {
            0xb6, 0x2c, 0x66, 0x63, 0x35, 0x62, 0x42, 0x6c,
            0xfb, 0x62, 0x5e, 0xf1, 0x45, 0xd3, 0x41, 0x53
        };
        while (end_ - p_ > 1) {
            size_t type, length;
            if (!number(type) || !number(length) || length > size_t(end_ - p_)) return false;
            uint8_t header[20];
            for (size_t i = 0; i < length; ++i) {
                const int byte = next();
                if (byte < 0) return false;
                if (i < sizeof header) header[i] = uint8_t(byte);
            }
            if (type != 5) continue; // user_data_unregistered
            if (length < sizeof camera) return false;
            if (std::memcmp(header, camera, sizeof camera)) continue;
            // Byte 16 is opaque. Require DR_ACTIVE and MODE_MOSAIK in the
            // decoded picture's own metadata, independently of the grant.
            if (length < sizeof header || header[17] != 51 || header[18] != 50) return false;
            const int view = header[19];
            if ((!mosaicView(view) && !sideView(view)) || (tag && tag != view)) return false;
            tag = view;
        }
        return p_ != end_ && *p_ == 0x80; // rbsp_trailing_bits
    }

private:
    int next() {
        if (p_ == end_) return -1;
        if (zeros_ == 2) {
            if (*p_ < 3) return -1;
            if (*p_ == 3) {
                ++p_;
                if (p_ == end_ || *p_ > 3) return -1;
            }
            zeros_ = 0;
        }
        zeros_ = *p_ ? 0 : zeros_ + 1;
        return *p_++;
    }

    bool number(size_t &value) {
        value = 0;
        for (;;) {
            const int byte = next();
            if (byte < 0) return false;
            value += byte; // NalReader bounds the entire access unit to 4 MiB.
            if (byte != 255) return true;
        }
    }

    const uint8_t *p_, *end_;
    int zeros_ = 0;
};
} // namespace detail

// NalReader supplies four-byte start codes and starts a new access unit
// for an SEI after a slice. Stop at the first slice without scanning pixels.
// 0 = no camera tag, 3/4 = side, 9 = front | rear, 10 = left | right.
inline int mosaicTag(const uint8_t *data, size_t size) {
    static constexpr uint8_t start[] = {0, 0, 0, 1};
    if (size < 6 || std::memcmp(data, start, sizeof start)) return InvalidTag;
    const auto end = data + size;
    int tag = 0;
    for (auto p = data; end - p >= 6;) {
        p += sizeof start;
        const uint8_t header = *p++;
        if (header & 0x80) return InvalidTag;
        const unsigned type = header & 31;
        if (type >= 1 && type <= 5) return tag;
        const auto boundary = std::search(p, end, start, start + sizeof start);
        if (type == 6 && (header != 6 || !detail::MosaicSei(p, boundary).read(tag))) return InvalidTag;
        p = boundary;
    }
    return InvalidTag;
}
} // namespace fusion
