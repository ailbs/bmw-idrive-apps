// SPDX-License-Identifier: GPL-3.0-or-later
#include "mosaic_frames.h"
#include "mosaic_fixture.h"
#include <cassert>
#include <chrono>
#include <cstdio>
#include <cstring>

using Bytes = std::vector<uint8_t>;
using namespace video;
using Clock = std::chrono::steady_clock;

static Bytes tiles(int a, int b) {
    Bytes frame(FrameBytes);
    for (int y = 0; y < Height * 3 / 2; ++y) {
        const int width = y < Height ? Width : Width / 2;
        for (int x = 0; x < Width; ++x)
            frame[y * Width + x] = uint8_t((x % width < width / 2 ? a : b) +
                (y < Height ? 0 : x < width ? 10 : 20));
    }
    return frame;
}

// A smooth wide-angle curve may lean, but its slope should not change
// abruptly between neighbouring grid rows. Coordinates are in 1/64 px.
static void curvature(bool left) {
    using namespace fusion::lens;
    for (bool rear : {true, false}) {
        Mesh map(left, rear);
        for (int dx : {0, 176, 240, 256, 304}) {
            map.build(left, rear, {dx, dx ? -32 : 0});
            for (int y = Grid; y < Height-Grid; y += Grid) {
                Mesh::Line a(map, y-Grid, 1), b(map, y, 1), c(map, y+Grid, 1);
                for (int x = Grid; x < Width; x += Grid) {
                    const auto p = a.at<1>(x), q = b.at<1>(x), r = c.at<1>(x);
                    if (q.x < 0 || q.x >= Width/2*64) continue;
                    assert(std::abs(p.x - 2*q.x + r.x) <= 32);
                    assert(std::abs(p.y - 2*q.y + r.y) <= 48);
                    // A narrow upright must not fold over or double in
                    // width as it passes from one cell to the next.
                    if (x+Grid == Width) continue;
                    const int sign = left == rear ? -1 : 1;
                    const int u = sign*(q.x - b.at<1>(x-Grid).x);
                    const int v = sign*(b.at<1>(x+Grid).x - q.x);
                    assert(std::min(u,v) > 0 && std::max(u,v) < 2*std::min(u,v));
                }
            }
        }
    }
}

// One frame of low contrast on a stationary pattern should not cause
// a large handover and an immediate jump back.
static void contrastDip(bool left) {
    const fusion::lens::Mesh rear(left, true), side(left, false);
    for (bool mirror : {true, false}) {
        fusion::Seam seam(left);
        seam.bounds(rear, side, 0);
        Bytes a(Width*Height, 55), b(Width*Height, 78);
        auto sample = [&](int contrast) {
            auto &tile = mirror ? b : a;
            for (int y = 0; y < Height; ++y)
                for (int x = 0; x < Width/2; ++x)
                    if ((x/18)%2) tile[y*Width+x] = (mirror ? 78 : 55) + contrast;
            seam.update(rear, side, a.data(), b.data());
        };
        sample(15);
        for (int contrast : {4, 15}) {
            int previous[Height];
            for (int y = 0; y < Height; ++y) previous[y] = seam.cut(y);
            sample(contrast);
            for (int y = 0; y < Height; ++y)
                assert(std::abs(previous[y]-seam.cut(y)) <= 48);
        }
    }
}

static void smallTarget(bool left, bool dark, bool reverse, int contrast, int sampleY, int disparity,
                        const fusion::Projection *aligned = nullptr, fusion::lens::Offset shift = {},
                        int vertical = 0);

