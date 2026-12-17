# Phone as a Second Monitor

Use an iPhone or Android phone as a second display for a Mac. The native menu bar utility creates an additional desktop. The receiving device opens a local page in its browser. Release builds, payment channels and current availability are documented in [Release](Release/README.md).

The release editions start a free 20-minute demo on first launch. Setup, idle time and time spent away from the app count. The timer appears at the upper right of the phone viewer, in the Mac control window and in the menu bar. At expiry, sharing stops and the Mac offers a one-time lifetime unlock.

## Connect

1. Put the Mac and phone on the same trusted Wi-Fi network. Install the Mac app and open its menu bar controls.
2. Follow the setup guide to enable Screen Recording in System Settings. If macOS asks you to quit and reopen the app, do so before continuing. The stream contains video only.
3. Choose **Start pairing**, allow local network access if requested, and scan the QR code. You can also enter the displayed address and eight-digit code in the phone browser.
4. Choose **Connect device** on the phone and **Allow connection** on the Mac.
5. Drag a window onto the newly connected display. Use **System Settings → Displays → Arrange** to choose its location. The Mac adapts the same virtual monitor when you rotate or unfold the phone.
6. For touch, choose **Allow touch control** and enable the app in **Privacy & Security → Accessibility**. **Show app in Finder** locates the correct app bundle. If macOS asks for a restart, quit from the menu bar, reopen the app and reconnect. The approval screen remembers your last touch choice for this browser. New browsers start with touch off.

Closing the controls keeps the display running. Use the two-screen menu bar icon to reopen controls, replay the setup guide, disconnect or quit. Disconnect removes the virtual monitor and invalidates the session token. The viewer attempts to recover a brief interruption. After a longer gap the Mac prepares a fresh pairing code.

## Phone controls

- Tap for a click, double-tap for a double click, swipe to scroll, or hold a title bar and drag to move a window. A brief hold and release produces a right-click. **Options → Right-click** applies to one subsequent tap.
- Open the edge chevron for the keyboard, clipboard shortcuts, Dock and Mission Control. Keyboard opens even without an editable field so shortcuts can reach the foreground app. Text appears as you type when the destination accepts it. Modifier keys and Done sit above the phone keyboard.
- For a password, focus an accessible secure field, choose **Keyboard → Enter password** and type. Secure entry requires the active encrypted WebRTC channel. Password characters bypass the clipboard. Use the Mac keyboard if only the JPEG fallback is available.
- **Show Dock** reveals the configured edge. If macOS keeps the Dock on the main display, the app opens a strip of pinned and running apps on the extra screen. Quick controls follow the capabilities advertised by the host.
- Tapping **Connect device** requests full screen before the Mac replies. If the browser restores a session or blocks the request, use **Enter full screen** on the display. The viewer keeps the foreground display awake when supported. For Safari on iPhone, use **Share → Add to Home Screen**, enable **Open as Web App** when offered, and open the saved icon. Disconnect an existing tab first. Mac pairing reuses the same port across launches. **Change port…** creates a new address. Update a saved icon if the port or the Mac's LAN address changes.

## Picture and response

In the phone’s side menu, **Interface size → Larger text** is the default. Choose **More space** for the original desktop size. Squarer screens such as an unfolded Fold also offer **Extra large**. The setting applies while connected and is remembered for this address. On wide or tall phones, the Mac keeps the phone’s proportions when selecting a compatible display mode. The entire desktop fills the viewer in either orientation. If macOS rejects all matching modes, the viewer stretches the full desktop to the edges.

The Mac uses HiDPI when the virtual mode supports it and adapts the stream to the phone's density. **Picture quality → Sharper text** favors legibility, up to 1920 pixels on the long side. **Faster response** uses a lower resolution. The viewer remembers the choice for that address.

**Original Mac cursor** is the default. ScreenCaptureKit includes the system cursor in the video, including text and resize cursors. Choose **Connection options → Pointer → Low-latency arrow** before pairing to draw a separate arrow on the phone and preview touches immediately.

While connected, open **Options → Run latency test** to measure the video path. When using the separate arrow, move the Mac pointer across the virtual desktop for about ten seconds to also measure the pointer channel. The viewer estimates the time from a Mac pointer update to a browser animation frame and from a test window move to video presentation. Window measurements use 24 numbered visual changes. Results show the median, P95 when at least 20 samples are available, sample counts and clock alignment uncertainty. The test then holds the marker still and moves it continuously for three seconds. It identifies the first changed marker after idle, then measures the intervals between video frames submitted for presentation during the drag. When browser callbacks skip presentations, the test shows bounds for the longest interval. Repeated pictures also count as video frames. Physical mouse sensing and the panel’s scanout are outside the measurement.

Before pairing, **Connection options → Target FPS** offers **Match display**, **60**, **90** or **120 FPS**. The viewer remembers the choice. The Mac sends the latest available picture at the negotiated rate even while the desktop is still. If the virtual display cannot provide a higher refresh rate, it uses 60 FPS. The viewer reports sent FPS, displayed FPS and browser playback drops.

The initial frame and fallback image use local HTTP. ScreenCaptureKit captures the virtual display. WebRTC normally carries video and ordered input between the two devices. VideoToolbox encodes H.264, with VP8 fallback where needed. Local Wi-Fi, device decoding and the browser affect observed frame rate. The options menu reports resolution, codec, rate and available latency measurements. Pair and operate on a trusted network.

## Development

With Xcode installed, run `./build.sh` for a local development build and open `build/Galaxy Display.app`. The development bundle retains its existing identity so macOS can recognize earlier permissions. The build script verifies the SHA-256 of the WebRTC M158 download, caches the archive and signs the app and framework. Set `GALAXY_SIGNING_IDENTITY` to a valid local development certificate fingerprint on the first build to keep a stable signing identity. If permissions refer to a different copy, quit the app and select the current bundle in System Settings.

The monitor implementation uses undocumented CoreGraphics classes. Compatibility and Mac App Store eligibility must be revisited before distribution through the Store. [Apple ScreenCaptureKit](https://developer.apple.com/documentation/screencapturekit) · [WebRTC package](https://github.com/stasel/WebRTC/tree/158.0.0)

`Tests/check-menu-bar.sh` exercises first launch, simulated permissions and the background lifecycle. `Tests/check-motion.sh` exercises the real encoder and a loopback Chrome viewer, touch ordering, adaptive resolution, rotation, JPEG recovery and idle responsiveness. The browser tests require Playwright and Chrome. The Xcode scheme includes a local StoreKit test. [Release and verification](Release/README.md)

## Mac editions

Run `./macos/build.sh` from the repository root to build the local development app. Use `./macos/Release/build-direct.sh` for the Developer ID website edition. Its notarized ZIP goes into `promoweb/public/downloads/` when packaged with `--notarize`. The [Mac App Store workspace and archive instructions](../macosappstore/README.md) use the same native source and phone viewer.

The Firebase configuration in this folder owns the license service and Firestore rules. Public website hosting and the download counter use `firebase.web.json` in the repository root.
