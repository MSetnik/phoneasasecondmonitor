"""Configure a Stripe invoice or license destination and store its secret in the receiving project."""
import argparse
import json
from pathlib import Path
import subprocess

parser = argparse.ArgumentParser()
parser.add_argument("mode", choices=["test", "live"])
parser.add_argument("--service", choices=["invoice", "license"], default="invoice")
args = parser.parse_args()
mode = args.mode
if args.service == "license" and mode != "live":
    parser.error("Test licenses use the local Stripe listener started by Start Sandbox.command.")
root = Path(__file__).resolve().parents[1]
catalog = json.loads((root / "build" / f"stripe-{mode}.json").read_text())
profile = "phone-as-monitor-live" if mode == "live" else "phone-as-monitor"
test_account = "acct_1UfbXiL5k4uog4rZ"
account = catalog["account"]
if catalog["mode"] != mode or (account == test_account) != (mode == "test") or account == "acct_1QfIJILvaSibRDzm":
    raise SystemExit("Unexpected Stripe catalog.")
program = root / "build/deps/stripe-sandbox-cli"
cli = str(program) if program.exists() else "stripe"
project = "mcode-b785d"
destination = "https://europe-west1-mcode-b785d.cloudfunctions.net/phoneMonitorInvoice" + mode.title()
secret_name = "PHONE_MONITOR_WEBHOOK_" + mode.upper()
events = ["charge.succeeded", "checkout.session.completed", "checkout.session.async_payment_succeeded"]
description = "MCODE English fiscal invoices"
request_key = "phone_monitor_fiscal_" + mode + "_v1"
if args.service == "license":
    project = "phone-as-monitor-mcode"
    destination = "https://phone-as-monitor-mcode.web.app/api/stripe"
    secret_name = "DISPLAY_WEBHOOK_SECRET"
    events = ["checkout.session.completed", "checkout.session.async_payment_succeeded",
              "charge.refunded", "charge.dispute.created", "charge.dispute.closed"]
    description = "Phone as a Second Monitor lifetime licenses"
    request_key = "phone_monitor_license_live_v1"

def stripe(method, path, *fields):
    args = [cli, method, path, "--project-name", profile, "--color", "off", "--confirm"]
    if mode == "live":
        args += ["--live"]
    result = subprocess.run(args + list(fields), capture_output=True, text=True, timeout=60)
    if result.returncode:
        raise SystemExit("Stripe request failed for " + path)
    data = json.loads(result.stdout[result.stdout.index("{"):])
    if "error" in data:
        raise SystemExit("Stripe rejected " + path + ": " + str(data["error"].get("code")))
    return data

def cloud(*args, body=None):
    return subprocess.run(["gcloud", "secrets", *args, "--project", project], input=body,
                          text=True, capture_output=True, timeout=90)

if stripe("get", "/v1/account")["id"] != account:
    raise SystemExit("Wrong Stripe account.")
result = cloud("describe", secret_name, "--format=value(name)")
if result.returncode:
    if "NOT_FOUND" not in result.stderr or cloud("create", secret_name, "--replication-policy=automatic").returncode:
        raise SystemExit("Cannot prepare the Secret Manager entry.")
cursor = []
existing = []
while True:
    batch = stripe("get", "/v1/webhook_endpoints", "-d", "limit=100", *cursor)
    existing.extend(x for x in batch["data"] if x["url"] == destination)
    if not batch["has_more"]:
        break
    cursor = ["-d", "starting_after=" + batch["data"][-1]["id"]]
if existing:
    versions = cloud("versions", "list", secret_name, "--filter=state:ENABLED", "--limit=1", "--format=value(name)")
    if len(existing) != 1 or versions.returncode or not versions.stdout.strip() or existing[0]["status"] != "enabled" or set(existing[0]["enabled_events"]) != set(events):
        raise SystemExit("Existing webhook or signing secret requires inspection.")
    endpoint = existing[0]
else:
    fields = ["-d", "url=" + destination, "-d", "description=" + description]
    for event in events:
        fields += ["-d", "enabled_events[]=" + event]
    endpoint = stripe("post", "/v1/webhook_endpoints", *fields, "-i", request_key)
    if not endpoint.get("secret", "").startswith("whsec_"):
        raise SystemExit("Stripe did not return a signing secret.")
    if cloud("versions", "add", secret_name, "--data-file=-", body=endpoint["secret"]).returncode:
        raise SystemExit("The webhook exists but its secret could not be stored. Inspect before retrying.")
print("Verified", mode, args.service, "destination", endpoint["id"], "in", project)
