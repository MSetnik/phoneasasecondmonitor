#!/bin/zsh
set -eu
umask 077
cd "${0:A:h}/.."
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
app="$PWD/build/Phone as a Second Monitor Sandbox.app"
state="$PWD/build/stripe-sandbox"
health="http://127.0.0.1:18651/health"
label="com.mcode.phoneasmonitor.stripesandbox.service"
domain="gui/$UID"
ready() {
    curl -fsS --max-time 2 "$health" 2>/dev/null | node -e 'let s="";process.stdin.on("data",x=>s+=x);process.stdin.on("end",()=>{try{const h=JSON.parse(s);process.exit(h.service==="phone-monitor-sandbox" && h.account==="acct_1UfbXiL5k4uog4rZ" && h.ready===true ? 0 : 1)}catch{process.exit(1)}})'
}
if [[ "${1:-}" == "--stop" ]]; then
    if ! ready; then print "The sandbox is offline."; exit 0; fi
    # End our Node host so Firebase can export licenses before shutting down.
    pid=$(/usr/sbin/lsof -nP -iTCP:18651 -sTCP:LISTEN -t)
    commandLine="$(ps -p "$pid" -o command=)"
    cwdRecord=$(/usr/sbin/lsof -a -p "$pid" -d cwd -Fn)
    if [[ "$commandLine" != *" ../../Release/stripe-sandbox.cjs" || "${cwdRecord##*$'\n'}" != "n$state" ]]; then
        print -u2 "Unexpected process on the sandbox port."; exit 1
    fi
    kill -TERM "$pid"
    for attempt in {1..40}; do
        jobState=$(launchctl print "$domain/$label" 2>/dev/null | awk '$1 == "state" && $2 == "=" { print $3; exit }')
        if [[ "$jobState" == not || -z "$jobState" ]] && ! /usr/sbin/lsof -nP -iTCP:18652 -sTCP:LISTEN -t >/dev/null && [[ -f "$state/data/firebase-export-metadata.json" ]]; then
            print "Sandbox stopped. Test licenses saved."; exit 0
        fi
        sleep 1
    done
    print -u2 "Check $state/service.log for the Firestore export status."
    exit 1
fi
if [[ "${1:-}" != "--service" ]]; then
    if ! ready; then
        mkdir -p "$state"
        if ! launchctl print "$domain/$label" >/dev/null 2>&1; then
            python3 - "$state" "$label" "${0:A}" <<'PY'
from pathlib import Path
import plistlib
import sys
state, label, script = sys.argv[1:]
log = str(Path(state) / "service.log")
with (Path(state) / "service.plist").open("wb") as f:
    plistlib.dump(dict(Label=label, ProgramArguments=["/bin/zsh", script, "--service"],
                       RunAtLoad=False, KeepAlive=False, StandardOutPath=log, StandardErrorPath=log), f)
PY
            launchctl bootstrap "$domain" "$state/service.plist" || launchctl print "$domain/$label" >/dev/null
        fi
        launchctl kickstart "$domain/$label"
        print "Connecting the local license service to the Stripe sandbox…"
        for attempt in {1..100}; do
            if ready; then break; fi
            sleep 1
        done
        if ! ready; then
            print -u2 "Could not start the local service. See $state/service.log and run this launcher again."
            exit 1
        fi
    fi
    if [[ "${1:-}" != "--prepare" ]]; then
        if [[ ! -d "$app" ]]; then ./build.sh --sandbox; fi
        open "$app"
    fi
    exit 0
fi
mkdir -p "$state"
export GCLOUD_PROJECT=demo-phone-monitor-sandbox
export JAVA_HOME="$(/usr/libexec/java_home -v 21)"
export PATH="$JAVA_HOME/bin:$PATH"
config="$state/firebase.json"
cp Billing/firestore.rules "$state/firestore.rules"
cat > "$config" <<'JSON'
{"firestore":{"rules":"firestore.rules"},"emulators":{"ui":{"enabled":false},"firestore":{"host":"127.0.0.1","port":18652,"websocketPort":18655},"hub":{"host":"127.0.0.1","port":18653},"logging":{"host":"127.0.0.1","port":18654}}}
JSON
restore=()
if [[ -f "$state/data/firebase-export-metadata.json" ]]; then restore=(--import "$state/data"); fi
cd "$state"
exec firebase emulators:exec --project "$GCLOUD_PROJECT" --config "$config" --only firestore \
    "${restore[@]}" --export-on-exit "$state/data" 'node ../../Release/stripe-sandbox.cjs'
