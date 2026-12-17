# Phone as a Second Monitor · macOS 1.0 (11)

Apple received the [resubmission](https://appstoreconnect.apple.com/apps/6838760851/distribution/reviewsubmissions/details/d01f3159-d999-43a4-9fab-724db19a80d5) on 17 December 2026 at 09:30 CET. Both the [Mac app](https://appstoreconnect.apple.com/apps/6838760851/testflight/macos/fbc755c9-3ae4-45ed-abe4-e5ffa3968382/metadata) and [Lifetime Display Unlock](https://appstoreconnect.apple.com/apps/6838760851/distribution/iaps/6838761978) showed **Waiting for Review**. The version uses manual release after approval.

## Changes since [build 10](app-review-1.0-10.md)

- **2.3.10**. The [English description and review notes](store-listing.json), [workspace screenshot](screenshots/store-01-workspace.png), setup guide and purchase screen now describe connecting a phone through its browser. The [pairing screenshot](screenshots/store-02-pair.png) also omits the old local network permission tip.
- **5.1.1(iv)**. The setup guide explains why it needs the extra display and that it does not capture audio. Its only action before the macOS request is Continue. If the user declines, sharing stays off. They can skip setup or review access in System Settings. Purchase or restore remains available from the menu bar.

The reply to Apple at 09:28 CET addressed both guidelines and included the [setup screen](screenshots/mac-screen-request.png) and [purchase screen](screenshots/iap-unlock.png) from build 11. The separate review screenshot on the in-app purchase record was read-only and still showed the earlier wording. The current screenshot is attached to the review message.

## Verification

The signed local archive and exported package include arm64 and x86_64. App Sandbox and both network entitlements remain enabled. The WebRTC framework UUIDs match build 10 on both architectures. The encryption answers remain standard algorithms in addition to those provided by the operating system and no distribution in France. App Store Connect showed 174 available territories and France as the sole exclusion.

Four hosted Xcode tests passed, including StoreKit purchase, restore and refund, demo timing and persistence, local pairing and the new screen permission test. The test simulated denial and a later permission change using injected checks. It did not reset the Mac’s privacy permissions. The archive, export and test results are under `archives/release-1.0-11/`.
