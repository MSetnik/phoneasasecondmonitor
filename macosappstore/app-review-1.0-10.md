# Phone as a Second Monitor · macOS 1.0 (10)

On 16 December 2026 Apple rejected build 10 under guidelines 2.3.10 and 5.1.1(iv). The review identified another platform in the description and a button that directed users to grant screen recording access. [Build 11 resubmission](app-review-1.0-11.md)

Apple received the resubmission on 26 November 2026 at 22:15 CET. The submission, macOS 1.0 build 10, and the Lifetime Display Unlock in-app purchase all showed **Waiting for Review**. Submission ID `d01f3159-d999-43a4-9fab-724db19a80d5`. The version uses manual release after approval. [Submission in App Store Connect](https://appstoreconnect.apple.com/apps/6838760851/distribution/reviewsubmissions/details/d01f3159-d999-43a4-9fab-724db19a80d5)

## App Review correspondence

Apple flagged the incoming-server entitlement on build 5 under guideline 2.4.5. The reply posted on 26 November at 21:29 CET explains how to start the TCP listener and connect from a phone. The App Review Information notes and the App Sandbox Information entry both contain reproduction steps or an explanation. The notes also disclose the undocumented CoreGraphics virtual display API. The submission contains the macOS app and its Lifetime Display Unlock in-app purchase. [Review thread](https://appstoreconnect.apple.com/apps/6838760851/distribution/reviewsubmissions/details/d01f3159-d999-43a4-9fab-724db19a80d5)

## Encryption information for the publisher

| Field | Verified product details |
| --- | --- |
| Product | Phone as a Second Monitor, macOS 1.0 build 10, bundle ID `com.mcode.phoneasmonitor`, Apple app ID 6838760851 |
| Purpose | Creates a second desktop on the Mac and streams it to the browser of a phone on the same trusted local network. The user approves pairing on the Mac. |
| Network traffic | The Mac accepts an incoming TCP connection for the local HTTP viewer, pairing and signaling. JPEG fallback frames use this local HTTP connection. The WebRTC path uses DTLS-SRTP for media and DTLS for data channels. The app configures no external STUN or TURN servers. |
| Encryption implementation | The macOS binary embeds WebRTC M158, released as stasel/WebRTC 158.0.0. The framework contains BoringSSL. The app initializes the WebRTC SSL implementation and instantiates a peer connection. Both CPU variants of the framework have the same Mach-O UUIDs as build 5. The app also uses CryptoKit SHA-256 to identify previously paired browsers for touch preferences. |
| App Store Connect answers for build 10 | Standard encryption algorithms in addition to encryption supplied by Apple's operating system. Apple accepted the answer “No” to distribution in France after its storefront exclusion. |

The publisher authorized removing France from App Store distribution. Apple's confirmation identified France as the affected storefront. After reloading availability, App Store Connect showed 174 territories available on app release and France as the sole unavailable territory. [App availability](https://appstoreconnect.apple.com/apps/6838760851/distribution/pricing/availability)

If distribution in France is requested later, review Apple's requirements for this bundled encryption implementation before enabling the territory. [Apple’s documentation by encryption type and storefront](https://developer.apple.com/help/app-store-connect/reference/app-information/export-compliance-documentation-for-encryption/)

## Build verification

The signed archive includes arm64 and x86_64. Its viewer, control and video resources match the release sources. The bundle contains WebRTC and enables App Sandbox, incoming connections and outgoing connections. Xcode uploaded the archive successfully. Its StoreKit and sandboxed pairing tests passed, with three tests executed and zero failures. The archive and Xcode test results are in the local `macosappstore/archives/release-1.0-10/` directory.
