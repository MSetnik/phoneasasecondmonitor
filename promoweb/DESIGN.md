# Phone as a Second Monitor

The download page serves Mac owners who already have a spare iPhone or Android. Visitors see their two devices doing different work, try moving a window between them, and download a 20-minute demo. The first Mac launch starts the timer. Sharing stops at expiry. The website edition offers a €6.99 lifetime unlock inside the Mac app. The minimum host version is macOS 13.

## Website direction

The user chose MacMonitor as the visual reference. Inspection at 1440 × 900 and 390 × 900 showed a near-black canvas, pill-shaped floating navigation, a large centered two-line headline, soft spectral type, a light primary action, and a switchable product preview. Our page uses these layout and hierarchy decisions with an original mountain shoot and our own product content. The two screens show different windows. The desktop and mobile treatments keep the Mac download visible before the device image. [MacMonitor](https://macmonitor.app/)

promoweb/public/style.css owns the color and type tokens. DM Sans is self-hosted and used for headings and controls. A white button leads to the Mac download. Secondary text, borders and the violet accent are shared by the home, support and privacy pages. A cool-to-apricot headline picks up the light in the mountains on the laptop.

## Assets

The hero illustration is an original studio product photograph generated with the built-in ImageGen tool. The composition brief places a Mac editing an evening mountain photograph to the left of an unfolded phone displaying a six-photo contact sheet on a seamless black desk. WebP files at 1983 and 800 pixels wide are in promoweb/public/assets/alpine-workspace.webp and promoweb/public/assets/alpine-workspace-800.webp. promoweb/public/assets/alpine-desktop.webp is the mountain photograph cropped from the Mac screen for the desktop example.

The Setup panel uses the active-free-demo screenshot in macosappstore/screenshots, cropped to the real Mac app window with its 20:00 timer. Pairing shows the native example QR screen. Both devices in Desktop and the landscape 16:9 phone in Touch share the alpine photograph and a macOS-style menu bar. The Touch preview layers the viewer’s quick controls over the desktop. The hardware image and movable shot list are illustrative. Native app captures preserve the interface users can expect after downloading.

<details>
<summary>Final ImageGen production prompt</summary>

Use case: product-mockup. Original ultra-wide, cinematic 2.5:1 landscape product photograph to illustrate a Mac extending its desktop onto an unfolded Android phone, for a premium black macOS software landing page. Photograph a real-looking 14-inch space gray MacBook Pro front-on with slight perspective, lid open and keyboard visible, sitting to the left of a separate fully opened book-shaped black Galaxy Fold phone propped in landscape to its right on the same flat surface. The unfolded phone is approx HALF the laptop display height, 38 percent its display width. Very dark charcoal seamless studio background fading into pure black at all four edges; understated reflected silver on the desk and hardware. Devices almost touch, both thin bezels and both physically grounded. Composition: centered, complete pair of devices within the middle 85 percent width, minimal dead space above and below; lower camera elevation, perspective natural. The Mac screen shows a real-looking dark photo editing workspace with a single big dramatic warm apricot-and-lilac mountain ridgeline photograph from Patagonia in late evening light, a narrow filmstrip at the bottom and a restrained editing sidebar. The phone shows its own separate dark image browser window on the extended desktop with a beautifully organized 3 x 2 contact sheet of SIX DISTINCT smaller mountain photographs in cool teal, warm rock, snowy white, dusk violet lighting, with a subtle small unobtrusive chevron at edge. This difference should read at thumbnail scale. Dark hardware, subtle studio specular reflections; the screens are luminous and screens pop against the black, they do not float. No hands, no captions, no promotional text, no graphic arrows, no additional devices, no cables, no colored neon outlines, no RGB desk, no background room, no typographic artwork. An elegant realistic high-end editorial product still, precise hardware photography rather than illustration.

</details>

## Interaction

When the Desktop preview comes into view, the Notes window glides from the Mac to the phone, rests for three seconds and returns to the Mac. The round trip repeats while the devices are visible. Visitors can pause and resume the loop or use the move button to take manual control. With reduced motion enabled, the button moves the window instantly on request. The segmented buttons also reveal setup, pairing and touch. In the touch preview the edge chevron and the named button both toggle the phone menu. Without JavaScript all four explanations remain visible, with the note on the phone and the viewer menu open.

The download and price remain accessible through native links. Frequently asked questions use native disclosure controls. Keyboard focus is visible and reduced motion disables smooth scrolling and all animations. The public site loads analytics after consent and serves its fonts locally. The site has no simulated timer. The time shown in the setup capture comes from the app.

## Verification

From the repository root, run `npm ci --prefix windows/tests` and `node promoweb/render-promo.cjs --site-only` with Chrome installed. It checks six viewport widths, download metadata, visible actions, document overflow, preview state, keyboard input, JavaScript-free fallbacks, support and privacy navigation, and generates desktop, mobile and social images.

## Phone pairing

The local viewer in macos/Resources/viewer.html carries the official app icon and wordmark above the pairing form. It uses the website’s near-black palette, white primary action and local system fonts to work without internet. The QR link fills the same labeled field as manual entry. Refresh rate and iPhone instructions follow the connection button.
