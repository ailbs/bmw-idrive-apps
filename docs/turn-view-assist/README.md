# Turn View Assist

**English** · [简体中文](README.zh-CN.md) · [BMW iDrive Apps](../../README.md)

Turn View Assist brings the side cameras on a BMW with iDrive 7 to the instrument cluster or centre screen. Signal left to see the left side of the car. Signal right to see the right side.

![Overview with the instrument cluster selected](../images/overview-en.png)

> **Experimental** · This build has not been tested in a vehicle. Use it only on a test bench or while parked. The images here are software previews.

## Set up your view

**Overview** shows the vehicle and current operating status. The three columns show whether Turn View Assist is enabled, the selected display and whether blind spot warnings are enabled. Change these options in **Settings**.

On the instrument cluster, the picture fills the central map area without stretching. On a 1088 × 480 display area, this crops about 7.5% from each side. On the centre screen, choose **Settings → Window position**. The window stays in the same corner for both turn directions. Only the camera view changes. Choose one display at a time.
On the centre screen, **Window size** offers Large, Medium and Small. The aspect ratio stays 8:3 and the chosen size is remembered. A new size takes effect from the next turn signal, so an active window does not jump while driving.

Side cameras start off. Switching the feature off immediately hides the view and stops monitoring vehicle signals. Switching it back on reads the current vehicle state again.

While idle, the enabled app listens for vehicle signals and keeps the camera client ready. A turn signal on an enabled side starts the video connection and periodic camera checks. Both stop when the view closes.

While parked, switch on **Show side camera** and check each side against a visible landmark. If the image freezes, shows the wrong side or covers a vehicle alert, switch the feature off.

| Setting | Options | Default |
| --- | --- | --- |
| Camera display | Instrument cluster or centre screen | Centre screen |
| Window position (centre screen only) | Top left or top right | Top left |
| Window size (centre screen only) | Large, Medium or Small | Large |
| Trigger direction | Both sides, left only or right only | Both sides |
| Delay after signal ends | Immediately or after 1, 2 or 3 seconds | 2 seconds |
| Blind spot warning | On or off | Off |

On vehicles with lane change warning and a compatible diagnostic interface, an amber edge light follows the mirror warning on the camera side. It can stay lit or flash. A missing light can also mean the signal is unavailable. Always check your mirrors.

Tap anywhere on **Show side camera** to toggle the checkbox. Display, direction and delay choices open in place. The red highlight follows the iDrive controller. The filled circle marks the saved value. Press to confirm, or tilt left or tap outside to cancel.

Full-screen Settings lists options on the left and explains the highlighted setting on the right. Tap Overview or About to switch tabs. Settings history and QR log retain a Back button.

From the first row, tilt up to reach the tabs. Turn to select Overview, Settings or About and press to open it.

The interface follows the head unit language. It displays Simplified Chinese on a Simplified Chinese system and English for all other languages.

The delay keeps an existing live view open. Changing direction, turning on the hazard lights or selecting reverse cancels the delay. The app does not record video.

<details>
<summary>Preview Settings and About</summary>

![Settings](../images/settings-en.png)
![About](../images/about-en.png)

</details>

## Compatibility and installation

You need a BMW iDrive 7 MGU with factory Surround View and access to both individual side cameras. Front and rear cameras alone are insufficient.

For the instrument cluster, set **Instrument cluster → Central display area → Map view**. Check both edges of the picture while parked. Gauges can cover additional details.

Factory reversing and surround views take priority. If the last parking report is out of date when you signal, the app checks the camera again. If it is still in use or the check fails, the app skips that turn. Signal again after the parking view closes.

The video receiver has three seconds to get ready before the app requests a camera view. A timeout, service interruption or parking takeover during preparation ends that attempt, even if the service reconnects. If no picture appears within three seconds of camera confirmation, or a picture disappears for three seconds, the app releases the camera. Reconnecting the video service does not restart the timer. Cancel the turn signal and activate it again to retry.

If Overview shows **Cluster video busy**, another app may be using the available video channels. If Waze on cluster is showing a map on both the cluster and the head-up display, try HUD only. Turn View Assist retries every five seconds while the turn signal and video feed remain active. You can also select the centre screen.

In [MGU Store](https://github.com/robertnisipeanu/mgu-store), add `ailbs/bmw-idrive-apps` as a source and select **Branch → main**. Choose **Turn View Assist** and review the dependencies before installing. The video service includes the decoder. Both display services are required, even when you use just one screen. See the [dependency list and build instructions](../development.md).

## Try it locally

Run `npm run simulator` from the project root and open the [local preview](http://127.0.0.1:8078). Try turn signals, window placement and delayed hiding with test patterns or local clips. See the [simulator guide](../development.md#interactive-simulator) for the English app and setup instructions.
