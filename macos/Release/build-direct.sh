#!/bin/zsh
set -euo pipefail
cd "${0:A:h}/.."

release="Phone as a Second Monitor"
version=$(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' Release/Direct-Info.plist)
if [[ "${1:-}" == "--resume-notarization" ]]; then
    archive="${2:?Pass the existing Developer ID archive.}"
    archive="${archive:A}"
    stage="${archive:h}"
else
    if [[ ! -d build/deps/WebRTC.xcframework ]]; then
        ./build.sh --prepare-deps
    fi
    ./Release/prepare-sparkle.sh
    sparkle="$PWD/build/deps/Sparkle-2.10.1"
    opts=()
    if [[ -n "${STORE_SIGNING_IDENTITY:-}" ]]; then
        opts=(CODE_SIGN_STYLE=Manual "CODE_SIGN_IDENTITY=$STORE_SIGNING_IDENTITY")
    fi
    stage=$(mktemp -d "$PWD/build/direct-release.XXXXXX")
    archive="$stage/Direct.xcarchive"
    xcodebuild -project PhoneAsMonitor.xcodeproj -scheme PhoneAsMonitor -configuration Release \
        -destination 'generic/platform=macOS' -derivedDataPath build/DirectData \
        -archivePath "$archive" 'SWIFT_ACTIVE_COMPILATION_CONDITIONS=DIRECT_BUILD WEBSITE_UPDATES' \
        "PASM_SPARKLE_DIR=$sparkle" 'FRAMEWORK_SEARCH_PATHS=$(inherited) "$(SRCROOT)/build/deps/WebRTC.xcframework/macos-x86_64_arm64" "$(PASM_SPARKLE_DIR)"' \
        'OTHER_LDFLAGS=$(inherited) -framework Sparkle'  \
        PRODUCT_BUNDLE_IDENTIFIER=com.mcode.phoneasmonitor.direct INFOPLIST_FILE=Release/Direct-Info.plist \
        CODE_SIGN_ENTITLEMENTS= ONLY_ACTIVE_ARCH=NO "${opts[@]}" archive
    xcodebuild -exportArchive -archivePath "$archive" -exportOptionsPlist Release/Direct-Export.plist \
        -exportPath "$stage/Export" -allowProvisioningUpdates
    if [[ "${1:-}" != "--notarize" ]]; then
        print "Developer ID export: $stage/Export"
        print "Pass --notarize to send the Developer ID archive for notarization and package it for the site."
        exit 0
    fi
    xcodebuild -exportArchive -archivePath "$archive" -exportOptionsPlist Release/Direct-Notarize.plist \
        -exportPath "$stage/Notary" -allowProvisioningUpdates
fi

# Apple's service can accept the upload before the notarization ticket is ready.
log="$stage/notarization-status.log"
for attempt in {1..120}; do
    if xcodebuild -exportNotarizedApp -archivePath "$archive" -exportPath "$stage/Notarized" -allowProvisioningUpdates > "$log" 2>&1; then
        break
    fi
    if ! grep -Fq 'is processing and not ready for distribution' "$log" || [[ "$attempt" == 120 ]]; then
        cat "$log" >&2
        print -u2 "Resume with --resume-notarization and this archive: $archive"
        exit 1
    fi
    sleep 15
done
app="$stage/Notarized/$release.app"
xcrun stapler validate "$app"
codesign --verify --deep --strict "$app"
spctl --assess --type execute "$app"
zipfile="Phone-as-a-Second-Monitor-$version.zip"
ditto -c -k --sequesterRsrc --keepParent "$app" "$stage/$zipfile"
mkdir -p ../promoweb/public/downloads
mv "$stage/$zipfile" "../promoweb/public/downloads/$zipfile"
shasum -a 256 "../promoweb/public/downloads/$zipfile"
