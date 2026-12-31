// SPDX-License-Identifier: GPL-3.0-or-later
#include "mosaic_tag.h"
#include "mosaic_fixture.h"
#include <cassert>
#include <cstdio>
#include <initializer_list>

namespace {
using Bytes = std::vector<uint8_t>;
using fusion::InvalidTag;

Bytes accessUnit(std::initializer_list<Bytes> nals) {
    Bytes au;
    for (const auto &nal : nals) {
        au.insert(au.end(), {0, 0, 0, 1});
        au.insert(au.end(), nal.begin(), nal.end());
    }
    return au;
}

int tag(const Bytes &au) { return fusion::mosaicTag(au.data(), au.size()); }
} // namespace

int main() {
    const Bytes rear = mosaicSei(9), sides = mosaicSei(10);
    const Bytes slice = {0x65, 0xb8};
    const Bytes good = accessUnit({{0x09, 0x10}, {0x67, 0x64}, {0x68, 0xee}, rear, slice});
    assert(tag(good) == 9);
    for (size_t size = 0; size < good.size(); ++size)
        assert(fusion::mosaicTag(good.data(), size) == InvalidTag);
    assert(tag(accessUnit({sides, {0x41, 0xe0}})) == 10);
    assert(tag(accessUnit({slice})) == 0);
    assert(tag(accessUnit({slice, sides})) == 0);
    assert(tag(accessUnit({rear, sides, slice})) == InvalidTag);
    assert(tag(accessUnit({sides, sides, slice})) == 10);
    for (int n : {3, 4}) {
        const auto side = mosaicSei(uint8_t(n));
        assert(tag(accessUnit({side, slice})) == n);
        assert(tag(accessUnit({side, rear, slice})) == InvalidTag);
    }
    assert(tag(accessUnit({mosaicSei(3), mosaicSei(4), slice})) == InvalidTag);
    for (int n : {0, 5, 6, 7, 8, 11, 255})
        assert(tag(accessUnit({mosaicSei(uint8_t(n)), slice})) == InvalidTag);

    // An unknown identifier is unrelated. Conflicting camera metadata,
    // including standby, parking and a truncated ICAM2 header, vetoes the AU.
    Bytes other = rear;
    other[3] ^= 0x01;
    assert(tag(accessUnit({other, slice})) == 0);
    assert(tag(accessUnit({other, sides, slice})) == 10);
    Bytes bad = sides;
    bad[20] = 50;
    assert(tag(accessUnit({rear, bad, slice})) == InvalidTag);
    bad[20] = 1;
    assert(tag(accessUnit({bad, slice})) == InvalidTag);
    bad[20] = 51;
    bad[21] = 2;
    assert(tag(accessUnit({bad, slice})) == InvalidTag);
    bad = rear;
    bad.erase(bad.end() - 2);
    bad[2] = 19;
    assert(tag(accessUnit({bad, sides, slice})) == InvalidTag);

    Bytes mixed = rear;
    mixed.insert(mixed.end() - 1, sides.begin() + 1, sides.end() - 1);
    assert(tag(accessUnit({mixed, slice})) == InvalidTag);
    // Extended payload type, escaped zeroes and extended size, all in one SEI.
    Bytes extended = {6, 255, 3, 3, 0, 0, 3, 1, 5, 255, 1};
    extended.insert(extended.end(), sides.begin() + 3, sides.end() - 1);
    extended.insert(extended.end(), 236, 0x40);
    extended.push_back(0x80);
    assert(tag(accessUnit({extended, slice})) == 10);
    extended[7] = 4; // illegal emulation prevention byte
    assert(tag(accessUnit({extended, slice})) == InvalidTag);

    for (const Bytes &invalid : std::initializer_list<Bytes>{
             {6, 255}, {6, 5, 255}, {6, 5, 20, 0x80}, {6, 1, 3, 0, 0, 3}}) {
        assert(tag(accessUnit({rear, invalid, slice})) == InvalidTag);
    }
    bad = sides;
    bad.pop_back();
    assert(tag(accessUnit({bad, slice})) == InvalidTag);
    bad = sides;
    bad.insert(bad.end() - 1, {5, 20, 1});
    assert(tag(accessUnit({bad, slice})) == InvalidTag);
    std::puts("mosaic tags passed");
}
