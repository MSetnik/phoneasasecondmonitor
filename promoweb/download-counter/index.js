const { initializeApp } = require("firebase-admin/app");
const { FieldValue, getFirestore } = require("firebase-admin/firestore");
const { onRequest } = require("firebase-functions/v2/https");

initializeApp();
exports.windowsTestDownload = require("./windows-test").windowsTestDownload;
const downloads = getFirestore().doc("metrics/downloads");
const installers = new Map([
  ["/get/mac", { platform: "mac", file: "Phone-as-a-Second-Monitor-1.0.zip" }],
  ["/get/windows", { platform: "windows", file: "Phone-as-a-Second-Monitor-Windows-x64-Setup.exe" }]
]);

exports.displayDownload = onRequest({
  region: "europe-west1", invoker: "public", maxInstances: 5
}, async (req, res) => {
  res.set("Cache-Control", "private, no-store");
  const installer = installers.get(req.path);
  if (!installer) return res.sendStatus(404);
  if (req.method !== "GET" && req.method !== "HEAD") {
    return res.set("Allow", "GET, HEAD").sendStatus(405);
  }

  const purpose = [req.get("Sec-Purpose"), req.get("Purpose"), req.get("X-Purpose")].join(" ");
  if (req.method === "GET" && !req.get("Range") && !/prefetch|prerender/i.test(purpose)) {
    let timer;
    try {
      // Keep a slow metrics write from holding up delivery of the installer.
      await Promise.race([
        downloads.set({
          total: FieldValue.increment(1),
          [installer.platform]: FieldValue.increment(1)
        }, { merge: true }),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error("counter write timed out")), 2500);
        })
      ]);
    } catch (error) {
      console.error("Download count unavailable", installer.platform, error.code || error.message);
    } finally {
      clearTimeout(timer);
    }
  }
  return res.redirect(302, "https://phoneasasecondmonitor.app/downloads/" + installer.file);
});
