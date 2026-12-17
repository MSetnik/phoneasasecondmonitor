"""Prepare the specified Stripe catalog for PhoneAsASecondMonitor using its dedicated Stripe CLI profile.

Run from the project root. Only public product, price and link identifiers are written.
This creates catalog resources. It never creates a charge or makes a customer purchase.
"""
import argparse
import json
from pathlib import Path
import subprocess
from tempfile import NamedTemporaryFile

parser = argparse.ArgumentParser()
parser.add_argument("mode", choices=("test", "live"))
parser.add_argument("--account-id", help="Verified PhoneAsASecondMonitor live account ID; the test sandbox is already pinned")
args = parser.parse_args()
mode = args.mode
sandbox_id = "acct_1UfbXiL5k4uog4rZ"
if mode == "test" and args.account_id and args.account_id != sandbox_id:
    raise SystemExit("Test provisioning is restricted to the verified PhoneAsASecondMonitor sandbox.")
account_id = sandbox_id if mode == "test" else args.account_id
previous_account = "acct_1QfIJILvaSibRDzm"
if not account_id or not account_id.startswith("acct_") or account_id == previous_account or (mode == "live" and account_id == sandbox_id):
    raise SystemExit("The destination must be the PhoneAsASecondMonitor account or its sandbox.")
sku = "phoneasmonitor_lifetime"
amount = 699
lookup_key = f"{sku}_eur_{amount}"
target = Path(__file__).resolve().parents[1] / "build" / f"stripe-{mode}.json"
profile = "phone-as-monitor-live" if mode == "live" else "phone-as-monitor"
pinned = target.parent / "deps" / "stripe-sandbox-cli"
cli = str(pinned) if pinned.is_file() else "stripe"


def api(command, endpoint, *args):
    mode_args = ["--live"] if mode == "live" else []
    response = subprocess.run(
        [cli, command, endpoint, "--project-name", profile, "--confirm", *mode_args, *args],
        capture_output=True, text=True, timeout=180
    )
    text = response.stdout
    start = text.find("{")
    if start < 0:
        raise SystemExit("Stripe CLI did not return JSON. Check its login and Keychain access.")
    data, _ = json.JSONDecoder().raw_decode(text[start:])
    if response.returncode or "error" in data:
        raise SystemExit(data.get("error", {}).get("message", "Stripe request failed"))
    return data


def pages(endpoint, *args):
    cursor = []
    while True:
        result = api("get", endpoint, "-l", "100", *args, *cursor)
        yield from result["data"]
        if not result["has_more"] or not result["data"]:
            break
        cursor = ["-a", result["data"][-1]["id"]]


def create(endpoint, key, fields):
    args = []
    for name, value in fields.items():
        args.extend(["-d", name + "=" + value])
    return api("post", endpoint, "-i", key, *args)


account = api("get", "/v1/account")
if account["id"] != account_id:
    raise SystemExit("The phone-as-monitor profile is connected to a different account than the requested destination.")

price = next(pages("/v1/prices", "-d", "lookup_keys[]=" + lookup_key), None)
if price is None:
    product = next((p for p in pages("/v1/products", "-d", "active=true")
                    if p.get("metadata", {}).get("product") == sku), None)
    if product is None:
        product = create("/v1/products", sku + "_product_v1", {
            "name": "Phone as a Second Monitor — Lifetime Unlock", "metadata[product]": sku
        })
    price = create("/v1/prices", lookup_key + "_price_v1", {
        "product": product["id"], "unit_amount": str(amount), "currency": "eur",
        "tax_behavior": "inclusive", "lookup_key": lookup_key
    })
product = api("get", "/v1/products/" + price["product"])
if not product["active"] or product.get("metadata", {}).get("product") != sku:
    raise SystemExit("The price does not belong to the active lifetime unlock product.")
if (price["type"], price["currency"], price["unit_amount"], price["tax_behavior"], price["active"]) != ("one_time", "eur", amount, "inclusive", True):
    raise SystemExit("The existing price differs from the approved EUR 6.99 one-time price.")

def matching_link():
    for item in pages("/v1/payment_links", "-d", "active=true"):
        if item.get("metadata", {}).get("product") != sku:
            continue
        lines = list(pages("/v1/payment_links/" + item["id"] + "/line_items"))
        if len(lines) == 1 and lines[0]["price"]["id"] == price["id"] and lines[0]["quantity"] == 1:
            return item
    return None


link = matching_link()
if link is None:
    link = create("/v1/payment_links", lookup_key + "_link_v1", {
        "line_items[0][price]": price["id"], "line_items[0][quantity]": "1",
        "managed_payments[enabled]": "false",
        "metadata[product]": sku, "payment_intent_data[metadata][product]": sku,
        "after_completion[type]": "hosted_confirmation",
        "after_completion[hosted_confirmation][custom_message]": "Return to Phone as a Second Monitor and choose Check purchase. Once your purchase is confirmed, save your recovery code to restore it on another computer."
    })
items = list(pages("/v1/payment_links/" + link["id"] + "/line_items"))
if len(items) != 1 or items[0]["price"]["id"] != price["id"] or items[0]["quantity"] != 1:
    raise SystemExit("The existing payment link does not contain exactly one lifetime unlock.")
if link["livemode"] != (mode == "live"):
    raise SystemExit("Unexpected payment-link mode.")
if link["managed_payments"]["enabled"] or link["payment_intent_data"]["metadata"].get("product") != sku:
    raise SystemExit("The checkout configuration differs from the approved lifetime unlock.")

catalog = {"account": account_id, "mode": mode, "product": price["product"], "price": price["id"], "id": link["id"], "url": link["url"]}
target.parent.mkdir(exist_ok=True)
with NamedTemporaryFile("w", dir=target.parent, delete=False) as pending:
    pending.write(json.dumps(catalog) + "\n")
Path(pending.name).replace(target)
print(f"Verified {mode} catalog for PhoneAsASecondMonitor ({account_id}). Public identifiers saved in {target.name}.")
