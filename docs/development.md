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

## Localisation

Use English display strings in the app. Edit [zh-CN.tsv](../kit/runtime/locales/zh-CN.tsv), run `python3 kit/tools/sync_locales.py` and commit the generated JSON together with its TSV. Run `npm test` to check glyph coverage and switching. Keep protocol identifiers and stored values unchanged.

The default build includes both languages. Additional catalogs need a matching descriptor in `kit/localization/hmi-locales/`, font coverage and tests for live language changes. Store copy is separate. Update [app.json](../apps/turn_view_assist/app.json) and [mgu-repo.json](../mgu-repo.json) together. Top-level copy is English.

## MGU Store

The repository exposes one ID7 app and a companion tool. The Store builds the app with the head unit’s local BMW SDK. Never publish the SDK or the offline preview as an installation package.

| Component | Minimum version | Source |
| --- | --- | --- |
| turn-view-assist-service | 0.1.0 | [This repository](../tools/turn-view-assist-service/component.json) |
| idrive7-renderd | 2.1.19 | [idrive7-apps](https://github.com/cauliflowermossgrape/idrive7-apps) |
| mgu-inputgate | 1.1.0 | [idrive7-apps](https://github.com/cauliflowermossgrape/idrive7-apps) |
| cluster-render | 0.9.2 | [idrive-apps releases](https://github.com/robertnisipeanu/idrive-apps/releases) |

The Store needs sources that provide the declared versions. The service bundles its decoder and requires both renderers. Rebuild it with `make -C native package` after native changes. Publish the matching decoder source and build instructions with a binary release.

## Before a release

- Check the Store catalog, app and tool names, dependencies and packaged licenses. Confirm both native menus and the full-screen UI follow the host language.
- On a bench and then while parked, verify camera direction, mirroring, first-frame latency and rapid side changes against distinct left and right targets. Check both directions when OFF arrives before clientDetach completes. Check both centre screen corners with left and right signals. Confirm the chosen corner persists when switching displays. Switch displays and cancel the turn before the new display shows video. Check for stale images and unintended closing delays.
- Test cancellation, the configured delay, hazards, reverse, invalid gear data, factory parking priority, shutdown, sleep and wake, and service loss. Verify cleanup if shutdown arrives during a camera call or after a failed release. Confirm the cluster map returns and no overlay hides a warning.
- Test with and without XView3D. Check that there are no XView3D polls while disabled or idle and no leftover reader after cancelling during setup. Delay XView3D availability and its first sample separately. Verify that no changeState request precedes that sample or interrupts an occupied parking view, even when an older idle reply arrives late. Verify that a conflicting camera state closes the picture. Compare the edges against marked targets on both sides with the original camera image and after cycling through BC pages.
- With both video channels occupied, check the busy message in Overview. Release one channel during a continuous signal and verify recovery. Cancel the signal before a retry and confirm that the view stays closed. For a missing map or a layer error during playback, interrupt the video stream before the next control heartbeat and verify camera release and no new request until the signal changes or the centre screen is selected.
- Record the hardware and firmware used. The current build has no vehicle validation.
