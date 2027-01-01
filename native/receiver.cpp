// SPDX-License-Identifier: GPL-3.0-or-later
#include "receiver.h"
#include "video_profile.h"
#include "stream.h"
#include "mosaic_frames.h"
#include <algorithm>
#include <memory>
#include <cerrno>
#include <cstdio>
#include <unistd.h>

#ifdef TVA_HOST_TEST
void test_pause();
#endif

using Clock = woc::PacketQueue;

bool Receiver::start(const char *bus, const char *device, Report report) {
    std::string error;
    if (!avb_.start(bus, [this](const uint8_t *p, size_t n) {
        const auto id = capture_.load();
        const auto wanted = wanted_.load().id;
        if (id && (id == wanted || id == -wanted)) queue_.push(p, n, id);
    }, &error)) {
        std::fprintf(stderr, "%s\n", error.c_str());
        return false;
    }
    if (pipe(ready_) < 0) {
        std::perror("Decoder notification pipe");
        return false;
    }
    worker_ = std::thread([this, device, report] {
        std::string failure;
        decode(device, failure, report);
        if (!failure.empty()) std::fprintf(stderr, "%s\n", failure.c_str());
        close(ready_[1]); // Wake the display loop on a decoder failure.
    });
    return true;
}

Receiver::~Receiver() {
    if (worker_.joinable()) {
        wanted_.store({0, 0});
        queue_.close();
        worker_.join();
        close(ready_[0]);
    }
}

void Receiver::select(int32_t id, int32_t fusion) {
    wanted_.store({id, fusion});
    queue_.wake();
}

// Coalesce pictures while the display is busy. A single wake byte covers
// the slot until take() swaps it out. No image data crosses the pipe.
void Receiver::post(int32_t id, int64_t arrived, std::vector<uint8_t> *pixels) {
    std::lock_guard<std::mutex> lock(mutex_);
    const bool wake = latest_.id == 0;
    latest_.id = id;
    latest_.arrived = arrived;
    if (pixels) latest_.pixels.swap(*pixels);
    if (wake) {
        const char byte = 1;
        ssize_t n;
        do { n = write(ready_[1], &byte, 1); } while (n < 0 && errno == EINTR);
        if (n != 1) {
            std::perror("Decoder notification");
            queue_.close();
        }
    }
}

bool Receiver::take(Picture &out) {
    char byte;
    ssize_t n;
    do { n = read(ready_[0], &byte, 1); } while (n < 0 && errno == EINTR);
    if (n != 1) return false;
    std::lock_guard<std::mutex> lock(mutex_);
    out.id = latest_.id;
    out.arrived = latest_.arrived;
    if (out.id > 0) out.pixels.swap(latest_.pixels);
    latest_.id = 0;
    return true;
}

namespace {
// Request-local times share the journal's origin. Zero is a valid elapsed time.
struct Reception {
    int64_t packetMs = -1, decodedMs = -1, postedMs = -1;
    int32_t maxHeld = -1;
    unsigned decoded = 0, corrupt = 0;
    std::string describe(const Stream::InputStats &s, bool authorized, bool failed) const {
        std::string text = " auth=" + std::to_string(authorized) +
            " packetMs=" + std::to_string(packetMs) + " sps=" + std::to_string(s.sawSps) +
            " decodedMs=" + std::to_string(decodedMs) + " decoded=" + std::to_string(decoded);
        if (decoded) text += " maxHeld=" + std::to_string(maxHeld);
        if (postedMs >= 0) text += " postedMs=" + std::to_string(postedMs);
        if (corrupt) text += " corrupt=" + std::to_string(corrupt);
        if (s.queuedOut) text += " queueLate=" + std::to_string(s.queuedOut);
        if (s.overflow) text += " overflow=" + std::to_string(s.overflow);
        if (s.gaps) text += " loss=" + std::to_string(s.gaps);
        if (s.bad) text += " damaged=" + std::to_string(s.bad);
        if (failed) text += " decoderError=1";
        return text;
    }
};
}

