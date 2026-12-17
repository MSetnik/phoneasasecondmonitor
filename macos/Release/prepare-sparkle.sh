#!/bin/zsh
set -eu
cd "${0:A:h}/.."
version=2.10.1
archive="build/deps/Sparkle-$version.tar.xz"
destination="build/deps/Sparkle-$version"
mkdir -p "$destination"
if [[ ! -f "$archive" ]]; then
    curl --fail --location --silent --show-error --retry 2 "https://github.com/sparkle-project/Sparkle/releases/download/$version/Sparkle-$version.tar.xz" -o "$archive.part"
    mv "$archive.part" "$archive"
fi
echo "1a856d2a9edb8e628de88121d7be04cf0e2167f8641650b78fca00b14244cf27  $archive" | shasum -a 256 -c -
tar -xf "$archive" -C "$destination" ./Sparkle.framework ./bin/generate_keys ./bin/sign_update ./LICENSE
