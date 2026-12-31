# CarPlay Home for BMW iDrive 7

A parked proof of concept for the MGU Store. It aims to give HOME the short-press and long-press behavior of Mazda's Commander. It runs as a standalone iDrive app with a native BMW settings menu. It does not install a system service, patch the HMI, change vehicle coding or need an internet connection to run.

**Hardware status** — In the first in-car test of v0.1.0, the one-shot sidebar tap and the HOME hold worked. The HOME and COM shortcuts left the stock page visible. Version 0.1.1 addresses possible causes in the press handling and needs an in-car retest. Use with the vehicle stationary in Park. The app starts with button shortcuts switched off. It targets the 1920 × 720 display and graphical context 21238 measured on the upstream author's G30. A misplaced tap can operate another control. Use full-screen CarPlay with a visible Home button. Close calls, Siri and overlays before testing. Keep your hands off the touchscreen while a test is running.

## Install

An existing, working MGU Store on iDrive 7 is required. Choose one installation method.

- **USB** — Extract the USB release ZIP. Copy the included `mgu-repo` directory to the root of a USB drive, merging with any existing directory. Leave the package inside it compressed. Verify the path `mgu-repo/idrive7-home/catalog.json`. Insert the drive and select **All sources → CarPlay Home → Install** in the Store. This route needs no GitHub connection.
- **GitHub** — Choose **Sources → Add source**, enter `monitobeko/idrive7-home`, choose **Releases**, refresh and install **CarPlay Home**. **Branch → main** uses the included offline Python build if you choose to build on the head unit. For an update, refresh your existing source and select **CarPlay Home → Update**.

Use one source at a time for this app. Disable overlapping assignments in iDrive Buttons or Auto Drive Mode X before testing. In particular, disable any HOME hold or any remap of your chosen key. Keep iDrive Touchpad idle during tests. No other shortcut app is required.

## Retest after updating to 0.1.1

Check the title for **0.1.1**. Keep the calibration that worked with **Open CarPlay and test once**. If you last tried COM, reselect **Tap HOME** under **CarPlay Home shortcut**. Select **Tap sidebar button** for the Home action and enable shortcuts in Park.

1. With Maps visible in CarPlay, tap HOME briefly, then leave the controls alone for three seconds. A brief BMW Home screen is expected. Check whether CarPlay comes back and shows Home or Dashboard.
2. Hold HOME to return to iDrive. Tap HOME once there and check that BMW handles it normally.
3. For an independent test, select **Hold COM 1s (either screen)**. Hold COM for a little over one second and release. This setting also works from iDrive while the iPhone is connected. A short COM press stays stock. Switch back to **Tap HOME** after testing.

If it fails, reopen the app and photograph the result and the two most recent shortcut rows before more presses replace them. The rows are in memory until the app restarts. The latest is first. For example, `HOME CP touch 156ms open1 | Tap sent at 70, 660` means a press started in CarPlay, ended with finger contact, requested projection once and attempted one tap.

| Diagnostic | Meaning |
| --- | --- |
| CP / CP* / BMW | CarPlay visible / CarPlay disappeared just before the button report / BMW visible at the start |
| up / touch / read | Release to idle / release with finger still on the key / release recovered by reading the controller |
| hold / stock | Reached the hold threshold / left to BMW |
| open1 / open2 | Requested CarPlay once / requested it a second time after the first request failed to keep it on screen |
| CarPlay did not settle | The app could not confirm a stable CarPlay screen in time. No tap was sent. |

## First test

1. Park, select P, connect the iPhone, open an ordinary full-screen CarPlay app such as Maps, then return to BMW and open **CarPlay Home**. Leave **Enable button shortcuts in Park** off. Wait for **Parked | iPhone ready**.
2. Select **Open CarPlay only**. Check that the previous app comes back. Locate the Home icon and verify which side of the display it is on. Return to this app.
3. Choose that sidebar side and **Tap sidebar button**. Initial test offsets are 70 pixels from the side and 60 from the bottom. These are estimates. Check the target against your display. On a left-hand sidebar the initial point is (70, 660).
4. Select **Open CarPlay and test once**. Wait without touching the screen. The app requests CarPlay, waits for it to be visible, pauses 700 ms and checks the screen and car signals again. It then sends a single tap. Compare the result with tapping the sidebar icon by hand.
5. If that works, enable shortcuts. Try one HOME tap in CarPlay, then another after the screen settles. Hold HOME for 500 ms to switch to BMW. Confirm a short press in BMW still has its stock action. Hold HOME to return to CarPlay. Check again with the phone disconnected.

An accepted command or a "Tap sent" message only confirms the software attempted the action. It cannot see the iPhone's final screen.

## Controls

| Start | Tap HOME | Hold HOME |
| --- | --- | --- |
| iDrive | BMW handles it normally | Open the last CarPlay screen |
| CarPlay | Restore CarPlay if necessary, then press Home once | Return to iDrive |
| No phone, outside Park or shortcuts off | BMW behavior | BMW behavior |