// Paint the same scene through both lens maps with a known disparity.
// Repeated stripes have multiple valid matches and must not move the view.
static void alignment(bool left) {
    using Mesh = fusion::lens::Mesh;
    const Mesh rear(left, true), side(left, false);
    constexpr int dx = 64, dy = -16;
    auto draw = [&](const Mesh &map, auto pattern) {
        Bytes tile(Height * Width, 48);
        for (int y = 0; y < Height; ++y) {
            const Mesh::Line line(map, y, 1);
            for (int x = 0; x < Width; ++x) {
                const auto p = line.at<1>(x);
                const int u = (p.x + 32) / 64, v = (p.y + 32) / 64;
                if (u >= 0 && u < Width/2 && v >= 0 && v < Height)
                    tile[v*Width+u] = pattern(x, y);
            }
        }
        return tile;
    };
    auto estimate = [&](auto pattern, int xShift = dx, int yShift = dy) {
        const auto a = draw(rear, pattern);
        const auto b = draw(side, [&](int x, int y) { return pattern(x-xShift, y-yShift); });
        return fusion::Alignment::estimate(rear, side, a.data(), b.data()).shift;
    };
    const auto textured = estimate([](int x, int y) {
        const int i = (x+Width)/24, j = y/24;
        return 48 + (i*i + 7*i*j + 3*j*j) % 11 * 16;
    });
    assert(std::abs(textured.x-dx) <= 8 && std::abs(textured.y-dy) <= 8);
    const auto flat = estimate([](int, int) { return 48; });
    assert(!flat.x && !flat.y);
    const auto stripes = estimate([](int x, int) { return ((x+Width)/24)%2 ? 204 : 48; });
    assert(!stripes.x && !stripes.y);

    // A large offset must be supported across the field. A skyline
    // alone is not enough to move objects in the lower half.
    auto texture = [](int x, int y) {
        unsigned n = unsigned((x+Width)/24)*2654435761u + unsigned(y/24)*2246822519u;
        n = (n ^ (n >> 16))*2246822519u;
        return 36 + int(n >> 25);
    };
    const auto wide = estimate(texture, 240, -32);
    assert(wide.wide() && std::abs(wide.x-240) <= 8 && std::abs(wide.y+32) <= 8);
    const auto partial = estimate([&](int x, int y) {
        return y < Height/2 - 2*fusion::lens::Grid ? texture(x,y) : 48;
    }, 240, -32);
    assert(!partial.x && !partial.y);

    // Opening on a blank pair must produce a picture immediately. Once the
    // same textured scene arrives, a fresh view and the late match converge.
    Bytes a = tiles(48,48), b = a, current(FrameBytes), expected(FrameBytes);
    fusion::Projection early(left), late(left);
    early.render(a.data(), b.data(), current.data());
    assert(current == a);
    const auto rearTile = draw(rear, texture);
    const auto sideTile = draw(side, [&](int x, int y) { return texture(x-240,y+32); });
    for (int row = 0; row < Height; ++row) {
        const int i = row*Width;
        std::copy_n(rearTile.data()+i, Width/2, a.data()+i+Width/2);
        std::copy_n(sideTile.data()+i, Width/2, b.data()+i+(left ? 0 : Width/2));
    }
    late.render(a.data(), b.data(), expected.data());
    early.render(a.data(), b.data(), current.data());
    assert(current != expected);
    for (int i = 0; i < 24; ++i) early.render(a.data(), b.data(), current.data());
    early.reset();
    early.render(a.data(), b.data(), current.data());
    assert(current == expected);

    // A confirmed alignment survives a gap. Check both a displaced
    // foreground and its first picture with no motion history.
    early.reset();
    for (int row : {Height/3, 2*Height/3})
        for (int disparity : {-8*fusion::lens::Grid, 4*fusion::lens::Grid}) {
            smallTarget(left, false, false, 156, row, disparity, &early, wide);
            // Both cameras see the target, but it overlaps on very few rows.
            smallTarget(left, false, false, 156, row, disparity, &early, wide, 12);
        }

    // No votes across a discontinuity. Once the observation window closes
    // a passing foreground must not start another alignment search.
    fusion::Registration registration;
    Mesh testRear(left,true), testSide(left,false);
    auto update = [&](const Bytes &r, const Bytes &s) {
        return registration.update(testRear,testSide,left,r.data(),s.data());
    };
    Bytes blank(Height*Width,48);
    assert(update(blank,blank));  // initial bounds
    assert(!update(rearTile,sideTile));
    assert(!update(rearTile,sideTile));
    registration.discardPending();
    assert(!update(rearTile,sideTile));
    for (int i = 0; i < 12; ++i) assert(!update(blank,blank));
    for (int i = 0; i < 4; ++i) assert(!update(rearTile,sideTile));

    // Horizontal bands with varying spacing expose a residual scale error.
    // The original maps should stay unchanged when the bands already agree.
    auto bands = [&](const Mesh &map, float scale, int offset) {
        return draw(map, [=](int, int y) {
            const int t = int((y - offset + scale*(fusion::lens::Tilt::Pivot-64))/(1+scale)) + 50;
            return int(126 + 60*std::sin(.0011*t*t) + 50*std::cos(.0019*t*t));
        });
    };
    const auto back = bands(rear, 0, -dy/2);
    for (float scale : {0.f, .1875f, -.1875f}) {
        const auto mirror = bands(side, scale, dy/2);
        const auto tilt = fusion::VerticalAlignment::estimate(rear, side, back.data(), mirror.data(), {dx, dy});
        if (!scale) assert(!tilt.delta(480,160));
        else assert(std::abs(tilt.delta(480,160)-104*scale/(1+scale/2)) < 4);
    }
}

