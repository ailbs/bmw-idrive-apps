# Architecture

[English overview](../README.md) · [中文介绍](../README.zh-CN.md) · [Development](development.md)

## From turn signal to screen

The app keeps its settings and shutdown listeners while disabled. Enabling creates one session with fresh indicator, gear, camera and power subscriptions. Disabling withdraws the view immediately, cancels the hide delay, stops the 200 ms check and closes blind spot monitoring and the video link. The camera subscription stays open through any pending client attach and release. A rapid re-enable waits for cleanup before subscribing again.

### Ownership and transitions

[Session](../apps/turn_view_assist/session.js) owns subscriptions and the active [Turn](../apps/turn_view_assist/turn.js). With no turn, the enabled session is idle. A turn represents one continuous signal. Its identity also scopes queued operations and auxiliary samples. Repeated reports of the same direction keep that identity. Changing direction withdraws the old output before preparing the next one. Selecting the same side during a visible closing delay resumes that view.

| Turn phase | Next action |
| --- | --- |
| Verifying | Recheck an old parking report once, before opening video. |
| Checking | Wait for the vehicle, video service and camera client to be ready. |
| Preparing | Arm reception for the requested side. |
| Requesting | Wait for the camera to confirm the perspective. |
| Showing | Send the selected display command. Track actual visibility separately. |
| Holding | Keep an already visible picture until the configured delay ends. |
| Blocked | Stop video and polling for this signal. Only a cluster refusal allows switching to the centre display for the same signal. |

Client release belongs to the camera, so a new turn may start checking while an old client finishes detaching. The new turn cannot use the old grant. Errors stay with the operation that failed. A failed idle registration is not retried periodically. The next eligible turn can register its own client. A failed registration for that turn ends its attempt.

### Modules

1. [Indicators](../apps/turn_view_assist/indicators.js) reads a single `Light.StatusFunctionsIndicators` subscription. [Session](../apps/turn_view_assist/session.js) combines it with the selected sides, power, gear, signal availability and camera state. The app starts with the head unit. Side views default to off. Side requests require a valid gear sample. Reverse, an invalid sample or loss of the gear service cancels the current turn.
2. [Camera](../apps/turn_view_assist/camera.js) attaches an indirect client to ICAM2Proxy. It requests perspective 3 for left or 4 for right. Display starts only after the head unit reports DR_ACTIVE with the requested perspective. The app detaches its own client and never sends a global camera OFF command. [Camera state](../apps/turn_view_assist/camera-state.js) combines the two state providers and serializes auxiliary subscriptions.
3. [Link](../apps/turn_view_assist/link.js) sends the selected display and placement to the [video bridge](../tools/turn-view-assist-service/bridge.js) over `/run/turn-view-assist.sock`. The independent [decoder](../native/README.md) receives the shared AVB stream and returns four-byte display notices over `/run/turn-view-assist/frames.sock`. It cannot select a camera.
4. [Frames](../tools/turn-view-assist-service/frames.js) matches notices to local requests. [Screens](../tools/turn-view-assist-service/screens.js) handles the centre window and mirrors the cluster state for the app. The decoder writes centre video to a three-slot buffer and sends cluster video directly to the renderer through [cr::Client](../native/upstream/cluster-render/include/cluster_render/client.h). No decoded images pass through Node. No video is saved to disk.

Each light notification carries up to two different enums. A hazard in either field immediately cancels the view. Otherwise `activeFunctionIndicateDirection` determines the direction, including tap signals and driving assistant turns. An off, non-turn or unknown active value selects no side. Only a missing or null active field lets `controlIndicateDirection` supply the direction. The session logs both values on the first notification and when the decoded direction changes.

While enabled and idle, the session listens for vehicle changes and keeps the indirect camera client warm when available. It has no periodic camera read, 200 ms check or video socket. Session calls `Camera.standby` to indicate whether to keep the client warm. Camera notifies Session when registration or release completes and schedules a single wake-up three seconds after a failed release. A new turn cancels the wake-up and checks the original deadline on its regular ticks. Shutdown cancels the wake-up before the final release attempt.

