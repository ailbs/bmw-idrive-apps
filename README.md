# Turn View Assist

**English** · [简体中文](README.zh-CN.md)

Turn View Assist brings the side cameras on a BMW with iDrive 7 to the instrument cluster or centre screen. Signal left to see the left side of the car. Signal right to see the right side.

![Overview with the instrument cluster selected](docs/images/overview-en.png)

> **Experimental** · This build has not been tested in a vehicle. Use it only on a test bench or while parked. The images here are software previews.

## Set up your view

In **Overview**, select **Camera display** to open the dropdown. Choose a display to save it, or tap outside the list to cancel. The picture fills the central map area without stretching. On a 1088 × 480 display area, this crops about 7.5% from each side. On the centre screen, choose **Settings → Window position**. The window stays in the same corner for both turn directions. Only the camera view changes. Choose one display at a time.

Side cameras start off. While parked, switch on **Show side camera** and check each side against a visible landmark. If the image freezes, shows the wrong side or covers a vehicle alert, switch the feature off.

| Setting | Options | Default |
| --- | --- | --- |
| Camera display | Instrument cluster or centre screen | Instrument cluster |
| Window position (centre screen only) | Top left or top right | Top left |
| Trigger direction | Both sides, left only or right only | Both sides |
| Delay after signal ends | Immediately or after 1, 2 or 3 seconds | Immediately |
| Blind spot warning | On or off | Off |

On vehicles with lane change warning and a compatible diagnostic interface, an amber edge light follows the mirror warning on the camera side. It can stay lit or flash. A missing light can also mean the signal is unavailable. Always check your mirrors.

Tap anywhere on **Show side camera** to toggle the checkbox. Display, direction and delay choices open in place. The red highlight follows the iDrive controller. The filled circle marks the saved value. Press to confirm, or tilt left or tap outside to cancel.

Full-screen Settings lists options on the left and explains the highlighted setting on the right. Tap Overview or About to switch tabs. Settings history and QR log retain a Back button.

From the first row, tilt up to reach the tabs. Turn to select Overview, Settings or About and press to open it.

The interface follows the head unit language. It displays Simplified Chinese on a Simplified Chinese system and English for all other languages.

The delay keeps an existing live view open. Changing direction, turning on the hazard lights or selecting reverse cancels the delay. The app does not record video.

<details>
<summary>Preview Settings and About</summary>

![Settings](docs/images/settings-en.png)
![About](docs/images/about-en.png)

</details>

## Compatibility and installation

You need a BMW iDrive 7 MGU with factory Surround View and access to both individual side cameras. Front and rear cameras alone are insufficient.

For the instrument cluster, set **Instrument cluster → Central display area → Map view**. Check both edges of the picture while parked. Gauges can cover additional details.

If no picture appears within three seconds of camera confirmation, or a picture disappears for three seconds, the app releases the camera. Reconnecting the video service does not restart the timer. Cancel the turn signal and activate it again to retry.

If Overview shows **Cluster video busy**, another app may be using the available video channels. If Waze on cluster is showing a map on both the cluster and the head-up display, try HUD only. Turn View Assist retries every five seconds while the turn signal and video feed remain active. You can also select the centre screen.

Installation uses [MGU Store](https://github.com/robertnisipeanu/mgu-store). Once a release is available from a configured source, select **Turn View Assist** and review the dependencies before installing. The video service includes the decoder. Both display services are required, even when you use just one screen. See the [dependency list and build instructions](docs/development.md).

## Try it locally

Run `npm run simulator` from the project root and open the [local preview](http://127.0.0.1:8078). Try turn signals, window placement and delayed hiding with test patterns or local clips. See the [simulator guide](docs/development.md#interactive-simulator) for the English app and setup instructions.

## Acknowledgements

Thanks to [mlurker HUD Signals](https://github.com/mlurker/bmw-idrive7-apps/tree/main/tools/mlurker-hud-signals) for documenting the mirror warning lamp signals and polling interval.

Thanks to [idrive7-apps](https://github.com/cauliflowermossgrape/idrive7-apps/tree/410cd78f720b46b60399f57e25d50f0588dc4cda/kit/emu) for the head-unit emulator and browser renderer. Our development simulator extends them with turn and gear signals, camera responses and local video preview.

Thanks to [idrive7-apps](https://github.com/cauliflowermossgrape/idrive7-apps) for the UI toolkit, [idrive-apps](https://github.com/robertnisipeanu/idrive-apps) for the video and cluster components, and [MGU Store](https://github.com/robertnisipeanu/mgu-store) for distribution. The camera integration draws on [Drive Recorder in car-apps](https://github.com/IterioDev/car-apps) and [amn-sideview-cam](https://github.com/tiraUnderCode23/AQ_MGU/tree/main/apps/_sources/m850i-amn-idrive7-apps/native/amn-sideview-cam).

Special thanks to IterioDev for [Turn View](https://github.com/IterioDev/car-apps/tree/main/apps/iteriodev_turnview). Its handling of camera state, map dimensions and busy video channels informed the instrument cluster integration.

## License

The app is available under the [MIT License](LICENSE). The standalone decoder is licensed under [GPL-3.0-or-later](native/LICENSE). See [third-party notices](THIRD_PARTY_NOTICES.md) for the other components and fonts.

[Architecture](docs/architecture.md) · [Development](docs/development.md)