static void check(bool left) {
    fusion::Pair pair(left);
    Bytes rear = tiles(215, 30), side = tiles(left ? 100 : 195, left ? 195 : 100);
    auto push = [&](uint32_t n, uint32_t ts, int64_t us, int tag) {
        Bytes image = tag == 9 ? rear : side;
        return pair.push({n, ts, us, tag}, image, 0, us);
    };
    assert(!push(1, 10, 1000, 9));
    assert(!push(2, 3010, 34000, 0)); // unidentified frame breaks the pair
    assert(!push(3, 6010, 67000, 10));
    assert(!push(4, 15010, 99000, 9)); // too far apart on RTP clock
    assert(!push(5, 18010, 160000, 10)); // too far apart on receiver clock
    assert(!push(7, 21010, 180000, 9)); // decoder skipped one
    assert(!push(8, 24010, 210000, 9));
    assert(!push(9, 24010, 218000, 10)); // same timestamp
    pair.restart(1);
    assert(!push(10, 0xfffffff0u - 6000, 247000, 9));
    assert(push(11, 0xfffffff0u - 3000, 280000, 10) == 247000);
    const auto first = pair.pixels;
    assert(!push(12, 0xfffffff0u, 320000, 10));
    assert(push(13, 2984, 353000, 9) == 320000);
    assert(first == pair.pixels);
    assert(!push(14, 5984, 386000, 9));
    assert(!push(15, 8984, 419000, fusion::InvalidTag));
    assert(!push(16, 11984, 452000, 10));
    assert(!push(17, 14984, 485000, 3));
    const auto &counts = pair.counts();
    assert(counts.tag == 3 && counts.rtp == 2 && counts.gap == 1);
    assert(counts.seq == 1 && counts.same == 1 && !counts.replay);
    // Distinct colours for every source and both chroma planes. Check every
    // output pixel to catch a neighbouring camera or a U/V layout mistake.
    for (int row = 0; row < Height * 3 / 2; ++row) {
        const int width = row < Height ? Width : Width / 2;
        for (int col = 0; col < Width; ++col) {
            const int value = first[row * Width + col] - (row < Height ? 0 : col < width ? 10 : 20);
            const int x = left ? width - 1 - col % width : col % width;
            assert(value >= 30 && value <= 100);
            if (x < width / 4) assert(value == 30);
            if (x > 3 * width / 4) assert(value == 100);
            if (x > 0) {
                const int previous = first[row * Width + col + (left ? 1 : -1)];
                const int delta = first[row * Width + col] - previous;
                assert(delta >= 0 && delta <= 12);
            }
        }
    }
}

// The two colour components share coordinates but occupy different
// halves of each row. Complementary ramps must stay complementary.
static void chroma(bool left) {
    Bytes rear(FrameBytes, 80), side = rear, dst(FrameBytes);
    for (int y = Height; y < Height*3/2; ++y) {
        for (int x = 0; x < Width/2; ++x) {
            const int i = y*Width+x;
            rear[i] = (x+3*y)%128;
            side[i] = (2*x+y)%128;
            rear[i+Width/2] = 255-rear[i];
            side[i+Width/2] = 255-side[i];
        }
    }
    fusion::Projection view(left);
    view.render(rear.data(), side.data(), dst.data());
    for (int y = Height; y < Height*3/2; ++y)
        for (int i = y*Width; i < y*Width+Width/2; ++i)
            assert(std::abs(dst[i]+dst[i+Width/2]-255) <= 2);
}

