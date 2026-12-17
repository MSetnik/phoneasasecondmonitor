#!/bin/zsh
set -eu
cd "${0:A:h}"
mkdir -p build/cache
stage="$(mktemp -d "$PWD/build/.galaxydisplay.XXXXXX")"
trap 'rm -rf "$stage"' EXIT
bundle="Galaxy Display.app"
store=false
sandbox=false
case "${1:-}" in
    --prepare-deps) ;;
    --store) store=true; bundle="Phone as a Second Monitor.app";;
    --sandbox) sandbox=true; bundle="Phone as a Second Monitor Sandbox.app";;
    "") ;;
    *) print -u2 "Usage: ./build.sh [--store | --sandbox | --prepare-deps]"; exit 2;;
esac
app="$stage/$bundle/Contents"
mkdir -p "$app/MacOS" "$app/Resources" "$app/Frameworks" build/deps

# Keep the chosen public signing identity across builds on this Mac.
identity="${GALAXY_SIGNING_IDENTITY:-}"
if ! $store && [[ -z "$identity" && -f .signing-identity ]]; then
    identity="$(<.signing-identity)"
    [[ -n "$identity" ]] || { print -u2 'The signing identity is empty.'; exit 1; }
fi
target="$(uname -m)-apple-macos13.0"
archive="$PWD/build/deps/WebRTC-M158.zip"
checksum="dd26ba28fb9c8dbc82f4be3085e8d112a4e2a4e654e1786a9977a748c24c4912"
if [[ ! -f "$archive" ]]; then
    curl -fLsS --retry 2 https://github.com/stasel/WebRTC/releases/download/158.0.0/WebRTC-M158.xcframework.zip -o "$stage/webrtc.zip"
    print -r -- "$checksum  $stage/webrtc.zip" | shasum -a 256 -c -
    mv "$stage/webrtc.zip" "$archive"
fi
print -r -- "$checksum  $archive" | shasum -a 256 -c -
unzip -qo "$archive" 'WebRTC.xcframework/macos-x86_64_arm64/WebRTC.framework/*' 'WebRTC.xcframework/LICENSE' -d "$stage"
publish_local() {
    if [[ -d "$2" ]]; then
        xcrun swift -module-cache-path build/cache -e '
            import Darwin
            if renamex_np(CommandLine.arguments[1], CommandLine.arguments[2], UInt32(RENAME_SWAP)) != 0 {
                perror("Unable to replace local build"); exit(1)
            }
        ' "$1" "$2"
    else
        mv "$1" "$2"
    fi
}

if $store || [[ "${1:-}" == --prepare-deps ]]; then
    # Xcode consumes the macOS slice of the checksum-verified framework.
    publish_local "$stage/WebRTC.xcframework" "$PWD/build/deps/WebRTC.xcframework"
    if ! $store; then exit 0; fi
    signing=()
    if [[ -n "${STORE_SIGNING_IDENTITY:-}" ]]; then
        signing=(CODE_SIGN_STYLE=Manual "CODE_SIGN_IDENTITY=$STORE_SIGNING_IDENTITY")
    fi
    version=$(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' ../macosappstore/Info.plist)
    archiveName="PhoneAsMonitor-$version.xcarchive"
    xcodebuild -project PhoneAsMonitor.xcodeproj -scheme PhoneAsMonitor -configuration Release \
        -destination 'generic/platform=macOS' -derivedDataPath build/StoreArchiveData \
        -archivePath "$stage/$archiveName" ONLY_ACTIVE_ARCH=NO "${signing[@]}" archive
    ditto "$stage/$archiveName/Products/Applications/$bundle" "$stage/$bundle"
    codesign --verify --deep --strict "$stage/$bundle"
    publish_local "$stage/$archiveName" "$PWD/build/$archiveName"
else
    mv "$stage/WebRTC.xcframework/macos-x86_64_arm64/WebRTC.framework" "$app/Frameworks/"
    cp "$stage/WebRTC.xcframework/LICENSE" "$app/Resources/WebRTC-LICENSE"
    codesign --force --sign "${identity:--}" "$app/Frameworks/WebRTC.framework"
    xcrun clang -target "$target" -fobjc-arc -O2 -c Sources/VirtualMonitor.m -o "$stage/VirtualMonitor.o"
    flags=()
    executable=GalaxyDisplay
    if $sandbox; then
        flags=(-D DIRECT_BUILD -D STRIPE_SANDBOX)
        executable=PhoneAsMonitor
        cp Release/Direct-Info.plist "$app/Info.plist"
        plutil -replace CFBundleIdentifier -string com.mcode.phoneasmonitor.stripesandbox "$app/Info.plist"
        plutil -replace CFBundleName -string "${bundle:r}" "$app/Info.plist"
        plutil -replace CFBundleDisplayName -string "${bundle:r}" "$app/Info.plist"
        plutil -insert NSAppTransportSecurity -dictionary "$app/Info.plist"
        plutil -insert NSAppTransportSecurity.NSAllowsLocalNetworking -bool YES "$app/Info.plist"
        Release/prepare-resources.sh "$app/Resources"
    else
        cp Resources/Info.plist "$app/"
        cp Resources/{viewer.html,video.js,controls.js,menu.js,awake.mp4,display.webmanifest,display-icon.png} "$app/Resources/"
    fi
    xcrun swiftc "${flags[@]}" -swift-version 5 -target "$target" -module-cache-path build/cache -O -F "$app/Frameworks" -framework WebRTC -Xlinker -rpath -Xlinker @executable_path/../Frameworks -import-objc-header Sources/VirtualMonitor.h Sources/*.swift "$stage/VirtualMonitor.o" -o "$app/MacOS/$executable"
    codesign --force --sign "${identity:--}" "$stage/$bundle"
    codesign --verify --strict "$stage/$bundle"
fi
publish_local "$stage/$bundle" "$PWD/build/$bundle"
if ! $store && [[ -n "${GALAXY_SIGNING_IDENTITY:-}" ]]; then
    print -r -- "$identity" > "$stage/identity"
    mv "$stage/identity" .signing-identity
fi