BMW receives HOME immediately. You may briefly see the BMW menu, even during a short press. A short press from CarPlay waits until release to perform the Home action. Because the app receives screen and key events asynchronously, it treats a press within 300 ms of an otherwise unexplained exit from CarPlay as originating there. A key shortcut waits until at least 500 ms after key-down and 120 ms after release to check the display. If the car takes the screen, the app may request CarPlay up to twice within 1.6 seconds of release. It sends at most one tap. A new key or knob movement cancels any pending action. Wait between presses during testing.

- **Alternate controls** — Select NAV, MAP, COM or MEDIA for a short press. These keys may show their BMW screen first. HOME hold remains available independently. For a test that never asks to reopen CarPlay, select **Tilt left for 2.2 seconds** and hold the joystick left until the action runs. BMW may also process the tilt on some firmware.
- **Observe buttons only** — Enable this method and shortcuts to log recognition without sending a command. BMW still sees each physical press. Reopen CarPlay Home to see the last action. The app uses the kit's local rotating log. It sends no logs off the car.
- **Experimental – media ROOT** — Sends a paired ROOT press and release to CarPlayMedia. This generic media command may do nothing. No touch fallback runs in this mode. It is separate from Apple's HID Home input.
- **Reset** — Select **Disable and reset** or hold HOME for 25 seconds to restore all defaults. Remove the app in MGU Store to uninstall.

## If a test fails

| Observation | Next check |
| --- | --- |
| Need Park and zero speed | Check the gear and speed shown. Unknown values block the test. |
| Connect an iPhone or waiting for services | Confirm CarPlay is connected. Reopen it once. CP is the BMW entry-button signal, usually 15 when connected. |
| CarPlay did not appear | Check **Open CarPlay only**. If the display reads **unseen** after returning, this firmware may use a different context. |
| CarPlay opens but Home is missed | Increase **Wait before tapping** to 1000 or 1500 ms. Check the sidebar and adjust side and bottom offsets in 10 px steps. Stop if another control is activated. |
| The one-shot test works but HOME fails | Try the long left tilt, then NAV. Check for competing remaps. |
| ROOT says OK or sent but the screen stays unchanged | Try the sidebar method. BMW may accept ROOT without forwarding it to iOS. |

For a useful bug report, note the BMW model, iDrive software version, display size, iOS version, method, selected control, date of test, status/result rows and the exact screen sequence. Omit VIN, personal messages and location details.

## Build and verification

Python 3.12 and Node.js are sufficient. No npm packages, proprietary SDK files or car catalogue are needed. The OAP runtime targets Node 8.16.2. The Store supplies the SDK from the car.

```sh
python3 scripts/release.py
# Optional interface validation with a local copy of the BMW catalogue
python3 scripts/release.py --interfaces /path/to/someip-interfaces.json
```

The build runs controller tests, builds the OAP app, runs the packaged entry point against fake services, and checks startup with a simulated OnlineApp and the generated menu. Outputs are in `out/github/` and `out/CarPlay-Home-0.1.1-USB.zip`. The two catalogues describe the same package. Only the USB catalogue uses a relative URL.

A push to the main branch runs the tests and publishes the release through GitHub Actions. The workflow publishes a versioned package and a rolling `catalog` release with a schema 2 index. It refuses to overwrite a changed package at an existing version. Increment the version and screen title in `app.json` before subsequent package changes. See the [Store publishing specification](https://github.com/robertnisipeanu/mgu-store/blob/main/docs/PUBLISHING.md).

## Evidence and attribution

- [Public BMW M8 interface catalogue, i-Level 20-07-510](https://github.com/cauliflowermossgrape/idrive7-apps/issues/15#issuecomment-6456604392). The 591-interface file has CarPlayManager.requestProjectedScreen and requestNativeScreen(MAIN). Its one-byte MediaPlayer button enum includes ROOT (19), with no HOME entry. Apple's HID usage 0x223 cannot be sent directly as this BMW enum. Other firmware may differ. The file is not bundled.
- [shakhid/idrive7-apps, commit 50413b4](https://github.com/shakhid/idrive7-apps/tree/50413b4c56f10d23d7606d19db5e4302ba560597). This project reuses MIT-licensed portions of iDrive Buttons and iDrive Touchpad. These include the controller key mapping, reset logic, icon, signal handling, and tap frames. The original tap code was designed to press map buttons.
- The English-only build and runtime use a subset of the MIT-licensed [cauliflowermossgrape app kit](https://github.com/cauliflowermossgrape/idrive7-apps) vendored by shakhid at that commit. See LICENSE, kit/LICENSE, apps/mb_carplay_home/NOTICE and kit/runtime/fonts for notices. No BMW SDK, firmware or credentials are distributed.

Independent hobby software. No affiliation with BMW, Mazda or Apple.