// Sweep a high-contrast target across both lens footprints. A small
// disparity simulates movement between the two consecutive exposures.
static void crossing(bool left) {
    using Mesh = fusion::lens::Mesh;
    fusion::Projection view(left);
    Mesh rearMap(left, true), sideMap(left, false);
    Bytes rear = tiles(255, 48), side = tiles(left ? 48 : 255, left ? 255 : 48);
    Bytes dst(FrameBytes), first;
    const int y = 180;
    auto draw = [&](const Mesh &map, uint8_t *tile, int x) {
        Mesh::Line line(map, y, 1);
        int a = line.at<1>(x-50).x / 64, b = line.at<1>(x+50).x / 64;
        if (a > b) std::swap(a, b);
        for (int row = 120; row < 260; ++row) {
            auto pixels = tile + row * Width;
            for (int i = 0; i < Width/2; ++i)
                pixels[i] = i >= a && i <= b ? 204 : 48;
        }
    };
    for (int x = 310; x <= 680; x += 5) {
        draw(rearMap, rear.data()+Width/2, x);
        draw(sideMap, side.data()+(left ? 0 : Width/2), x+4);
        view.render(rear.data(), side.data(), dst.data());
        int start = -1, count = 0;
        for (int i = 0; i < Width; ++i) {
            if (dst[y*Width + (left ? Width-1-i : i)] < 126) continue;
            if (!count) start = i;
            assert(i == start + count); // single, uninterrupted silhouette
            ++count;
        }
        assert(std::abs(start - (x-50)) <= 8 && std::abs(count-100) <= 10);
        if (x == 310) first = dst;
    }
    view.reset();
    draw(rearMap, rear.data()+Width/2, 310);
    draw(sideMap, side.data()+(left ? 0 : Width/2), 314);
    view.render(rear.data(), side.data(), dst.data());
    assert(first == dst);
}

static constexpr int TargetRadius = 10;
static bool markTarget(const fusion::lens::Mesh::Line &line, uint8_t *tile, int x, int target) {
    int a = line.at<1>(x-TargetRadius).x / 64, b = line.at<1>(x+TargetRadius).x / 64;
    if (a > b) std::swap(a, b);
    const int y = line.at<1>(x).y / 64;
    if (a < 0 || b >= Width/2 || y < 6 || y+6 >= Height) return false;
    for (int row = y-6; row <= y+6; ++row)
        std::fill_n(tile + row*Width + a, b-a+1, target);
    return true;
}

