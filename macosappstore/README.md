# Mac App Store edition

From the repository root, run `./macosappstore/build.sh` to prepare WebRTC and create the local Store archive in `macos/build/`. For development in Xcode, run `./macos/build.sh --prepare-deps`, then open [PhoneAsMonitor.xcworkspace](PhoneAsMonitor.xcworkspace). Choose the PhoneAsMonitor scheme to run the app or its StoreKit tests.

The workspace uses the [shared Mac project](../macos/PhoneAsMonitor.xcodeproj). This directory holds the Store bundle metadata, entitlements, StoreKit catalog, export options, tests, screenshots and review material. The [release guide](../macos/Release/README.md) documents signing and export.
