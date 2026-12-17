# Phone as a Second Monitor

| Directory | Contents |
| --- | --- |
| [windows](windows/) | Windows host, browser viewer, installer and tests |
| [android](android/) | Android pairing guide for Google Play |
| [macos](macos/README.md) | Shared native Mac source, direct website edition, updater and billing service |
| [macosappstore](macosappstore/README.md) | Mac App Store workspace, StoreKit tests, signing configuration and listing |
| [promoweb](promoweb/README.md) | Public website, downloads, marketing materials and download counter |

Both Mac editions build the project in `macos/`. The website serves its Mac ZIP and the Windows installer. Release tools shared by both desktop platforms live in `release/`.

## Windows host

A Windows x64 host for Android and iOS browsers. Both devices use the same private network. Start the app from the Start menu, scan the QR code and approve the device on the PC. Touch and keyboard control are opt-in. The app remains available in the notification area after closing its window. Choose Quit there to stop it completely.

The Windows x64 app is available on the [product website](https://phoneasasecondmonitor.app/#downloads). [Download the Windows installer](https://phoneasasecondmonitor.app/get/windows) or read the [Windows setup guide](https://phoneasasecondmonitor.app/support.html#windows).

The public website sources are in `promoweb/public/`. The stable `/downloads/` Windows link uses a temporary Firebase Hosting redirect to an immutable SHA-256-versioned Cloud Storage object in `phone-as-monitor-mcode-downloads`. Upload the installer as an attachment with `public,max-age=31536000,immutable,no-transform` and verify its SHA-256 before updating the destination in the live Hosting configuration and `firebase.web.json`. The Mac ZIP is served from Firebase Hosting. Before releasing the marketing site from a fresh checkout, place the current Mac ZIP at `promoweb/public/downloads/Phone-as-a-Second-Monitor-1.0.zip`. This directory is excluded from Git.

Before a full Hosting deploy from a fresh checkout, also stage the current test installer with `gcloud storage cp gs://phone-as-monitor-mcode-downloads/windows-test/Phone-as-a-Second-Monitor-Windows-x64-Setup.exe promoweb/public/windows-test`. Hosting serves this ignored file as an unlisted attachment.

The public links `/get/mac` and `/get/windows` redirect to the installer and atomically increment `total` and the matching platform field in the default Firestore database under `metrics/downloads`. The counter measures requests through those links from the date shown in `startedAt`. Raw file URLs bypass the counter. HEAD, range and declared prefetch requests are excluded. Open the [counter in Firebase Console](https://console.firebase.google.com/project/phone-as-monitor-mcode/firestore/databases/-default-/data/~2Fmetrics~2Fdownloads).

## Android companion

The [Android pairing guide on Google Play](https://play.google.com/store/apps/details?id=com.mcode.phoneasasecondmonitor) helps the phone owner install the desktop app, join the same Wi-Fi and open the display in their browser. It includes Mac and Windows instructions in English and Croatian. The QR action uses Google Play services. Manual address entry also works on phones without the scanner. The desktop app handles pairing approval, the trial and the license.

Open `android/` in Android Studio, or build the installable test APK with JDK 17 and Android SDK 36:

```sh
cd android
./gradlew testDebugUnitTest assembleDebug
```

Gradle writes the APK to `app/build/outputs/apk/debug/app-debug.apk`.

The Google Play package is `com.mcode.phoneasasecondmonitor`. It supports Android 7.0 (API 24) and newer. For each Play update, increase `versionCode` in `android/app/build.gradle` and run `./gradlew testReleaseUnitTest lintRelease bundleRelease` from `android/`. In Android Studio, use **Build → Generate Signed App Bundle or APK → Android App Bundle** with the existing upload key at `~/.android/upload-keys/com.mcode.phoneasasecondmonitor/upload.p12` and alias `play-upload`. The password is stored in the macOS login Keychain under `Google Play upload com.mcode.phoneasasecondmonitor`. Google Play signs the APKs delivered to users.

The [Google Play and Mac App Store listing copy](promoweb/promo/store-listings.md) includes English and Croatian metadata, suggested screenshots and the metrics to compare after release.

## Marketing website analytics

The production marketing pages use Firebase Analytics web stream `G-6CFXSBG6F5` in GA4 property `565952991`. The SDK loads after a visitor allows analytics. The footer's **Cookie settings** control applies across the site, including both platform setup guides. Localhost and Hosting preview channels are excluded from collection. [Open GA4 Realtime](https://analytics.google.com/analytics/web/#/p565952991/realtime/overview).

| Reporting question | Event and parameters |
| --- | --- |
| Which campaigns bring visitors? | `page_view` and GA4 session acquisition. Campaign links support `utm_source`, `utm_medium`, `utm_campaign`, `utm_id`, `utm_term` and `utm_content`. Use campaign labels, such as `?utm_source=instagram&utm_medium=social&utm_campaign=winter_demo`. |
| Which visits lead to an installer click? | `download_click` with `download_platform` (mac or windows) and `cta_location` (hero, pricing, support, mac_guide or windows_guide). GA4 counts each click as a key event with no assigned monetary value. The Firestore counter separately measures requests to the installer links. |
| What do visitors explore? | `section_view` when a section heading becomes visible, `scroll_depth` at 50% and 90%, `tour_select`, `demo_interaction` and `faq_open`. |
| Where do visitors go next? | `navigation_click` records internal destinations, `outbound_link_click` records the destination domain and `support_contact_click` records activation of an email link. |
| How does the site perform on real devices? | `web_vital` reports LCP and INP in milliseconds and CLS as a unitless score. Group by `metric_name` and `metric_rating`. For percentiles, take the last `metric_value` per `metric_id` before aggregating. |

The download report can use the registered event-scoped dimensions **Download platform** and **Click location**. In Explore, build a funnel from `page_view` to `download_click` and break it down by session source / medium. Add an optional pricing step with `section_view` filtered to `section_name = pricing`. The parameters `feature_name`, `demo_action`, `faq_topic`, `section_name`, `destination`, `metric_name` and `metric_rating` are also registered as event-scoped dimensions.

Run `node --test promoweb/tests/analytics.test.cjs` with Node 22+, Chrome and the Playwright dependency from `npm ci --prefix windows/tests`. It loads the public SDK and Google tag, serves the site from the checkout and intercepts all telemetry locally.

## Build the website installer

Use Windows 10 22H2 or Windows 11 x64, Node 22+, Python 3.11+, NSIS 3 and the .NET Framework 4.8 Developer Pack. Run from the repository root:

```powershell
node --test windows/tests/*.test.js
./windows/scripts/build.ps1
```

The installer is written to `dist/Phone-as-a-Second-Monitor-Windows-x64-Setup.exe`. Setup requires administrator approval to stage the pinned MIT-licensed VirtualDrivers user-mode driver and register the product's display adapter. The interactive app runs as the signed-in user. A private-network, local-subnet firewall rule allows the phone to connect. The signing identity on the upstream driver catalog belongs to SignPath Foundation. The installer has a separate publisher signature when signed by the distributor.

The host attaches only its own adapter and checks that Windows has extended the desktop before capture. If Windows does not enumerate a monitor, choose **Repair display driver** in the app and approve the Windows prompt to restart its virtual adapter. **Copy display diagnostics** reports whether Windows sees a monitor and an independent path. If Windows shows two duplicated screens, use Settings → System → Display → Extend. Resolution is selected from the driver's advertised modes, including portrait and Fold modes. Refresh targets depend on the monitor, receiver, Wi-Fi and video encoder. The viewer supports WebRTC video and encrypted keyboard control, with a JPEG fallback. Password fields require a WebRTC data channel. Disconnecting releases the display, keyboard lease and any active drag.

## Billing and distribution

The 20-minute trial begins on first launch. The website edition uses the existing MCODE production license endpoint, Stripe Checkout and recovery codes. The PC protects its saved license with Windows DPAPI through Electron safeStorage. Never commit a recovery code, certificate or Stripe credential. Uninstall preserves the trial start and license in the Windows profile.

The Windows workflow checks the client/host protocol, builds the native helper and installer, verifies the upstream catalog, tests WebRTC video and the input data channel between two browsers, then exercises installation, native display capture and removal on a Windows runner. Before public release, test the installer with standard Windows security settings on consumer Windows hardware, pair Android and iOS, check moving a window and typing into the extended display, and sign the website installer with the publisher's Authenticode identity. See the workflow run for actual verification status.

To refresh the Windows test download on its dedicated Firebase preview channel:

```sh
python windows/scripts/stage-preview.py
firebase hosting:channel:deploy windows-x64 --project phone-as-monitor-mcode --config firebase.windows-preview.json --expires 30d --no-authorized-domains
```

The live marketing site is released separately. The test build uses production billing. Testing the display during the demo is free.
