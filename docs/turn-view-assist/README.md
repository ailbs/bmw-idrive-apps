# Turn View Assist

**English** · [简体中文](README.zh-CN.md) · [BMW iDrive Apps](../../README.md)

Turn on **Settings → Turn signal camera**. Signal left to see along the left side of your car and behind it in one live view. Signal right and the view switches sides. By default, the picture stays on for two seconds after the signal stops. The app does not record video.

> **This version has not been tested in a car. Use it only while parked or on a test bench.** Objects may look distorted, appear twice or disappear where the two views meet. Check your mirrors. Never rely on this image to decide whether to change lanes.

![Turn View Assist overview (software preview)](../images/overview-en.png)

## Check both views while parked

You need BMW iDrive 7 (MGU) and a compatible factory Surround View system. Stop the car, select Park, apply the parking brake and close the factory parking view.

Pick a landmark on each side of the car and another behind it. A post, cone or painted line works well. Turn on **Turn signal camera** and set **Turn signals** to **Both sides**. Signal left, cancel, then signal right. Check where each landmark appears.

| Turn signal | On the left of the picture | On the right of the picture |
| --- | --- | --- |
| Left | Left side of the car | Behind the car |
| Right | Behind the car | Right side of the car |

Look for missing, duplicated or misaligned objects where the views meet. If you use the instrument cluster, check that the gauges leave the edges of the picture visible.

If the image freezes, shows the wrong side or covers a vehicle alert, switch off **Turn signal camera** immediately.

To report a problem, cancel the signal and wait for the view to close. Then open **Settings → QR log** and photograph every page. Cancel the signal first even if no picture appeared.

## Settings

**Overview** shows the current status, which screen you chose and whether blind spot warnings are on. In **Settings**, tap a row to flip a switch or open a list. With the iDrive controller, press to confirm or tilt left to cancel. The app follows the car’s language setting and supports English and Simplified Chinese.

| Setting | Options | Default |
| --- | --- | --- |
| Turn signal camera | On or off | Off |
| Display | Instrument cluster or centre screen | Centre screen |
| Window position | Top left or top right | Top left |
| Window size | Large, medium or small | Large |
| Turn signals | Both sides, left only or right only | Both sides |
| Close after signal ends | Immediately or after 1, 2 or 3 seconds | 2 seconds |
| Blind spot warning | On or off | Off |

**Which screen can I use?** Choose one screen at a time. On the **Centre screen**, you can set the window position and size. The window stays in the same corner whichever way you signal. All three sizes keep the 8:3 aspect ratio. The next time you signal, the window uses the new size.

For the **Instrument cluster**, select **Instrument cluster → Central display area → Map view** in the car. The picture fills the map area without stretching. In a 1088 × 480 map area, that crops about 7.5% from each side.

**Why is the picture still moving after I cancel the signal?** The delay starts when the signal stops. The picture stays live until the window closes. Signalling the other way cancels the delay. Selecting reverse or switching on the hazard lights closes the view immediately.

**What does the amber strip mean?** When you’re looking to the left, the strip on the left edge lights up or flashes with the warning light in the left mirror. The same applies on the right. This requires factory lane change warning and a compatible diagnostic interface. The strip also stays dark if the signal is unavailable, so a dark strip does not mean the lane is clear.

<details>
<summary>Preview the Settings and About screens</summary>

![Settings](../images/settings-en.png)
![About](../images/about-en.png)

</details>

## If no picture appears

Check that **Turn signal camera** is on and **Turn signals** includes the side you tried. Then check the message on **Overview**.

| Message | What to try |
| --- | --- |
| Camera in use | Factory reversing and surround views take priority. Close the parking view, cancel the signal and signal again. The app also skips a turn if it cannot confirm that the camera is free. |
| Camera unavailable | Cancel the signal and try again. If the picture still does not appear, check the log below. |
| Cluster video busy | Close other apps showing video in the cluster or switch to the centre screen. The app retries every five seconds while the signal and video feed remain active. |
| Cluster display unavailable | Select **Map view** in the cluster or choose **Centre screen** under **Display**. |

<details>
<summary>What does the QR log tell me?</summary>

For both directions, the app requests **perspective 7**. We still need to check whether the car supplies the expected four camera views. No picture appears if the head unit does not confirm access, the video lacks camera labels or the side and rear images cannot be paired. The app will not show the side camera alone.

| QR log entry | Meaning |
| --- | --- |
| `Video preparation started` | The app has started preparing to receive video. |
| `changeState returned, attempt=1 perspective=7` | The first request for perspective 7 returned. Camera access is still unconfirmed. |
| `Video display authorized` | The app has confirmed that the head unit allows it to show video. |
| `Live video` | The app received a display confirmation. Check the direction and coverage against the landmarks. |
| `Fusion request` | The decoder sends this summary when a video request ends. Look for `side=L` for the left rear view or `side=R` for the right. `pairs` counts the combined pictures it produced. |

The app checks the camera as soon as you signal and waits up to three seconds for a reply. If the camera responds but the video service is still starting or the previous turn is still releasing the camera, the app allows time for a retry. In that case the initial check can take up to six seconds. It continues as soon as everything is ready.

The app then allows up to three seconds each to prepare the video, confirm camera access and show the first picture. If a step times out or the video cuts out for three seconds, it releases the camera.

If only the secondary camera status is late, the picture disappears. While the indicator is still on and the primary camera grant is valid, the app allows one second for the status and video receiver to recover. Factory parking views always take priority.

If the summary shows `pairs=0`, the decoder produced no combined pictures. Without a summary, the QR log alone cannot tell you whether pairing succeeded. An older video service or a lost log connection can leave the summary out. See the [troubleshooting guide](../development.md#on-a-bench-or-with-the-vehicle-in-park).

</details>

<details>
<summary>Does the camera stay on after the view closes?</summary>

When the view closes, the app releases the camera, stops decoding video and stops checking the mirror warning lights. With **Turn signal camera** on, it continues to monitor vehicle signals and stays connected to the video service. It requests the camera and starts decoding only when you signal on a selected side. Switching off **Turn signal camera** stops monitoring and closes the control connection. The log connection may stay open briefly for the last summary.

</details>

## Installation and local preview

In [MGU Store](https://github.com/robertnisipeanu/mgu-store), add `ailbs/bmw-idrive-apps` as a source and select **Branch → main**. Find **Turn View Assist** and review the [dependencies](../development.md#mgu-store) before installing. The video service includes the decoder. Install both display services even if you only plan to use one screen.

To try the controls on your computer, run `npm run simulator` from the project root and open the [local preview](http://127.0.0.1:8078). Use a test pattern or local clip to try both signals, resize the window and adjust the delay. The simulator mimics camera access. It cannot verify live capture, frame pairing or how the images line up in your car. See the [simulator guide](../development.md#interactive-simulator).
