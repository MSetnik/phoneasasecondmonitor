const { createHash, timingSafeEqual } = require("node:crypto");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { getStorage } = require("firebase-admin/storage");
const { onRequest } = require("firebase-functions/v2/https");
const { DownscopedClient, GoogleAuth } = require("google-auth-library");

const bucket = "phone-as-monitor-mcode-downloads";
const object = "windows-test/Phone-as-a-Second-Monitor-Windows-x64-Setup.exe";
const resource = "projects/_/buckets/" + bucket;
const url = "https://storage.googleapis.com/download/storage/v1/b/" + bucket + "/o/" + encodeURIComponent(object) + "?alt=media";
const auth = new GoogleAuth({ scopes: ["https://www.googleapis.com/auth/cloud-platform"] });
const script = readFileSync(join(__dirname, "windows-test-client.js"), "utf8");
const scriptHash = createHash("sha256").update(script).digest("base64");
const page = '<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Page not found</title><main><h1>Page not found</h1><p role="status"></p><a hidden>Save Windows installer</a></main><script>' + script + '</script></html>';

exports.windowsTestDownload = onRequest({ region: "europe-west1", invoker: "public", maxInstances: 3 }, async (req, res) => {
  res.set({
    "Cache-Control": "private, no-store",
    "Referrer-Policy": "no-referrer",
    "X-Robots-Tag": "noindex, nofollow, noarchive",
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'; script-src 'sha256-" + scriptHash + "'; connect-src 'self' https://storage.googleapis.com; frame-ancestors 'none'; base-uri 'none'"
  });
  if (req.path !== "/windows-test") return res.sendStatus(404);
  // A fragment is visible only to the browser. A visitor without it sees an ordinary 404.
  if (req.method === "GET" || req.method === "HEAD") return res.status(404).type("html").send(page);
  const key = req.get("Authorization") || "";
  if (req.method !== "POST" || !/^Bearer [A-Za-z0-9_-]{43}$/.test(key)) return res.sendStatus(404);
  try {
    const [metadata] = await getStorage().bucket(bucket).file(object).getMetadata();
    const expected = metadata.metadata?.accessKeySha256 || "";
    if (!/^[0-9a-f]{64}$/.test(expected) ||
        !timingSafeEqual(createHash("sha256").update(key.slice(7)).digest(), Buffer.from(expected, "hex"))) {
      return res.sendStatus(404);
    }
    // The browser receives a short-lived credential restricted to this exact object.
    const client = new DownscopedClient({
      authClient: await auth.getClient(),
      credentialAccessBoundary: { accessBoundary: { accessBoundaryRules: [{
        availableResource: "//storage.googleapis.com/" + resource,
        availablePermissions: ["inRole:roles/storage.objectViewer"],
        availabilityCondition: { expression: "resource.name == '" + resource + "/objects/" + object + "'" }
      }] } }
    });
    const { token } = await client.getAccessToken();
    if (!token) return res.sendStatus(503);
    return res.json({ url, token });
  } catch (error) {
    if (error.code === 404) return res.sendStatus(404);
    console.error("Windows test download unavailable", error.code || error.name);
    return res.sendStatus(503);
  }
});
