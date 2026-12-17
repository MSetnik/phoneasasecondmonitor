#!/bin/zsh
set -eu
cd "${0:A:h}/.."
frameworks="$PWD/build/Galaxy Display.app/Contents/Frameworks"
test_bundle="$PWD/build/MotionHost.app/Contents"
mkdir -p "$test_bundle/MacOS" "$test_bundle/Resources"
cp Resources/{viewer.html,video.js,controls.js,menu.js,awake.mp4,display.webmanifest,display-icon.png} "$test_bundle/Resources/"
cat > "$test_bundle/Info.plist" <<'PLIST'
<plist version="1.0"><dict><key>CFBundleExecutable</key><string>MotionHost</string><key>CFBundleIdentifier</key><string>test.galaxydisplay.motion</string><key>CFBundlePackageType</key><string>APPL</string></dict></plist>
PLIST
xcrun clang -fobjc-arc -c Sources/VirtualMonitor.m -o build/MotionMonitor.o
xcrun swiftc -swift-version 5 -module-cache-path build/cache -F "$frameworks" -Xlinker -rpath -Xlinker "$frameworks" -import-objc-header Sources/VirtualMonitor.h Sources/{Capture,VideoPeer,Session,LocalServer,TouchInput,KeyboardInput,DesktopControls}.swift Tests/MotionHost.swift build/MotionMonitor.o -o "$test_bundle/MacOS/MotionHost"
node Tests/MotionCheck.cjs
node Tests/IdleCheck.cjs
node Tests/CursorCheck.cjs
node Tests/LatencyCheck.cjs