An eligible turn opens the video socket and starts the auxiliary watch in parallel. When the primary interface has a getter, the session requests a fresh read before selecting a perspective. A pending older read is discarded and followed by a new read. During a turn or a visible closing delay, the session checks deadlines and renews the video lease every 200 ms and requests the primary state every second. Withdrawal closes the socket and the auxiliary watch. The bridge exits after three seconds without a control client.

### Video preparation

The [receiver](../native/receiver.cpp) decodes on one worker thread. It swaps the latest picture into a single slot and signals the display loop through a pipe. A newer picture replaces an unread one. Only the [display loop](../native/main.cpp) owns the renderer connection and centre file writer. It applies pending control commands before publishing on either display. A partial command pauses both new pictures and queued cluster writes. The stall and authorization deadlines keep running while the decoder waits for the remaining bytes. The loop rejects withdrawn request IDs and drops a picture if its input packet arrived more than 350 ms ago.

After checking the camera is idle, the app sends PL or PR. The decoder starts a new capture and acknowledges initialization before the app requests a camera perspective. It decodes incoming packets without publishing frames. A matching active perspective authorizes the display on the same request ID, preserving the first SPS, PPS and decoder reference pictures. The 120 ms guard starts at authorization. Changing sides invalidates the old ID even when both views use the same centre corner.

Preparation has a separate three-second deadline. Timeout, receiver loss or a parking takeover during preparation ends the attempt for that indicator. A service reconnect cannot restart it. Cancelling or changing direction clears the block. If a frame lacks a valid decoder timestamp and earlier input could still be buffered, the decoder discards the frame and starts a clean sequence after the guard. The display deadline stays unchanged. The app never asks the camera to enter standby. The bridge rejects earlier decoder handshakes. Update the entire video service together so its bridge and decoder both use SC04.

### Camera confirmation

A confirmed factory camera view from either ICAM2Proxy or XView3D cancels the current turn. The app recognizes application names and numeric codes, including codes sent as text. The supported views are TOPREARVIEW (1), SIDEVIEW (2), RFK (3), OFFROAD (20) and REMOTE360 (60). A primary parking report less than two seconds old is enough to skip a new turn. For older parking reports, the app requests a single fresh primary camera reading when a getter exists. It opens no video connection, auxiliary reader or polling loop during that check. Only an idle reply within three seconds permits the turn to proceed. A missing getter, failed read, timeout or occupied camera skips this turn. Returning to idle or editing the trigger side cannot revive a skipped request. Cancelling the signal or changing direction permits a new attempt.

Kit reports a failed current getter through the optional watch callback `onReadError(field)`. Session forwards the event to the current Turn. Turn handles a failed parking read and its timeout together. A missed periodic reading alone does not end a confirmed view. Replies superseded by a fresh read, a notification, disconnection or shutdown cannot fail the next check. The verification deadline applies only to the old parking report. The video service's initial connection policy and the 45-second signal guard are unchanged.

Only ICAM2Proxy receives camera control requests. For an eligible turn, the app starts a read-only XView3D CurrentState subscription before sending changeState. It waits for setup, availability and a fresh sample. Only a missing installed interface configuration (signals.watch returns missing=true) permits ICAM2Proxy alone. A provider that is starting, disconnected or failing to initialize does not authorize a new request. The signal reader permits one pending getter per field and discards its reply after a newer notification, disconnect or shutdown. The subscription stays active through a live closing delay. Ending or replacing that request invalidates its samples immediately and closes the subscription, even if setup is still in progress. When ICAM2Proxy reports idle, a matching DR_ACTIVE value from XView3D can confirm an existing request. A parking view, a conflicting active perspective or an unknown primary state blocks display. Losing the optional service or missing two one-second polls invalidates its sample. A primary transition from active to idle discards an older active sample. DR_STANDBY alone never confirms a view. A camera that ignores ICAM2Proxy requests remains unsupported.