void Receiver::decode(const char *device, std::string &error, const Report &report) {
    int32_t selected = 0, request = 0;
    int64_t started = 0, publishAfter = 0, arrived = 0;
    Reception input;
    int64_t outputsAfterGuard = 0;
    bool earlySequence = false, missingTimestamp = false;
    std::unique_ptr<fusion::Capture> fusionView;
    fusion::Origins origins;
    Stream stream(device, [&](const woc::VideoFrame &f) {
        if (f.corrupted || !f.atlas || f.atlas->size() != video::FrameBytes) {
            ++input.corrupt;
            return;
        }
        if (!input.decoded++) {
            input.decodedMs = (Clock::now_us() - started) / 1000;
            std::fprintf(stderr, "First decoded frame request=%d elapsed_ms=%lld\n", request,
                         (long long)input.decodedMs);
        }
        if (fusionView) {
            input.maxHeld = std::max(input.maxHeld, f.held);
            if (!publishAfter || wanted_.load().id != request) return;
            const auto older = fusionView->compose(f, origins.at(f.held), publishAfter, Clock::now_us());
            if (older && wanted_.load().id == request) {
                post(request, older, &fusionView->pixels());
                if (input.postedMs < 0) input.postedMs = (Clock::now_us() - started) / 1000;
            }
            return;
        }
        // Decode continuously, but never forward a frame during preparation.
        // Even a rejected residual mosaic can reveal missing timestamps.
        // Record that before filtering so the post-guard reset still runs.
        const bool early = !publishAfter || arrived < publishAfter;
        if ((early || earlySequence) && origins.missingTimestamp(f)) missingTimestamp = true;
        if (missingTimestamp || early || !origins.permitsSide(f)) return;
        // A delayed decoder can return a pre-authorization surface on a new input.
        ++outputsAfterGuard;
        if (f.held >= outputsAfterGuard) return;
#ifdef TVA_HOST_TEST
        test_pause();
#endif
        if (wanted_.load().id == request) post(request, arrived, f.atlas);
    });

    stream.onUnit([&](uint32_t serial, const uint8_t *unit, size_t size) {
        origins.submit(serial, stream.timestamp(), stream.arrived(), unit, size);
        if (fusionView) fusionView->submitted(origins.at(0), stream.ssrc());
    });

    auto finish = [&] {
        if (!fusionView) return;
        const auto line = fusionView->report() + input.describe(stream.stats(), publishAfter != 0, !error.empty());
        std::fprintf(stderr, "%s\n", line.c_str());
        report(line);
        fusionView.reset();
    };

    Clock::Packet packet;
    while (!queue_.closed()) {
        const auto selection = wanted_.load();
        const auto next = selection.id;
        if (next != selected) {
            const bool promote = next > 0 && selected == -next;
            selected = next;
            outputsAfterGuard = 0;
            if (!promote) {
                capture_.store(0);
                finish();
            }
            const auto now = Clock::now_us();
            publishAfter = next > 0 ? now + 120000 : 0;
            if (!promote) {
                request = next < 0 ? -next : next;
                if (selection.fusion)
                    fusionView = std::make_unique<fusion::Capture>(selection.fusion == 'L', request, now);
                started = now;
                input = {};
                earlySequence = missingTimestamp = false;
                if (!stream.select(request, &error, bool(fusionView))) break;
                if (wanted_.load().id != selected) continue;
                capture_.store(request);
                if (next < 0) post(next, 0, nullptr);
            }
        }
        if (!queue_.pop(&packet, -1) || packet.source != request) continue;
        // A stop or new request can wake pop with an old packet still queued.
        const auto wanted = wanted_.load().id;
        if (wanted != selected && wanted != request) continue;
        arrived = packet.arrived_us;
        if (input.packetMs < 0) {
            input.packetMs = (arrived - started) / 1000;
            std::fprintf(stderr, "First video packet request=%d elapsed_ms=%lld\n", request,
                         (long long)input.packetMs);
        }
        const bool early = !publishAfter || arrived < publishAfter;
        if (!early && missingTimestamp) {
            // Reset outside the frame callback. Only packets received after
            // the guard can enter the new decoder.
            std::fprintf(stderr, "Waiting for fresh sequence request=%d (no frame timestamp)\n", request);
            if (!stream.select(request, &error)) break;
            earlySequence = missingTimestamp = false;
            outputsAfterGuard = 0;
        }
        if (!stream.push(packet, &error)) break;
        if (early) earlySequence = stream.hasSequenceHeader();
    }
    finish();
}
