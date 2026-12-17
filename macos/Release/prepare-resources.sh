#!/bin/zsh
set -eu
cd "${0:A:h}/.."
resources="$1"
stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT
mkdir -p "$resources"
cp Release/PrivacyInfo.xcprivacy "$resources/"
cp Resources/{viewer.html,video.js,controls.js,menu.js,awake.mp4,display.webmanifest,display-icon.png} "$resources/"
mkdir -p "$stage/AppIcon.iconset"
for points in 16 32 128 256 512; do
    for scale in 1 2; do
        suffix=""; [[ "$scale" == 2 ]] && suffix="@2x"
        sips -s format png -z "$((points * scale))" "$((points * scale))" ../promoweb/brand/assets/app-icon-1024.png --out "$stage/AppIcon.iconset/icon_${points}x${points}${suffix}.png" >/dev/null
    done
done
iconutil -c icns -o "$resources/AppIcon.icns" "$stage/AppIcon.iconset"
sips -s format png -z 180 180 ../promoweb/brand/assets/app-icon-1024.png --out "$resources/display-icon.png" >/dev/null

if [[ -n "${PASM_SPARKLE_DIR:-}" ]]; then
    framework="$TARGET_BUILD_DIR/$FRAMEWORKS_FOLDER_PATH/Sparkle.framework"
    mkdir -p "${framework:h}"
    ditto "$PASM_SPARKLE_DIR/Sparkle.framework" "$framework"
    cp "$PASM_SPARKLE_DIR/LICENSE" "$resources/Sparkle-LICENSE"
    codesign --force --sign "$EXPANDED_CODE_SIGN_IDENTITY" "$framework"
fi
