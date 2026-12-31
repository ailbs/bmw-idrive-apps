# BMW iDrive Apps

**English** · [简体中文](README.zh-CN.md)

Apps and companion tools for BMW iDrive 7 (MGU), available through [MGU Store](https://github.com/robertnisipeanu/mgu-store).

## Apps

### [Turn View Assist](docs/turn-view-assist/README.md)

When you signal left, a live view shows the area along the left side of your car and behind it. Signal right and the view switches sides. Choose either the instrument cluster or the centre screen. The view stays on for two seconds after the signal stops unless you change the delay.

Requires a compatible BMW Surround View system. **This version has not been tested in a car. Use it only while parked or on a test bench.** [Check both views while parked](docs/turn-view-assist/README.md#check-both-views-while-parked).

![Turn View Assist overview (software preview)](docs/images/overview-en.png)

## Installation

1. For private repositories, first [grant read access](https://github.com/robertnisipeanu/mgu-store#private-repositories) in **Settings → Accounts**.
2. In MGU Store, open **Sources → Add source** and enter `ailbs/bmw-idrive-apps`. Select **Branch → main**.
3. Choose an app in the store and review its [dependencies](docs/development.md#mgu-store) before installing.

## Acknowledgements

- [mlurker HUD Signals](https://github.com/mlurker/bmw-idrive7-apps/tree/main/tools/mlurker-hud-signals) documents the mirror warning lamp signals and polling interval.
- [idrive7-apps](https://github.com/cauliflowermossgrape/idrive7-apps/tree/410cd78f720b46b60399f57e25d50f0588dc4cda/kit/emu) provides the head-unit emulator and browser renderer. Our development simulator extends them with turn and gear signals, camera responses and local video preview.
- [idrive7-apps](https://github.com/cauliflowermossgrape/idrive7-apps) provides the UI toolkit, [idrive-apps](https://github.com/robertnisipeanu/idrive-apps) supplies the video and cluster components, and [MGU Store](https://github.com/robertnisipeanu/mgu-store) distributes the app.
- The camera integration draws on [Drive Recorder in car-apps](https://github.com/IterioDev/car-apps) and [amn-sideview-cam](https://github.com/tiraUnderCode23/AQ_MGU/tree/main/apps/_sources/m850i-amn-idrive7-apps/native/amn-sideview-cam).
- Special thanks to IterioDev for [Turn View](https://github.com/IterioDev/car-apps/tree/main/apps/iteriodev_turnview). Its handling of camera state, map dimensions and busy video channels informed the instrument cluster integration.

## License

The app is available under the [MIT License](LICENSE). The standalone decoder is licensed under [GPL-3.0-or-later](native/LICENSE). See [third-party notices](THIRD_PARTY_NOTICES.md) for the other components and fonts.

[Architecture](docs/architecture.md) · [Development](docs/development.md)
