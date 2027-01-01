# Development

[Architecture](architecture.md) · [Decoder build and protocol](../native/README.md) · [Third-party notices](../THIRD_PARTY_NOTICES.md)

## Local preview

Run these commands from the repository root with Python 3, Node.js and npm. No other repository or BMW SDK is required for the preview.

```sh
npm test
npm run test:native
```

The first command builds an offline preview, checks the camera session, video routing, language switching, native menu resources and Store metadata, and writes 1600 × 520 PNGs to `dist/`. The second requires Make, a C++14 compiler and local Unix sockets. It runs the decoder and bridge with simulated input. Neither test verifies actual camera images or firmware compatibility.

For documentation updates, copy the overview, settings and about previews for each language from `dist/preview-<language>[-<page>].png` to `docs/images/<page>-<language>.png`. Keep both READMEs in sync.

## Checking the combined side and rear view

### Local tests and replay

Run `npm run test:native` to test both directions on both displays with a simulated AVB stream. The tests check SEI parsing, RTP loss and immediate duplicates, and whether each decoded frame matches its input. They also check that timestamps advance within each pair and from one pair to the next.

The alignment tests project known offsets through both lens maps. Flat images, repeating stripes and a large shift supported only by the upper half should leave the maps unchanged. A large shift supported across the view should taper towards the bottom. Unevenly spaced bands test vertical correction in both directions and check that matching bands stay aligned. A blank opening pair must still render. Subsequent matching pairs must converge to the same view as a clear start. The tests also check that votes do not carry across a gap and that the search stops after the initial window.

The seam tests move a bright target and a dark target in opposite directions. With a 40-pixel offset either way and both targets fully in view, each test expects one continuous silhouette. They also check that a stationary target visible only to the side camera stays visible, whether it starts in the frame or enters later. A departing target should leave no silhouette, a passing shadow should leave the stripe above it in place, and closing the view should reset the seam.

The browser simulator grants perspective 7 and picks a local preview based on the turn signal. Use it to check routing and layout only.

For offline replay, pipe pairs of 1088 × 408 frames into `dist/native/fusion_test L` or `dist/native/fusion_test R`. Send the front and rear views side by side in the first frame, then the left and right views in the second. Each pair produces one combined frame. Replay skips the source and timing checks that the decoder runs on live video. Start a fresh process for each clip and direction. Compare identical frame pairs from the same starting point, then vary the start to check how the initial alignment responds. Compare the opening pair, then the 8th, 16th and 28th pictures against the same timestamps from a full replay. Keep the input timestamps and orientation identical. A start with little detail can use all 12 measurements before a 16-frame transition. Watch the roofline and kerb for steps and watch posts for a sudden change of angle. Review vehicles crossing the seam frame by frame. A steadier seam alone cannot rule out a missing or duplicated object.

Run `make -C native fusion-bench` to time each direction with moving synthetic targets. It measures projection setup and the first call to `render` separately. That call includes the first alignment check. After 20 warm-up frames the benchmark reports the median and p95 of 400 more calls, including seam selection and projection of all three colour planes. For the full alignment period, time the first 28 pictures of a fresh replay separately. These timings exclude camera startup, frame acquisition, decoding, pairing, log delivery and screen output.

