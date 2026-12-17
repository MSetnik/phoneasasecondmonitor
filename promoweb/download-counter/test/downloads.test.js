const test = require("node:test");
const assert = require("node:assert/strict");
const { DocumentReference, FieldValue } = require("firebase-admin/firestore");
const { displayDownload } = require("../index");

async function request(method, path, headers = {}) {
  const res = {
    headers: {},
    set(key, value) { this.headers[key] = value; return this; },
    sendStatus(status) { this.status = status; },
    redirect(status, location) { this.status = status; this.location = location; }
  };
  await displayDownload({ method, path, headers, get: name => headers[name] }, res);
  return res;
}

test("each installer GET increments the platform and total together", async t => {
  const writes = [];
  t.mock.method(DocumentReference.prototype, "set", function (fields, options) {
    assert.equal(this.path, "metrics/downloads");
    assert.deepEqual(options, { merge: true });
    writes.push(fields);
    return Promise.resolve();
  });
  for (const [platform, file] of [
    ["mac", "Phone-as-a-Second-Monitor-1.0.zip"],
    ["windows", "Phone-as-a-Second-Monitor-Windows-x64-Setup.exe"]
  ]) {
    const response = await request("GET", "/get/" + platform);
    assert.equal(response.status, 302);
    assert.equal(response.location, "https://phoneasasecondmonitor.app/downloads/" + file);
    assert.equal(response.headers["Cache-Control"], "private, no-store");
    assert.deepEqual(writes.at(-1), { total: FieldValue.increment(1), [platform]: FieldValue.increment(1) });
  }
  assert.equal(writes.length, 2);
});

test("metadata, prefetch and range requests do not change the total", async t => {
  const writes = t.mock.method(DocumentReference.prototype, "set", async () => {});
  for (const [method, headers] of [
    ["HEAD", {}], ["GET", { "Sec-Purpose": "prefetch;prerender" }], ["GET", { Range: "bytes=256-" }]
  ]) {
    assert.equal((await request(method, "/get/mac", headers)).status, 302);
  }
  assert.equal((await request("POST", "/get/mac")).status, 405);
  assert.equal((await request("GET", "/get/unknown")).status, 404);
  assert.equal(writes.mock.callCount(), 0);
});

test("the installer remains available after a failed counter write", async t => {
  t.mock.method(DocumentReference.prototype, "set", async () => { throw new Error("unavailable"); });
  t.mock.method(console, "error", () => {});
  assert.equal((await request("GET", "/get/mac")).status, 302);
});
