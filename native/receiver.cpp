// SPDX-License-Identifier: GPL-3.0-or-later
#include "receiver.h"
#include "video_profile.h"
#include "stream.h"
#include "mosaic_frames.h"
#include <memory>
#include <cerrno>
#include <cstdio>
#include <unistd.h>

#ifdef TVA_HOST_TEST
void test_pause();
#endif

using Clock = woc::PacketQueue;

bool Receiver::start(const char *bus, const char *device) {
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
    worker_ = std::thread([this, device] {
        std::string failure;
        decode(device, failure);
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

void Receiver::decode(const char *device, std::string &error) {
    int32_t selected = 0, request = 0;
    int64_t started = 0, publishAfter = 0, arrived = 0;
    bool firstPacket = false, firstFrame = false;
    int64_t outputsAfterGuard = 0;
    bool earlySequence = false, missingTimestamp = false;
    std::unique_ptr<fusion::Capture> fusionView;
    fusion::Origins origins;
    Stream stream(device, [&](const woc::VideoFrame &f) {
        if (f.corrupted || !f.atlas || f.atlas->size() != video::FrameBytes) return;
        if (!firstFrame) {
            firstFrame = true;
            std::fprintf(stderr, "First decoded frame request=%d elapsed_ms=%lld\n", request,
                         (long long)((Clock::now_us() - started) / 1000));
        }
        if (fusionView) {
            if (!publishAfter || wanted_.load().id != request) return;
            const auto older = fusionView->compose(f, origins.at(f.held), publishAfter, Clock::now_us());
            if (older && wanted_.load().id == request) post(request, older, &fusionView->pixels());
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

    Clock::Packet packet;
    while (!queue_.closed()) {
        const auto selection = wanted_.load();
        const auto next = selection.id;
        if (next != selected) {
            const bool promote = next > 0 && selected == -next;
            selected = next;
            outputsAfterGuard = 0;
            const auto now = Clock::now_us();
            publishAfter = next > 0 ? now + 120000 : 0;
            if (!promote) {
                capture_.store(0);
                request = next < 0 ? -next : next;
                fusionView.reset();
                if (selection.fusion)
                    fusionView = std::make_unique<fusion::Capture>(selection.fusion == 'L', request, now);
                started = now;
                firstPacket = firstFrame = false;
                earlySequence = missingTimestamp = false;
                if (!stream.select(request, &error, bool(fusionView))) return;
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
        if (!firstPacket) {
            firstPacket = true;
            std::fprintf(stderr, "First video packet request=%d elapsed_ms=%lld\n", request,
                         (long long)((arrived - started) / 1000));
        }
        const bool early = !publishAfter || arrived < publishAfter;
        if (!early && missingTimestamp) {
            // Reset outside the frame callback. Only packets received after
            // the guard can enter the new decoder.
            std::fprintf(stderr, "Waiting for fresh sequence request=%d (no frame timestamp)\n", request);
            if (!stream.select(request, &error)) return;
            earlySequence = missingTimestamp = false;
            outputsAfterGuard = 0;
        }
        if (!stream.push(packet, &error)) return;
        if (early) earlySequence = stream.hasSequenceHeader();
    }
}