Kit's optional `watch` callback `onDisconnect` invalidates cached state immediately, even across a reconnect between two watchdog ticks. The provider's availability alone cannot authorize a view. Gear, indicator, ICAM2Proxy and XView3D each require a new sample after their own disconnect. The auxiliary watch stays open for recovery while its side is selected.

### Queued camera calls

Kit's `signals.call` accepts an optional sixth argument, a synchronous dispatch check. The call waits in the normal queue even if the SDK is busy. A failed check skips the SDK method and resolves with `undefined`. The existing fifth argument still reserves idle-only sampling for diagnostics.

The session refreshes vehicle and display state immediately before dispatch. Camera registration and perspective changes lose permission when interrupted, even if the original direction returns before the queue drains. A perspective change also requires an idle camera and a current secondary check. This uses the latest locally observed signals, so it cannot exclude a change on the vehicle after the check. Shutdown cancels queued acquisitions, waits for any submitted call and releases the owned client. Client release never goes through the cancellation check.

## Optional blind spot warning

The [monitor](../apps/turn_view_assist/blindspot/monitor.js) starts only when enabled and the video service confirms a visible view. It samples immediately and every 300 ms, including during delayed hide. Hiding the video or changing sides invalidates the previous session. The reader uses Kit Diag and InternalTasu to read BDC 0x40, service 0x22, DID D347. The SDK method timeout is 150 ms. The 250 ms sample budget includes initial setup, dispatch and reply. An early reply is held until the transport accepts the request. A busy queue, busy transport or ECU busy response (0x21) skips one cycle. Other explicit ECU refusals stop polling for that view. Missing results clear the indication. A sample also expires after 600 ms. Camera control remains independent.

InternalTasu broadcasts do not identify individual calls. When a dispatched read expires without a final response, the reader skips new samples until it discards a matching positive reply or the Kit's 10-second pending window elapses. This also applies across view changes. A native call that has yet to return still occupies its slot. The app cannot distinguish identical broadcasts from another client or replies beyond that window. Closing the reader releases its listeners and timers.

The two bytes after 62 D3 47 describe the left and right mirror lamps. Zero means off, one steady and 2–4 flashing at levels 1–3. All other values are unknown. Only the visible camera side can supply a warning. Service 0.2.0 accepts an optional side and level suffix on video commands. For example HLR1 means a top-left window with a steady right warning. The suffix does not restart video. Each 400 ms flash starts at full brightness for 100 ms, fades out over 100 ms, stays dark for 100 ms and fades back in over 100 ms. The centre display uses a seven-pixel gold rim at source resolution. It follows both rounded corners and fades before reaching the horizontal edges. The cluster keeps its eight-pixel straight rim with tapered ends. A separate translucent halo fades inward. Both layers pulse together. The [profile generator](../native/generate_video_profile.js) reads dimensions, frame size and flash period from the bridge and both edge profiles from the [simulator warning code](../tools/turn-view-assist-service/warning.js). The decoder draws the warning on the cluster atlas or in the centre I420 buffer using tables generated from the simulator’s edge and pulse functions at build time. It accounts for map cropping and leaves the original map mask in place.

## Centre screen

The turn signal selects the camera perspective. The saved `centreCorner` setting selects the window independently. HL and HR place the window at the top left and top right respectively. Switching sides still withdraws the old request before sending the next one, even when the corner stays the same. Changing corners ends an active closing delay.

The window keeps the 1088 × 408 (8:3) output ratio, with a 24 px inset from the top and selected edge of the renderer's application area and a corner radius of one twelfth of the window height (34 pixels at source resolution). Its width is 44% of that area, reduced if needed to fit the available height.

The bridge creates one root-owned MGVF file per request. The [native writer](../native/centre_ring.h) publishes only after camera authorization and the existing frame guards. A centre heartbeat updates the native lease and lamp without restarting the decoder. After publication the bridge receives the request ID with bit 30 set and submits the VIDEO operation. A renderer stall can close and reopen the window on the same file. Withdrawal, switching destinations or losing the decoder removes the file. The service stop hook handles an unexpected bridge exit.

