#!/bin/zsh
set -eu
exec "${0:A:h}/../macos/build.sh" --store
