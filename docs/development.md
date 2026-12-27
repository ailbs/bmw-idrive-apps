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

The local regression measures these transitions and confirms that enabled idle has no `clientAttach`, while the first turn has exactly one attach and the end of the turn has one detach. Run `npm run bench:lifecycle` for a host-only control-link comparison. It reports median and p95 for creating and closing a link on every iteration versus reusing one link, plus socket counts. It excludes BMW SOME/IP, AVB, MSDK decode and renderer work, so it demonstrates avoided lifecycle work rather than vehicle latency. On the head unit, compare the QR log with the two service journals to measure the real stages.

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
| turn-view-assist-service | 0.2.6 | [This repository](../tools/turn-view-assist-service/component.json) |
| idrive7-renderd | 2.1.19 | [idrive7-apps](https://github.com/cauliflowermossgrape/idrive7-apps) |
| mgu-inputgate | 1.1.0 | [idrive7-apps](https://github.com/cauliflowermossgrape/idrive7-apps) |
| cluster-render | 0.9.2 | [idrive-apps releases](https://github.com/robertnisipeanu/idrive-apps/releases) |

The Store needs sources that provide the declared versions. The service bundles its decoder and requires both renderers. Rebuild it with `make -C native package` after native changes or updates to either warning profile or pulse timing. Deploy the whole tool, including the service unit, JS bridge and SC04 executable. Publish the matching decoder source and build instructions with a binary release.

## Video service logs

Check **Settings → QR log** for the first light notification and changes in direction. For example, `Indicators active=- control=1 side=left` means the control field supplied the left turn. A dash marks an absent field or no selected direction. The direction records the light signal before gear, parking and display checks.

Both video services send standard output and errors to the system journal. After a parked test, read recent entries on the head unit while they are still available.

```sh
journalctl -u turn-view-assist.service -u turn-view-assist-decoder.service -n 100 --no-pager
```

Look for the decoder connection, AVB receiver registration and the first decoded frame for the requested display. Compare their timestamps with the app's **Settings → QR log**. The QR log covers the app only. The app records Video preparation started, Video receiver ready and Video display authorized. Its elapsed_ms values start at preparation. The decoder logs First video packet and First decoded frame once per local request, timed from decoder initialization start. The enabled-session lease is expected to be ready before a new turn. Compare that stage separately from camera attach, native stream initialization, first packet, first decoded frame and visible video. These local clocks have different starting points. A packet without a decoded frame points to the input format, parameter sets or decoder. A decoded frame can precede camera authorization. Waiting for fresh sequence means the decoder discarded buffered input because frame timestamps were missing. Check for a new sequence within the three-second display window. Look for Decoded frame received, opening display in the bridge journal to confirm delivery. For a missing centre view, check for **Centre video setup**, **Centre video open** or **Centre video write**. A **mgu-render error** can indicate that the renderer rejected the video file after a successful write. Verify the shared file owner, group, permissions and removal after withdrawal. Check for **Live video** in the app and verify the actual screen separately.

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