A renderer error hides the centre layer and invalidates its video registration. An on-screen notification from that layer cannot confirm video. A new registration and an on-screen state are required to restore visibility. The existing three-second timeout still applies.

## Instrument cluster

The [native output](../native/cluster_output.cpp) sends the 1088 × 408 atlas to the iDrive 7 map slot at (0, 0). The renderer reports the map dimensions on each connection. The decoder uses the larger of the two axis scales for both axes and keeps the default centre pivot at 30 FPS. For a 1088 × 480 map the picture becomes 1280 × 480. The viewport clips 96 display pixels on each side (7.5% per side). Any additional masking or feathering depends on the instrument cluster. The app does not darken pixels or interpret the BC button.

After the first authorized frame, the decoder connects to `/dev/shm/cluster-render/render.sock` as `hmi_5000` with supplementary group `tm_oap_app`. It negotiates two shared slots when available. The client sends the slot number in binary or JSON. Until the renderer accepts the buffer, or while both slots are busy, the client sends complete atlases on the same connection. On reconnect, the decoder discards the previous layer, reads the new geometry and waits for a new frame.

The exclusive overlay temporarily covers lower map layers. It leaves the renderer's default yield behaviour enabled and releases the navigation turn box (`guide_hold: false`). If a layer is waiting and the map is parked, waiting or unavailable, a renderer that supports `fresh_ms` gets a current picture at most once every 100 ms. Older renderers continue to get the live stream. This keeps a recent image available even if the map becomes free before the layer has ever been shown. The visible layer keeps its 30 FPS setting. After a pause, the bridge requires the layer to be shown and a new frame write to complete before reporting visibility. The renderer does not acknowledge individual pictures, so this cannot guarantee what is on the physical display.

The bridge replies to each control request with W (waiting for decoder), R (connected), P (preparation acknowledged), V (visible), B (video capacity exhausted) or E (map absent, layer refused for another reason or active layer failed). A capacity refusal discards the rejected layer and queued picture. The next live frame after five seconds retries the layer while the request is still active. When an active layer fails, the decoder drops the layer and any queued frame and closes its renderer connection. The failure stays with the current command across a video stall or decoder restart, until the command changes or its lease expires. An E response immediately withdraws video and detaches the camera client. The ready reply to that withdrawal cannot reopen the view during the same signal. A new signal, a different side or a switch to the centre screen allows a fresh request. Switching screens or ending the request closes that view.

On a bench, check the actual edges with marked targets on both sides, cycle BC views, trigger navigation and vehicle alerts, and check that the original map returns after a signal ends. Confirm that camera details and vehicle messages remain legible on the target firmware.

## Video availability

The session tracks the selected side and display location. It allows three seconds from the first display command for a visible reply. Once the picture is visible, losing visibility starts a new three-second recovery period. The bridge marks video stale after 350 ms. The [cluster session](../native/cluster_session.h) tracks camera input and completed renderer writes separately. Over 350 ms without a new picture or without finishing a pending frame or slot notification closes the connection. A new picture can reconnect after 120 ms. Queued frames, control heartbeats and renderer events cannot substitute for completed video writes. Waiting for initial negotiation or capacity does not start the write timer. A decoder restart or a temporary service disconnect cannot extend the recovery period. If the service is unavailable, the app releases its camera request immediately. A return within the remaining time permits recovery.

At timeout the session withdraws the picture and releases its camera request. It will not request that side again until the indicator changes. Changing the display location while waiting gives the new location its own deadline. A capacity refusal means frames are arriving, so the existing five-second cluster retry remains available. Reverse, a parking view or a cancelled signal still takes priority over recovery.

## Camera confirmation and diagnostics

A successful changeState call acknowledges the call only. If the camera remains idle, the same client can ask for the same side once more after one second. The original three-second confirmation deadline stays in effect. Each available camera interface must report idle again after the first reply, with samples less than two seconds old. A missing XView3D interface leaves ICAM2Proxy as the sole source. The dispatch queue checks eligibility again. An active unexpected perspective (including zero), conflicting camera reports or loss of the original client grant ends the request. A late matching confirmation cancels a queued retry and permits the original view.

