# Phone as a Second Monitor · macOS 1.0

Apple received macOS 1.0 build 11 and Lifetime Display Unlock on 17 December 2026. Both showed Waiting for Review after resubmission. Release is manual. [Build 11 review and export status](../../macosappstore/app-review-1.0-11.md) · [Build 10 review history](../../macosappstore/app-review-1.0-10.md)

## Distribution

| Edition | App identity | Purchase | Artifact |
| --- | --- | --- | --- |
| Mac App Store | `com.mcode.phoneasmonitor` | StoreKit 2 non-consumable, free app download. Base price in Croatia €14.99. | [Signed universal installer](<../../macosappstore/archives/release-1.0-11/StoreExport/Phone as a Second Monitor.pkg>) |
| Website | `com.mcode.phoneasmonitor.direct` | Stripe one-time €6.99 checkout inside the app with a browser alternative. License service, signed webhooks and recovery code. | [Notarized universal download](https://phone-as-monitor-mcode.web.app/downloads/Phone-as-a-Second-Monitor-1.0.zip) |

Both editions run on macOS 13 or later. The public website and download are available on the dedicated Firebase project. The first launch of each release edition starts a 20-minute demo, stored in the local user’s Mac Keychain. The Mac and mobile viewer display the remaining time. Quitting, sleeping or disconnecting uses the same original deadline. At expiry the Mac releases the virtual display and opens the purchase screen. Paid customers keep access. The website edition now offers a live one-time €6.99 purchase. Open the Mac app from the menu bar to start checkout with its license reference.

## App Store Connect history for build 5

- [App 6838760851](https://appstoreconnect.apple.com/apps/6838760851/distribution/macos/version/inflight), version 1.0, manual release, Prepare for Submission.
- [Lifetime Display Unlock](https://appstoreconnect.apple.com/apps/6838760851/distribution/iaps/6838761978), non-consumable `com.mcode.phoneasmonitor.lifetime`, Croatia base €14.99. Other storefront prices follow Apple's local matrix.
- App, store copy, IAP and artwork use English. Product page, support and privacy use the project's public HTTPS site. Private App Review contact information is saved in the draft.
- [Store copy](../../macosappstore/store-listing.json), [artwork](../../macosappstore/screenshots), [verified package details](verified-package.json). Build 5 was signed, uploaded and selected for version 1.0. The notarized website ZIP was downloaded from Firebase and compared to the local package. All three local StoreKit and demo tests passed on this revision.
- App Store Connect lists build 5 in version 1.0, the non-consumable in the macOS review draft, the published Data Not Collected label, and both China mainland feature declarations as Active. The latest readiness check identified only missing export compliance for bundled standard WebRTC encryption and the selected French storefront.
- The local StoreKit test exercises price, purchase, relaunch, restore, active display and refund. The captured UI comes from the English macOS app and the phone viewer using local test content.

## App Review considerations

`Sources/VirtualMonitor.m` creates the extended desktop with undocumented CoreGraphics virtual display classes. App Review guideline 2.5.1 requires public APIs. Signing, notarization and successful StoreKit tests do not resolve this. The publisher plans to seek review with this implementation disclosed. [App Review guidelines](https://developer.apple.com/app-store/review/guidelines/#software-requirements)

For non-subscription timed trials, Apple describes a tier-zero non-consumable named “XX-day Trial” in guideline 3.1.1. The requested 20-minute first-launch demo uses a local Keychain deadline and the existing paid lifetime IAP. Review may request a change to the trial mechanism.

Check final sandboxed behavior with a physical Mac paired separately to Android and iPhone, including secure text entry. Confirm export classification for bundled WebRTC DTLS/SRTP and any storefront-specific filings. The Apple privacy draft describes only the Store edition. The website privacy policy also covers Stripe and Firebase.

## Rebuild

Run the commands in this guide from the `macos/` directory.

`./build.sh --store` prepares the checksum-verified framework and archives the Store edition. `STORE_SIGNING_IDENTITY` can select an installed certificate. Use `xcodebuild -exportArchive -archivePath build/PhoneAsMonitor-1.0.xcarchive -exportPath build/StoreFullscreenExport -exportOptionsPlist ../macosappstore/ExportOptions.plist -allowProvisioningUpdates` to export locally. The Store configuration does not compile the direct checkout.

For the direct edition use [build-direct.sh](build-direct.sh) after the dependency has been prepared. Notarization uses the Developer ID channel. The stapled archive was tested using `xcrun stapler validate` and `spctl --assess --type execute`. Both arm64 and x86_64 are present. The published ZIP has been downloaded again and compared to the signed local artifact.

## Direct purchase service

### Run the full sandbox flow on this Mac

Open [Start Sandbox.command](<Start Sandbox.command>). It launches the dedicated Stripe listener and a local Firestore emulator, waits for both services, then opens **Phone as a Second Monitor Sandbox**. The test app has its own bundle ID, onboarding preferences, demo clock and license record. The Mac needs internet access for Stripe. The phone and Mac use the same Wi-Fi for the display.

1. Follow **Prepare your Mac**, grant screen recording when macOS asks, then scan the QR code and approve the connection on the Mac. Accessibility enables touch control. Finish the three-step setup.
2. Choose **Purchase or restore…** during the 20-minute demo, or let the demo expire to see the paywall. Select **Unlock for life · €6.99**. In Stripe's sandbox checkout use card **4242 4242 4242 4242**, any future expiry and any three-digit CVC. A test email and name are sufficient. **Open in browser** opens the same checkout.
3. After Stripe confirms payment, return to the Mac. **Lifetime access active** confirms that the license service received the payment event. **Check purchase** refreshes it immediately. Copy the recovery code to test restoring the purchase.
4. Choose **Start a new test run…** in the sandbox app's menu bar menu to replay onboarding with a new demo and license. macOS retains any permissions already granted. Use **Restore with a recovery code** to verify the previous test purchase.

The launcher uses a local background service for the current login. To stop it and save the emulator data, run `"./Release/Start Sandbox.command" --stop` from the `macos/` directory. Open the launcher to resume. Sandbox checkout requires the `phone-as-monitor` Stripe CLI profile, Node.js, Firebase CLI and Java 21. Rebuild the test app after native code changes with `./build.sh --sandbox`.

The native sandbox check exercised first-run setup state and the 20-minute timer using an isolated QA license. A Brave checkout with a Stripe test card sent a real sandbox webhook to the local service. The Mac client automatically unlocked, retained access on relaunch and restored the purchase by recovery code.

The dedicated **PhoneAsASecondMonitor** Stripe business owns the website edition's test catalog. Its sandbox ID is `acct_1UfbXiL5k4uog4rZ`. The lifetime product contains one EUR 6.99 item with an inclusive price. The sandbox Payment Link preserves the English confirmation and purchase metadata from MCODE. A hosted checkout in Brave returned that confirmation. Stripe reported a completed EUR 14.99 test payment with the expected license reference. The old MCODE test link, price and product are archived. The historical test purchase remains in that account. A live catalog and app webhook were absent from MCODE at migration time.

Run `python3 Release/configure-stripe.py test` with the Stripe CLI profile `phone-as-monitor` to verify or recover the catalog. The migration used Stripe CLI 1.55.15. The script saves the public identifiers in `build/stripe-test.json`. For a local Firebase Functions emulator, copy the catalog's `id` and `url` into `DISPLAY_PAYMENT_LINK_ID` and `DISPLAY_PAYMENT_LINK_URL` in `Billing/.env.local`. The emulator override is excluded from deployment. A locally signed replay of the paid sandbox session granted the matching license in the Firestore emulator.

Firebase Hosting and the Firestore Native database (eur3) run on `phone-as-monitor-mcode`, linked to the **Firebase Payment** billing account. Hosting routes `/api/license` and `/api/stripe` to the live license and fulfillment functions in europe-west1. The deployed Firestore rules deny direct client access.

The app generates a random recovery code, stores it in Keychain and sends it to the HTTPS license endpoint. Checkout receives only its hash. The server verifies Stripe's raw signed webhook, checks the payment link, purchase mode and payment state, and updates the Firestore license transactionally. The checkout confirmation page alone cannot activate a license. The emulator suite in `Billing/test/fulfillment.cjs` covers unpaid and unrelated events, invalid signatures, duplicate deliveries, disputes and out-of-order refunds. [Stripe fulfillment guide](https://docs.stripe.com/checkout/fulfillment)

The **PhoneAsASecondMonitor** live account `acct_1UfbXTLi6pc9s64S` has charges and payouts enabled. The one-time EUR 6.99 price `price_1UhOHULi6pc9s64SxiQE7jkT` belongs to product `prod_Vh1lqvD1XGm8h6`. The app adds the license reference to Payment Link `plink_1UhOHXLi6pc9s64SwM3cWnIE` at request time. Use the app to start checkout. On 25 November 2026 the public license route and English Stripe-hosted checkout were verified in Brave without submitting a payment. Stripe delivered a signed product event to both production handlers with HTTP 200. Sandbox coverage includes a completed checkout, license activation and an emailed fiscal invoice. The live Payment Link has automatic tax disabled. At launch the live Stripe account reported zero active tax registrations; positive-tax purchases require fiscal review.

To recheck the catalog, use `python3 Release/configure-stripe.py live --account-id acct_1UfbXTLi6pc9s64S` with the `phone-as-monitor-live` CLI profile. Use `python3 Release/configure-invoice-webhook.py live --service license` to verify the license destination and its Secret Manager entry. The license project uses `DISPLAY_PAYMENT_LINK_ID`, `DISPLAY_PAYMENT_LINK_URL` and the `DISPLAY_WEBHOOK_SECRET` secret. The `phone-as-monitor` profile remains authorized for the dedicated sandbox.

### English MCODE invoices for Stripe purchases

MCODE receives signed Stripe events for the website edition in project `mcode-b785d`. The Checkout Session identifies the buyer and the purchased Payment Link. The successful charge supplies the actual payment method. Both events join on the PaymentIntent. MCODE issues one English B2C invoice under its existing numbering sequence and archives the PDF. Once the fiscal authority returns a confirmed JIR, MCODE emails the archived PDF to the original checkout address. The Mac can already be closed. Apple's storefront handles its own receipts.

The test destination is `phoneMonitorInvoiceTest` and uses the demo certificate and test counter even while the main MCODE tool is in production. Set `PHONE_MONITOR_TEST_RECIPIENTS` to the comma-separated list of consenting test mailboxes. All test invoices and email subjects are marked TEST. The scheduler `retryPhoneMonitorInvoices` retries pending work. In MCODE Firestore, `phoneMonitorInvoices/test_<pi_id>` or `live_<pi_id>` shows the invoice number and SMTP status. For **delivery-review**, verify the recorded Message-ID in the mail provider before resending. **review** covers fiscal errors and purchases outside the supported EUR consumer, VAT-exempt flow. An unmatched paid event has status **waiting**. Redeliver the corresponding missing Stripe event to the same destination. Refund corrections use MCODE's existing credit-note workflow.

The live MCODE invoice receiver uses the same live Payment Link ID in `PHONE_MONITOR_LIVE_LINK`. Verify its registration with `python3 Release/configure-invoice-webhook.py live`. The deployed `phoneMonitorInvoiceLive` function and the existing `retryPhoneMonitorInvoices` worker use the private fiscal archive and MCODE mail service. Signing secrets are held separately in Google Secret Manager for sandbox and production. Refunds and tax exceptions follow the review workflows above.

On 25 November 2026, a €14.99 Stripe sandbox purchase from the Mac app's payment link produced demo invoice **4/PJ1/1**. The MCODE test fiscal service returned a JIR. The private archive contains the one-page English PDF, and the MCODE mail server accepted the message at 11:08 Europe/Zagreb. No funds moved. The Firestore emulator tests separately cover duplicate and out-of-order events, waiting for the JIR, and an uncertain SMTP response.

### Replace a lost website license

Open [Recover License.command](<Recover License.command>) on the support Mac. It starts in **sandbox** and uses the private Stripe CLI profile and local Firestore emulator. The tool runs in a private Terminal window. Choose a pre-addressed Apple Mail draft or copy the supplied message into your email client. The operator reviews and sends each message. The support utility is outside the website, the Mac app and the public functions.

1. Ask for the **email used at checkout** and, if available, the **Stripe receipt number** or approximate purchase date. Enter the email in the tool and select the matching payment. For a receipt number, find the payment in the Stripe Dashboard and paste its `pi_` ID into the tool. A name can help narrow a search. Use the original Checkout address for verification and delivery. [Stripe Dashboard search](https://docs.stripe.com/dashboard/search)
2. Choose **Prepare mailbox verification**. Compose a **new message** addressed to the exact original checkout email displayed by the tool. Send the supplied verification text. The current license remains active. A new challenge replaces the previous one and expires after 30 minutes or five incorrect replies.
3. When the purchaser returns the verification code, reopen the tool for the same payment. Choose **Issue replacement after a verified reply** and enter the code. The tool checks the payment again and prepares the replacement message for the same checkout address. The purchaser pastes the new code into **Restore with a recovery code**. If the purchaser has lost access to the original mailbox, escalate the case for separate ownership verification. This tool only issues to the original address.

Eligibility follows the lifetime product ID recorded in the release catalog and a successful captured charge with a remaining paid balance. Prices or payment links can change over time. Fully refunded payments and unresolved or lost disputes are blocked. A payment with a partial refund stays eligible for its existing lifetime entitlement. Rotation affects the grant for this payment and preserves other purchases. Previously unlocked Macs can use their existing offline cache for up to seven days. Firestore keeps the verification hash and replacement audit, including the payment relationship and issuance time. The support tool stores no plaintext license, verification code, buyer name or email in Firestore.

For live recovery, use a support operator’s Google Application Default Credentials with Firestore access to `phone-as-monitor-mcode` and read access to the live Stripe catalog, payments, disputes and Checkout Sessions. Run `"./Release/Recover License.command" --live` from the `macos/` directory. Mac App Store customers use Apple’s **Restore Purchases**.

## Website and screenshots

[Public site](https://phone-as-monitor-mcode.web.app/) · [Support](https://phone-as-monitor-mcode.web.app/support.html) · [Privacy](https://phone-as-monitor-mcode.web.app/privacy.html) · [Design sources](../../promoweb/DESIGN.md)

Run `python3 ../macosappstore/render-store.py` from the `macos/` directory to reproduce the three English Mac App Store screenshots. The renderer uses Pillow, the site's bundled DM Sans font and the existing product captures. All three PNGs are opaque sRGB at 2560 × 1600. The Mac and phone pairing screens show the same inactive fixture code. Safari confirmed the English (U.S.) draft gallery displays the workspace, pairing and touch images in that order.

`node ../promoweb/render-promo.cjs --site-only` rebuilds the website social preview and checks six viewport widths using Chrome and Playwright.