// Parallax can put a small object on opposite sides of the seam. While
// both cameras see the whole object, the output should show it once.
static void smallTarget(bool left, bool dark, bool reverse, int contrast, int sampleY, int disparity,
                        const fusion::Projection *aligned, fusion::lens::Offset shift, int vertical) {
    using Mesh = fusion::lens::Mesh;
    Mesh rearMap(left, true), sideMap(left, false);
    if (aligned) {
        rearMap.build(left, true, shift);
        sideMap.build(left, false, shift);
    }
    Mesh::Line back(rearMap, sampleY+vertical/2, 1), mirror(sideMap, sampleY-vertical/2, 1);
    const int background = dark ? 48+contrast : 48, target = dark ? 48 : 48+contrast;
    Bytes rear(FrameBytes, background), side(FrameBytes, background), dst(FrameBytes);
    auto open = [&] { return aligned ? *aligned : fusion::Projection(left); };
    auto view = open();
    auto center = [&](fusion::Projection &projection) {
        projection.render(rear.data(), side.data(), dst.data());
        // Count substantial runs of foreground columns, ignoring thin blend fringes.
        int columns[Width] = {};
        for (int y = 0; y < Height; ++y)
            for (int i = 0; i < Width; ++i)
                columns[i] += (dst[y*Width+i] >= 48+contrast/2) != dark;
        int runs = 0, width = 0, count = 0, sum = 0;
        for (int i = 0; i < Width; ++i) {
            width = columns[i] >= 3 ? width+1 : 0;
            if (width == TargetRadius/2) ++runs;
            count += columns[i];
            sum += i*columns[i];
        }
        assert(runs == 1);
        return sum / count;
    };
    int tested = 0, previous = -1, handovers = 0;
    for (int step = Width/4; step < 3*Width/4; step += 5) {
        const int x = reverse ? Width-step : step;
        std::fill_n(rear.begin(), Width*Height, background);
        std::fill_n(side.begin(), Width*Height, background);
        if (!markTarget(back, rear.data()+Width/2, x, target) ||
            !markTarget(mirror, side.data()+(left ? 0 : Width/2), x+disparity, target)) continue;
        const int current = center(view);
        if (disparity < 0) {
            // Both copies could be lost in the gap. Keeping just one is
            // insufficient if opening later moves it to the other lens.
            auto fresh = open();
            assert(std::abs(current-center(fresh)) <= TargetRadius);
            // A wide profile can exhaust the usable rear footprint.
            // The other lens must then take over by the imposed disparity.
            if (tested && std::abs(current-previous) > TargetRadius) {
                ++handovers;
                assert(shift.wide() && handovers == 1);
                assert(std::abs(current-previous) <= TargetRadius + std::abs(disparity));
            }
            previous = current;
        }
        // Hold the first valid position through the observation window.
        // A stationary target must survive after motion cues disappear.
        if (!tested && contrast == 30 && disparity < 0)
            for (int i = 1; i < 13; ++i) center(view);
        ++tested;
    }
    assert(tested > 0);
}

// Both cameras see the same adjacent light and dark targets. Skirting
// the stronger contour must not remove the weaker one in both lenses.
static void neighbours(bool left, int y, int x, int disparity, int distance) {
    using Mesh = fusion::lens::Mesh;
    Mesh rearMap(left, true), sideMap(left, false);
    Mesh::Line back(rearMap, y, 1), mirror(sideMap, y, 1);
    Bytes rear(FrameBytes, 80), side(FrameBytes, 80), dst(FrameBytes);
    for (int offset : {0, distance}) {
        const int value = offset ? 50 : 224;
        const bool a = markTarget(back, rear.data()+Width/2, x+offset, value);
        const bool b = markTarget(mirror, side.data()+(left ? 0 : Width/2), x+disparity+offset, value);
        assert(a && b);
    }
    fusion::Projection view(left);
    for (int i = 0; i < 10; ++i) {
        view.render(rear.data(), side.data(), dst.data());
        int light = 0, dark = 0;
        for (int p = 0; p < Width*Height; ++p) {
            light += dst[p] >= 152;
            dark += dst[p] <= 65;
        }
        assert(light >= TargetRadius*TargetRadius && dark >= TargetRadius*TargetRadius);
    }
}

// Tile coordinates start at the edge facing the handover.
static void patch(Bytes &image, bool left, int x, int y, int w, int h, uint8_t luma) {
    const int start = left ? x : Width-x-w;
    for (int row = y; row < y+h; ++row)
        std::fill_n(image.begin() + row*Width + start, w, luma);
}

// The mirror may be the only lens seeing a target, including when the
// view opens. Its lower edge must survive a period of relative stillness.
static void approaching(bool left) {
    const auto rear = tiles(240, 48), empty = tiles(48, 48);
    Bytes dst(FrameBytes);
    for (int width : {60, 175}) {
        auto side = empty;
        if (width == 60) patch(side, left, 0, 210, width, 90, 204);
        else patch(side, left, 0, 120, width, 240, 204);
        for (bool present : {false, true}) {
            fusion::Projection view(left);
            if (!present) view.render(rear.data(), empty.data(), dst.data());
            for (int n = 0; n < 20; ++n) {
                view.render(rear.data(), side.data(), dst.data());
                assert(dst[300*Width + (left ? Width-1-475 : 475)] > 180);
            }
            view.render(rear.data(), empty.data(), dst.data());
            assert(*std::max_element(dst.begin(), dst.begin()+Width*Height) < 126);
            assert(dst[300*Width + (left ? Width-1-475 : 475)] == 48);
        }
    }
}

