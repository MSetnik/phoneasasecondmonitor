#!/bin/zsh
set -eu
cd "${0:A:h}/.."
frameworks="$PWD/build/Galaxy Display.app/Contents/Frameworks"
bundle="$PWD/build/MenuBarCheck.app/Contents"
mkdir -p "$bundle/MacOS" "$bundle/Resources" build/cache
cp Resources/{viewer.html,video.js,controls.js,menu.js,awake.mp4,display.webmanifest,display-icon.png} "$bundle/Resources/"
cp Resources/Info.plist "$bundle/Info.plist"
/usr/libexec/PlistBuddy -c 'Set :CFBundleIdentifier test.galaxydisplay.menubar' "$bundle/Info.plist"
/usr/libexec/PlistBuddy -c 'Set :CFBundleExecutable MenuBarCheck' "$bundle/Info.plist"
/usr/libexec/PlistBuddy -c 'Set :CFBundleName Galaxy Display UI Test' "$bundle/Info.plist"
xcrun clang -fobjc-arc -c Sources/VirtualMonitor.m -o build/MenuBarMonitor.o
sources=(Sources/*.swift)
xcrun swiftc -swift-version 5 -module-cache-path build/cache -F "$frameworks" -Xlinker -rpath -Xlinker "$frameworks" -import-objc-header Sources/VirtualMonitor.h \
  "${(@)sources:#Sources/GalaxyDisplayMain.swift}" Tests/MenuBarCheck.swift build/MenuBarMonitor.o -o "$bundle/MacOS/MenuBarCheck"
"$bundle/MacOS/MenuBarCheck"
"$bundle/MacOS/MenuBarCheck" --returning