The app's rotating log records session transitions and camera call results. In Settings, open QR log to check the sequence. An entry with attempt=2 means the retry returned. Camera confirmation timeout means no matching view was confirmed. No video confirmation means the requested display did not acknowledge visibility in time. On the head unit, compare these entries with the turn-view-assist.service and turn-view-assist-decoder.service journals. The bridge logs decoder connections and the first usable decoded frame each time it opens a display. That frame alone does not establish visibility.

## When a view closes

When switching sides, the app waits for the previous client to detach. An OFF notification during that release belongs to the old request. The delay starts only if the current view is already visible when the indicator turns off. A side or display change resets visibility. The app counts ordered replies to ignore outstanding acknowledgements for the previous view. Switching sides, using hazards, selecting reverse, disabling the feature, changing the delay or display, losing a signal or losing camera control ends the hold. The same settings apply to Overview and Settings.

On shutdown the session stops its timers and video connection, finishes the outstanding camera call and makes one final detach attempt for any remaining cookie, including during retry backoff. The kit waits for the background stop promise before exiting. Repeated stop requests share that cleanup. If the final clientDetach fails, the app logs the error with `camera release unconfirmed` and finishes shutting down without scheduling another retry.

The initial guard is 120 ms. The bridge and decoder expire display authorization after 700 ms without renewal. When a view is withdrawn, the display loop closes its output independently of the hardware decoder. Releasing MSDK resources still waits for a pending hardware call to return. Request IDs discard frames from earlier local sessions. They cannot identify a late image from the previous side if the camera transmits it under the new request. Verify this with marked left and right targets before any driving tests.

## Interface and language

[Main](../apps/turn_view_assist/main.js) and [View](../apps/turn_view_assist/view.js) connect Overview, Settings and About to the shared kit. [Vehicle](../apps/turn_view_assist/vehicle.js) draws the direction indicator. The kit provides the touch and controller interaction, settings persistence and native menu fallback.

The default package discovers language catalogs through [HMI descriptors](../kit/localization/hmi-locales/). The initial display language and subsequent notifications select the runtime text. The builder generates the native BMW menu bundles separately. Unmapped regions receive English strings. The Store reads its own titles and descriptions from the two manifests.

## Controls

[Shared controls](../kit/runtime/sheet.js) draw checkboxes and inline selections for Settings and the QR log. The entire row responds to a tap. The filled radio button tracks the saved value while the red highlight follows the controller. Selection commits once. An outside tap or a left tilt dismisses the list without changing the value. Menus open above the row when there is more room above and the list will not fit below.

Overview is read-only. It shows the vehicle, live session status and the saved assist, display and blind spot settings. In full-screen Settings, `ctx.onSettingsPreview(draw)` receives the canvas, theme and focused row. The app draws the description on the right and returns the left list bounds as `{left, right}`. A numeric return value still sets just the left edge. The description reflects the saved value until selection is confirmed. The kit handles scrolling, focus and touch targets. The renderer draws the highlight behind the text. Tilt up from the first row to reach the active tab and down to return to the list.

HOME preserves the active tab in memory until the app process exits. Ordinary tabs keep their page state. The display suspends navigation sheets that implement suspend/resume and stops their timer while hidden. The settings list keeps its scroll position and restores the focused row by key or label. Pickers, child pages and pending confirmations close. A fresh process starts on Overview. No navigation state is written to disk.

Settings starts with five camera controls and shows Window position below Camera display when the centre screen is selected. Settings history and QR log follow the camera controls. Stop all is last. Its status and banner show the localized app title for a local pause or “Another app” for an external pause. The Settings tab has no Back row or button. Touch a different tab or tilt left to leave. Child pages retain Back. Stop all and restoring a history entry retain their confirmation steps. The native ID7 fallback uses BMW checkboxes and dropdowns.