// A passing shadow below a stripe must not shift or resize the stripe.
static void shadow(bool left) {
    fusion::Projection view(left);
    const auto rear = tiles(240, 128);
    auto side = tiles(128, 128);
    patch(side, left, 86, 140, 8, 90, 210);
    Bytes dst(FrameBytes);
    auto stripe = [&]() {
        view.render(rear.data(), side.data(), dst.data());
        const auto row = dst.begin() + 188*Width;
        std::vector<bool> mask(Width);
        std::transform(row, row+Width, mask.begin(), [](uint8_t px) { return px > 170; });
        return mask;
    };
    const auto initial = stripe();
    assert(std::count(initial.begin(), initial.end(), true) >= 5);
    for (int shade : {28, 128}) {
        patch(side, left, 6, 231, 104, 55, shade);
        for (int i = 0; i < 8; ++i) assert(stripe() == initial);
    }
}

static void metadata() {
    fusion::Origins sources;
    auto submit = [&](uint32_t i, std::initializer_list<Bytes> tags) {
        Bytes data;
        for (const auto &sei : tags) {
            data.insert(data.end(), {0, 0, 0, 1});
            data.insert(data.end(), sei.begin(), sei.end());
        }
        data.insert(data.end(), {0, 0, 0, 1, 0x65, 0x88});
        sources.submit(i, i * 3000, i * 33000, data.data(), data.size());
    };
    for (int n = 1; n <= 11; ++n) submit(n, {mosaicSei(n % 2 ? 9 : 10)});
    assert(sources.at(0).tag == 9 && sources.at(1).tag == 10);
    assert(sources.at(3).ticks == 24000 && sources.at(3).arrived == 264000);
    assert(!sources.at(-1).tag && !sources.at(8).tag);
    woc::VideoFrame side{};
    side.held = side.output_held = 8;
    assert(!sources.permitsSide(side));
    side.held = side.output_held = 0;
    assert(!sources.permitsSide(side));
    submit(12, {mosaicSei(3)});
    assert(sources.permitsSide(side));
    side.output_held = 1;
    assert(!sources.permitsSide(side));
    // A residual mosaic in preparation must not mask the need for a
    // clean decoder after the guard, even when only VPP lost its timestamp.
    side.output_held = -1;
    assert(sources.missingTimestamp(side) && !sources.permitsSide(side));
    side.held = -1;
    assert(sources.missingTimestamp(side) && !sources.permitsSide(side));
    submit(1, {});
    assert(!sources.at(0).tag && !sources.at(1).tag && sources.permitsSide(side));
    submit(2, {mosaicSei(4)});
    assert(sources.permitsSide(side));
    side.held = side.output_held = 0;
    submit(3, {mosaicSei(9), mosaicSei(10)});
    assert(!sources.permitsSide(side));
    Bytes damaged = mosaicSei(9);
    damaged.pop_back();
    submit(4, {damaged});
    assert(!sources.permitsSide(side));
    submit(5, {});
    assert(sources.permitsSide(side));
    side.held = side.output_held = 1;
    assert(!sources.permitsSide(side));
}

