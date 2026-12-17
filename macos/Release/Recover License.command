#!/bin/zsh
set -eu
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
cd "${0:A:h}"
if (( $# == 0 )); then "./Start Sandbox.command" --prepare; fi
exec node license-recovery.cjs "$@"