For background, see [video stitching with motion-aware seams](https://openaccess.thecvf.com/content_cvpr_workshops_2015/W10/papers/Jiang_Video_Stitching_With_2015_CVPR_paper.pdf) and the [Ultra Video Group live stitcher](https://github.com/ultravideo/video-stitcher). This decoder uses a coarse alignment and a continuous path through the current overlap. It does not buffer future frames or require OpenCV.

### On a bench or with the vehicle in Park

1. Test one direction at a time. Cancel the signal even if the view never appeared. Wait for any closing delay to finish, then open **Settings → QR log** and photograph every page.
2. Look for `changeState returned, attempt=1 perspective=7` and any retry (`attempt=2`). Check for `Video display authorized` and `icam=DR_ACTIVE/7/MODE_MOSAIK`. The camera may also report perspective 9 or 10. The display command carries `FL` for left or `FR` for right.
3. Find `Fusion request` for the turn you tested. Match lines by request number and side (`L` or `R`) within the same session. A long summary can span several lines. The decoder writes it when capture ends, even if it produced no combined image.

If the summary is missing, pairing is unknown. Check the [service journals](#video-service-logs) for that request. An older component, a lost log connection or a request that never reached the decoder can all leave the QR log without a summary.

| What to check | How to read it |
| --- | --- |
| `auth`, `guard` | `auth=1` means the decoder received permission to publish. `guard` counts frames rejected because they arrived before the 120 ms transition ended. |
| `packetMs`, `sps`, `decodedMs`, `decoded` | Check for the first packet, a sequence parameter set (`sps=1`) and usable decoded pictures. A time of `-1` means the event never occurred. |
| `rear`, `sides`, `unknown` | Inputs submitted with tag 9 (front and rear), tag 10 (left and right) or an unrecognised or missing tag. Both known tags are needed. |
| `layout`, `unmatched`, `tag` | Check the input aspect ratio, whether decoder and scaler timestamps trace to the same input, and whether its tag is usable. |
| `stale`, `expired`, `maxAgeUs`, `maxHeld` | `stale` counts newly decoded frames over 120 ms old. `expired` counts waiting frames over that limit. `maxAgeUs` measures the longest time from the first packet of a frame to its age check after the guard, in microseconds. `maxHeld` measures the largest decoder lag in input frames, with `-1` for unknown. |
| `source`, `replay`, `same`, `seq`, `rtp`, `gap` | Check for exhausted source slots, repeated or older timestamps, identical tags, nonconsecutive inputs or invalid timing. Both the RTP and reception intervals must be within 60 ms. |
| `queueLate`, `overflow`, `loss`, `damaged`, `corrupt`, `decoderError` | Check for packets queued over 120 ms, queue drops, RTP sequence gaps, damaged input, invalid decoder output or a decoder failure. |
| `pairs`, `firstMs`, `gapUs`, `postedMs` | `pairs=0` means no pair was combined. For the first match, `firstMs` marks the pairing check and `gapUs` measures the reception interval in microseconds. `postedMs` marks the first combined picture passed to the display loop. Check `Live video` separately. |

The app measures `elapsed_ms` from `Video preparation started`. The decoder measures the `Ms` fields from the start of its own capture request, including preparation before display authorization. Neither clock starts at the indicator signal. A long wait for authorization alone cannot explain a frame rejected at pairing. A request may have both rejected frames and successful pairs. Some counters only appear when nonzero.

Even when `pairs` increases, check the screen itself. Place fixed targets on both sides of the seam, then move a target across it under controlled conditions. Stop if you see the wrong side, lose coverage or find that the factory parking camera fails to take priority.

## Video benchmarks

Run `make -C native bench` for centre I420 publication and `make -C native cluster-bench` for the two transport modes in `cr::Client`. Each scenario runs three times with 90 synthetic frames per run at a target of 30 FPS. Measurements cover the sender and Node notification handling. They exclude hardware decoding, initial negotiation and the renderer. The cluster test checks all bytes of every received image. The centre test checks the final three slots. [Pixel checks](../native/test/pixels.json) store SHA-256 digests of the approved test images. They cover both directions, cropping, glow and flash phases.

The migration comparison below used the same input and receiver across all three paths on an Apple silicon Mac. Times are median CPU microseconds per frame. Socket counts include the four-byte bridge notice and omit setup messages and asynchronous visibility changes. Each shared frame still requires writing 665,856 bytes to a slot. Results measure the host test and do not predict vehicle CPU load or first-frame latency.

| Instrument cluster transport | No warning | Steady warning | Socket bytes per frame |
| --- | ---: | ---: | ---: |
| Before migration | 2,621.9 | 4,193.9 | 1,331,735 |
| Native full frame | 713.2 | 948.3 | 665,879 |
| Native shared slot with binary notice | 444.4 | 674.0 | 17 |

The [withdrawal tests](../native/test/withdraw.js) hold an in-flight frame using a test-only socket on descriptor 3. They check cancellation, bridge disconnect, stall expiry, side changes and warning updates while the worker is blocked. A stalled renderer also resumes reading halfway through a stop command. The test checks that a distinct queued frame stays unsent and the layer expires. The [centre tests](../test/centre.js) simulate failed video registration followed by a visible empty layer and reconnection.

The [cluster tests](../native/test/cluster_output.cpp) use a local renderer to exercise layer visibility, reconnects, map contention, withdrawal and stalled readers with both whole frames and shared slots. The [shared-slot test](../native/test/cluster_shm.cpp) exercises descriptor transfer, mapped pixels, slot reuse and fallback. On macOS it substitutes an unlinked temporary file for Linux's sealed memfd. Run on Linux to validate the actual allocator and seals. Verify socket permissions, map restoration, BC changes and original camera priority separately while parked.

## Lifecycle comparison

The IterioDev pattern keeps the video process alive and turns the picture on and off. This project keeps the existing socket activation boundary but retains the app's control socket while the feature is enabled. The camera remains on demand.

| Path | Bridge and decoder | Camera client | Expected cold-start work |
| --- | --- | --- | --- |
| Feature disabled | stopped after the normal service shutdown grace period | detached | none |
| Enabled idle | control link and decoder remain connected, command `0` | detached | none before a turn |
| First turn after enable | already connected | attach and request perspective | camera call plus native stream initialization |
| Next turn while enabled | already connected | detach then attach again | camera call plus native stream initialization |

The lifecycle tests check that the app stays detached while idle, attaches once on the first turn and detaches when it ends. Run `npm run bench:lifecycle` to compare the median and p95 time for two paths with mock sockets. The cold loop opens and closes two sockets per iteration, one for control and one for summaries. The warm loop opens both once and times only the heartbeats. This measures local JavaScript work. It excludes socket I/O, BMW SOME/IP, AVB, hardware decoding and display latency.

## Driving scenarios

Run `npm test` against the staged application. These tests simulate vehicle events and display acknowledgements. They do not replace the parked checks below.

| Scenarios | Regression coverage |
| --- | --- |
| Cold video connection, early and late warm-up failures, failed registration followed by a new turn, missing parking exit, cancellation, parking and live read errors | [Driving](../test/driving.js) |
| Disabled boot, rapid enable cycles, warm bridge/decoder lease, no idle camera attach, release retry and shutdown, delayed hide, reverse and parking check deadlines | [Enable cycles](../test/enable-cycle.js) |
| Real Kit queue, cancellation at dispatch, late replies, client release, sleep and shutdown | [Lifecycle](../test/lifecycle.js) |
| Both displays, same-side indicator updates, hazard cancellation, cold decoder preparation, view conflicts, interrupted streams, side switches, deadlines and retries | [Video sessions](../test/video-session.js) |
| Indicator field precedence, delayed hide, menu controls, display placement, session routing, languages and packaging | [Application](../test/run.js) and [screens](../test/screens.js) |

## Localisation

Use English display strings in the app. Edit [zh-CN.tsv](../kit/runtime/locales/zh-CN.tsv), run `python3 kit/tools/sync_locales.py` and commit the generated JSON together with its TSV. Run `npm test` to check glyph coverage and switching. Keep protocol identifiers and stored values unchanged.

The default build includes both languages. Additional catalogs need a matching descriptor in `kit/localization/hmi-locales/`, font coverage and tests for live language changes. Store copy is separate. Update [app.json](../apps/turn_view_assist/app.json) and [mgu-repo.json](../mgu-repo.json) together. Top-level copy is English.

## MGU Store

The repository exposes one ID7 app and a companion tool. The Store builds the app with the head unit’s local BMW SDK. Never publish the SDK or the offline preview as an installation package.

| Component | Minimum version | Source |
| --- | --- | --- |
| turn-view-assist-service | 0.2.7 | [This repository](../tools/turn-view-assist-service/component.json) |
| idrive7-renderd | 2.1.19 | [idrive7-apps](https://github.com/cauliflowermossgrape/idrive7-apps) |
| mgu-inputgate | 1.1.0 | [idrive7-apps](https://github.com/cauliflowermossgrape/idrive7-apps) |
| cluster-render | 0.9.2 | [idrive-apps releases](https://github.com/robertnisipeanu/idrive-apps/releases) |

The Store needs sources that provide the declared versions. The service bundles its decoder and requires both renderers. Rebuild it with `make -C native package` after native changes or updates to either warning profile or pulse timing. Deploy the whole tool, including the service unit, JS bridge and SC05 executable. Publish the matching decoder source and build instructions with a binary release.

## Video service logs

Check **Settings → QR log** for the first light notification and changes in direction. For example, `Indicators active=- control=1 side=left` means the control field supplied the left turn. A dash marks an absent field or no selected direction. The direction records the light signal before gear, parking and display checks.

Both video services send standard output and errors to the system journal. After a parked test, read recent entries on the head unit while they are still available.

```sh
journalctl -u turn-view-assist.service -u turn-view-assist-decoder.service -n 100 --no-pager
```

Match `Fusion request` in the decoder journal to the [QR summary](#on-a-bench-or-with-the-vehicle-in-park). Check `First video packet`, `First decoded frame` and `First fusion` for the same request. Decoding may start before camera authorization. The bridge logs `Decoded frame received, opening display` when it opens a screen. If a picture reached the display loop but never appeared, check the three-second visibility deadline, renderer errors and, for the centre screen, shared file ownership and permissions. Look for `Centre video setup`, `Centre video open` or `Centre video write` failures.

For a legacy side-only request, `Waiting for fresh sequence` means the decoder discarded buffered input because a frame timestamp was missing. Check whether a new sequence arrived before the display deadline.

## Before a release

- Check the Store catalog, app and tool names, dependencies and packaged licenses. Confirm both native menus and the full-screen UI follow the host language.
- On a bench and then while parked, verify camera direction, mirroring, first-frame latency and rapid side changes against distinct left and right targets. Check both directions when OFF arrives before clientDetach completes. Check all three centre window sizes and both corners with left and right signals. Confirm the chosen size and corner persist when switching displays. Switch displays and cancel the turn before the new display shows video. Check for stale images and unintended closing delays.
- Test cancellation, the configured delay, hazards, reverse, invalid gear data, factory parking priority, shutdown, sleep and wake, and service loss. Verify cleanup if shutdown arrives during a camera call or after a failed release. Confirm the cluster map returns and no overlay hides a warning.
- Test with and without XView3D. Check that there are no XView3D polls while disabled or idle and no leftover reader after cancelling during setup. Delay XView3D availability and its first sample separately. Verify that no changeState request precedes that sample or interrupts an occupied parking view, even when an older idle reply arrives late. Verify that a conflicting camera state closes the picture. Compare the edges against marked targets on both sides with the original camera image and after cycling through BC pages.
- With both video channels occupied, check the busy message in Overview. Release one channel during a continuous signal and verify recovery. Cancel the signal before a retry and confirm that the view stays closed. For a missing map or a layer error during playback, interrupt the video stream before the next control heartbeat and verify camera release and no new request until the signal changes or the centre screen is selected.
- Record the hardware and firmware used. The current build has no vehicle validation.

## Interactive simulator

Run `npm run simulator` from the project root with Node.js 22.4+, npm and Python 3. Open [the browser preview](http://127.0.0.1:8078) in a WebGL 2 browser. For the English app use `npm run simulator -- --lang en`. To change the port add `--port 8090` after the npm separator. Stop with Ctrl+C.

The first run enables both sides on the centre screen with a two-second delay. Use the signal buttons to change sides, cancel, activate hazards or select reverse. The instrument preview appears in the side panel. Optional videos play locally and are cropped to fill the frame. Real camera access, hardware decoding, latency, cluster feathering and BC transitions require separate verification.

The [simulator](../simulator/) stages the existing app under `simulator/.local/dist/` and keeps settings in `simulator/.local/settings/`. It imports the service's routing and layout code. The simulated decoder calculates brightness from the warning level and phase that the bridge sends to the native decoder. The app and service do not depend on the simulator. Run `npm run test:simulator` for an isolated local HTTP, WebSocket and display routing test. No SDK or external repository is needed.

### Blind spot verification

Run `npm test` for diagnostic transport, decoded states, stale sessions, video controls and atlas checks. Run `npm run test:simulator` for both displays and closing delay. On a compatible test bench, compare both lamp bytes with the mirror indications, check that no reads occur while hidden, and measure latency, camera responsiveness and cluster mask clearance. Repeat with diagnostics unavailable. Browser simulation cannot validate firmware, physical lamp timing or OEM masks.