static void timing() {
    fusion::Capture capture(true, 50, 1000);
    Bytes image = tiles(50, 90);
    woc::VideoFrame frame{};
    frame.atlas = &image;
    frame.source_w = 1280;
    frame.source_h = 480;
    frame.output_held = 0;
    uint32_t ssrc = 1;
    auto push = [&](int n, int64_t delay = 0) {
        fusion::Frame f{uint32_t(n), uint32_t(n * 3000), n * 33000, n % 2 ? 9 : 10};
        capture.submitted(f, ssrc);
        return capture.compose(frame, f, 50000, f.arrived + delay);
    };
    assert(!push(1) && !push(2)); // first tile before authorization
    frame.output_held = 1;
    assert(!push(3)); // scaled surface belongs to another input
    frame.output_held = 0;
    assert(!push(4));
    frame.source_h = 720;
    assert(!push(5)); // unexpected camera layout
    frame.source_h = 480;
    assert(!push(6) && !push(7, 120001));
    // Each arrives at the pairer at age 100 ms. At composition #8 is
    // already 133 ms old. Keep #9 and accept it at exactly 120 ms.
    assert(!push(8, 100000) && !push(9, 100000));
    assert(push(10, 87000) == 297000);
    // #6 also expired when #7 was late. #9 passed at the exact limit.
    assert(capture.report() ==
        "Fusion request=50 side=L rear=5 sides=5 unknown=0 unmatched=1 layout=1 pairs=1"
        " firstMs=416 gapUs=33000 guard=1 stale=1 expired=2 maxAgeUs=153001");

    // New packet arrivals cannot keep an old pair alive. Even a missing
    // timestamp between repeats must preserve the published RTP watermark.
    int64_t arrived = 417000;
    auto next = [&](uint32_t serial, uint32_t ticks) {
        arrived += 33000;
        fusion::Frame f{serial, ticks, arrived, serial % 2 ? 9 : 10};
        capture.submitted(f, ssrc);
        const auto start = capture.compose(frame, f, 50000, arrived);
        if (start) assert(start == arrived - 33000);
        return start != 0;
    };
    assert(!next(11, 27000) && !next(12, 30000));
    frame.output_held = -1;
    assert(!next(13, 33000));
    frame.output_held = 0;
    assert(!next(14, 27000) && !next(15, 30000));
    assert(!next(16, 30000) && !next(17, 33000)); // overlaps last output
    assert(next(18, 36000));
    // A local decoder restart must not release a complete old pair.
    assert(!next(1, 24000) && !next(2, 27000));
    assert(!next(3, 39000) && next(4, 42000));
    // A single foreign picture must not forget A or consume a clock.
    for (ssrc = 100; ssrc < 120; ++ssrc) assert(!next(1, 100));
    ssrc = 1;
    assert(!next(1, 39000) && !next(2, 42000));
    assert(!next(3, 45000) && next(4, 48000));

    // B can cross its own wrap even if A publishes between its two pairs.
    ssrc = 2;
    assert(!next(1, 0xfffffff0u - 3000) && next(2, 0xfffffff0u));
    ssrc = 1;
    assert(!next(1, 39000) && !next(2, 42000));
    assert(!next(3, 51000) && next(4, 54000));
    ssrc = 2;
    assert(!next(1, 2984) && next(2, 5984));
    assert(!next(3, 0xfffffff0u) && !next(4, 2984)); // old pair across wrap

    // No eviction on exhaustion. A known source can still advance.
    for (ssrc = 3; ssrc <= 8; ++ssrc) assert(!next(1, 1) && next(2, 3001));
    assert(!next(1, 1) && !next(2, 3001));
    ssrc = 1;
    assert(!next(1, 51000) && !next(2, 54000));
    assert(!next(3, 57000) && next(4, 60000));
    const auto line = capture.report();
    assert(line.find(" firstMs=416 gapUs=33000 ") != std::string::npos);
    assert(line.find(" source=2 replay=15") != std::string::npos);
}

static void ageLimits() {
    fusion::Capture capture(false, 51, 1000);
    Bytes image = tiles(50, 90);
    woc::VideoFrame frame{};
    frame.atlas = &image;
    frame.source_w = 1280;
    frame.source_h = 480;
    frame.output_held = 0;
    auto submit = [&](fusion::Frame input, int64_t now) {
        capture.submitted(input, 1);
        return capture.compose(frame, input, 100000, now);
    };
    // The old frame was received during the guard even though it is
    // more than 120 ms old. It must not inflate the stale count.
    assert(!submit({1, 1, 90000, 9}, 220000));
    assert(!submit({2, 5401, 100000, 10}, 220000));
    assert(!submit({3, 10801, 160000, 9}, 220001));
    assert(capture.report() ==
        "Fusion request=51 side=R rear=2 sides=1 unknown=0 unmatched=0 layout=0 pairs=0"
        " guard=1 stale=0 expired=1 maxAgeUs=120001");
    // The latest frame was kept. The next pair is valid at exactly
    // 60 ms on each clock and 120 ms total age.
    assert(submit({4, 16201, 220000, 10}, 280000) == 160000);
    assert(capture.report().find(" pairs=1 firstMs=279 gapUs=60000 ") != std::string::npos);
}

