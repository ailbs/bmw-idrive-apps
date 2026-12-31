# Third-party notices

Turn View Assist is developed by [ailbs](https://github.com/ailbs). The [MIT license](LICENSE) covers the application and original JavaScript service code. The following components retain their own notices and terms.

## Code and translations distributed with the project

| Component | Origin and use | Terms and attribution |
| --- | --- | --- |
| App Kit | [idrive7-apps at 410cd78](https://github.com/cauliflowermossgrape/idrive7-apps/tree/410cd78f720b46b60399f57e25d50f0588dc4cda/kit) provided the UI, build and runtime code. Adapted for this app, Node 8 and a bilingual package. | [MIT](apps/turn_view_assist/LICENSE), © 2026 cauliflowermossgrape. The Chinese catalog retains shared translations by 小白151 (JackieZ123430). |
| Centre display client | [mgu_render_client.js](tools/turn-view-assist-service/mgu_render_client.js) from the same revision of idrive7-apps, based on IterioDev’s renderer client. | [MIT](tools/turn-view-assist-service/LICENSE), © 2026 cauliflowermossgrape. |
| Instrument cluster client | [C++ client and protocol](native/upstream/cluster-render/) from [cluster-render in waze-on-cluster@0.16.7](https://github.com/robertnisipeanu/idrive-apps/tree/waze-on-cluster%400.16.7/native/cluster-render), adapted for the decoder. Changes are listed in [native/README.md](native/README.md). | [MPL-2.0](native/upstream/MPL-2.0.txt), © 2026 Robert Nisipeanu. |
| Standalone decoder | [idrive-apps, waze-on-cluster@0.16.7](https://github.com/robertnisipeanu/idrive-apps/tree/waze-on-cluster%400.16.7/native) provided the AVB and H.264 code and parts of cluster-render. Turn View Assist adds its own process entry point and frame transport. | [GPL-3.0-or-later](native/LICENSE) for the decoder. Original file notices include Robert Nisipeanu, mlurker@gmail.com and Intel. See [source provenance](native/README.md) and the [packaged license texts](tools/turn-view-assist-service/decoder-licenses.txt) for individual terms, including MPL, Intel, Zig and LLVM. |

The decoder runs as a separate process. Its [corresponding source](native/), [Makefile](native/Makefile) and [build instructions](native/README.md) are in this repository. When publishing binaries, provide access to the matching source revision alongside the download. Retain the [app notice](apps/turn_view_assist/NOTICE) and [service notice](tools/turn-view-assist-service/NOTICE).

## Font resources

The pre-rendered font atlases come from the iDrive 7 App Kit.

- Ubuntu, Canonical Ltd. — [Ubuntu Font Licence 1.0](kit/runtime/fonts/UFL-Ubuntu.txt).
- Noto Sans SC — [SIL Open Font License 1.1](kit/runtime/fonts/OFL-NotoSansSC.txt).
- Barlow SemiBold — [SIL Open Font License 1.1](kit/runtime/fonts/OFL-Barlow.txt). The shared kit contains this atlas. The app build excludes it.

## External services and design references

[MGU Store](https://github.com/robertnisipeanu/mgu-store) supplies the installation and dependency mechanism. The separately installed display and input services are listed in [Development](docs/development.md). The decoder uses upstream source code and does not require the Waze application.

[IterioDev/car-apps](https://github.com/IterioDev/car-apps) (Drive Recorder) and the [amn-sideview-cam notes](https://github.com/tiraUnderCode23/AQ_MGU/tree/main/apps/_sources/m850i-amn-idrive7-apps/native/amn-sideview-cam) informed the camera integration. IterioDev’s [Turn View 1.7.3](https://github.com/IterioDev/car-apps/tree/main/apps/iteriodev_turnview) and [companion tool 0.11.1](https://github.com/IterioDev/car-apps/tree/main/tools/iteriodev-turnview) informed secondary camera state checks, map sizing and video capacity feedback. Turn View Assist does not bundle their code or binaries. Ambient Config in idrive7-apps informed the indicator mapping. These references are acknowledged separately from bundled components.

The [Drive Recorder camera table](https://github.com/IterioDev/car-apps/tree/main/apps/oap-driverecorder-next), [ICAM2 SEI header](https://github.com/usbkrapal/xdrive-offroad-pro/blob/8984e0c10161d3965723a09c0daa42ce56d32dea/native/camrx/src/sei_tag.h) and [view layout](https://github.com/usbkrapal/xdrive-offroad-pro/blob/8984e0c10161d3965723a09c0daa42ce56d32dea/native/camrx/src/views.h) informed side and rear frame capture and identification. This repository implements its own reader and projection. The sample recordings used for offline review are excluded from the application and service.

[mlurker HUD Signals](https://github.com/mlurker/bmw-idrive7-apps/tree/main/tools/mlurker-hud-signals) documents the BDC mirror lamp values and 300 ms polling interval. Turn View Assist implements the reader, monitoring and overlay independently. No mlurker source or binaries are bundled.

## Development-only simulator

The [simulator](simulator/) adapts [idrive7-apps at 410cd78](https://github.com/cauliflowermossgrape/idrive7-apps/tree/410cd78f720b46b60399f57e25d50f0588dc4cda/kit). Its Node host, head-unit stub and browser controls derive from `kit/tools/emu.js`, `kit/tools/hu-stub.js` and `kit/emu/web/` under the [upstream MIT license](simulator/LICENSE). Turn View Assist adds isolated preview builds, vehicle and camera simulation, display routing, test patterns and local clip playback.

The [graphics module](simulator/kit/emu/web/gfx/) including its JavaScript loader and compiled WebAssembly is [GPL-3.0-or-later](simulator/kit/renderd/LICENSE). The original renderer's [MIT notice](simulator/kit/renderd/LICENSE.mgu-renderd) is retained. The [WebAssembly sources and build script](simulator/kit/emu/wasm/) and [renderer sources](simulator/kit/renderd/src/) accompany the module. These development files are excluded from both vehicle packages.