static void bench(bool left) {
    Bytes rear(FrameBytes), side(FrameBytes), dst(FrameBytes);
    for (int i = 0; i < FrameBytes; ++i) {
        rear[i] = uint8_t(i * 137 + i / Width);
        side[i] = uint8_t(i * 17 + i / 23);
    }
    std::vector<double> times;
    times.reserve(400);
    const auto init = Clock::now();
    fusion::Projection view(left);
    const auto ready = Clock::now();
    int sum = 0;
    double first = 0;
    for (int i = -20; i < 400; ++i) {
        // Move the same strip across the sampled regions of both lenses.
        // The rear is always the right tile. Input setup is not timed.
        const int x = (i+20)*5 % 200;
        const auto luma = uint8_t((i+20)*7);
        patch(side, left, x, 130, 80, 180, luma);
        patch(rear, false, 200-x, 130, 80, 180, luma);
        const auto start = Clock::now();
        view.render(rear.data(), side.data(), dst.data());
        const auto end = Clock::now();
        sum += dst[Width * Height / 2 + Width/2 + x - 100];
        const auto us = std::chrono::duration<double, std::micro>(end - start).count();
        if (i == -20) first = us;
        if (i >= 0) times.push_back(us);
    }
    std::sort(times.begin(), times.end());
    std::printf("%s: init=%.1f us, first=%.1f us, p50=%.1f us, p95=%.1f us, n=%zu, pair buffers+maps=%zu bytes, checksum=%d\n",
                left ? "left" : "right", std::chrono::duration<double, std::micro>(ready - init).count(),
                first, times[199], times[379], times.size(), sizeof(fusion::Pair) + 2 * FrameBytes, sum);
}

int main(int argc, char **argv) {
    if (argc == 1) {
        metadata();
        timing();
        ageLimits();
        alignment(true);
        alignment(false);
        check(true);
        check(false);
        crossing(true);
        crossing(false);
        for (bool left : {true, false}) {
            curvature(left);
            chroma(left);
            contrastDip(left);
            smallTarget(left, true, true, 30, 80, 40);
            for (int disparity : {-40, 40}) {
                smallTarget(left, false, false, 156, 180, disparity);
                smallTarget(left, true, true, 156, 180, disparity);
                smallTarget(left, false, false, 30, 180, disparity);
                smallTarget(left, true, false, 30, 260, disparity);
                smallTarget(left, false, true, 30, 180, disparity);
            }
            smallTarget(left, false, false, 156, 180, -100);
            // A gap wider than the motion window can hide both images.
            for (int row : {80, 180, 340}) {
                smallTarget(left, false, false, 156, row, -130);
                smallTarget(left, true, true, 30, row, -130);
            }
        }
        neighbours(true, 180, 522, -100, 55);
        neighbours(false, 260, 486, -70, 48);
        neighbours(false, 88, 328, 56, 48);
        neighbours(true, 282, 550, -85, -35);
        approaching(true);
        approaching(false);
        shadow(true);
        shadow(false);
        puts("fusion_test: ok");
        return 0;
    }
    if (!std::strcmp(argv[1], "bench")) {
        bench(true);
        bench(false);
        return 0;
    }
    if (std::strcmp(argv[1], "L") && std::strcmp(argv[1], "R")) return 1;
    // Offline replay accepts two packed atlases per output frame.
    fusion::Projection view(*argv[1] == 'L');
    Bytes rear(FrameBytes), sides(FrameBytes), dst(FrameBytes);
    for (;;) {
        const size_t size = std::fread(rear.data(), 1, FrameBytes, stdin);
        if (!size && std::feof(stdin)) return 0;
        if (size != FrameBytes || std::fread(sides.data(), 1, FrameBytes, stdin) != FrameBytes) return 1;
        view.render(rear.data(), sides.data(), dst.data());
        if (std::fwrite(dst.data(), 1, FrameBytes, stdout) != FrameBytes) return 1;
    }
}
