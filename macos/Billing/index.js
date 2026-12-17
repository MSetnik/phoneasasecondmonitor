const crypto = require("node:crypto");
const { onRequest } = require("firebase-functions/v2/https");
const { initializeApp } = require("firebase-admin/app");
const { getFirestore } = require("firebase-admin/firestore");
const Stripe = require("stripe");

initializeApp();
const db = getFirestore();
const secret = "DISPLAY_WEBHOOK_SECRET";
const region = "europe-west1";
const options = { region, maxInstances: 6, invoker: "public" };
const hex = /^[0-9a-f]{64}$/;
// Signature verification is local. This service has no access to the Stripe account API.
const verify = Stripe.createSubtleCryptoProvider();
const stripe = new Stripe("unused-for-offline-webhook-verification");

exports.displayLicense = onRequest(options, async (req, res) => {
  res.set("Cache-Control", "no-store");
  if (req.method !== "POST") return res.sendStatus(405);
  const key = req.body?.license;
  if (typeof key !== "string" || !hex.test(key)) return res.sendStatus(400);
  const reference = crypto.createHash("sha256").update(key).digest("hex");
  const grants = await db.collection("licenses").doc(reference).collection("grants")
    .where("active", "==", true).limit(1).get();
  if (!grants.empty) return res.json({ active: true, checkout: null });
  // The released Mac app recognizes 404 as "purchases are not open yet".
  const { DISPLAY_PAYMENT_LINK_URL, DISPLAY_PAYMENT_LINK_ID } = process.env;
  if (!DISPLAY_PAYMENT_LINK_URL || !DISPLAY_PAYMENT_LINK_ID) return res.sendStatus(404);
  const checkout = new URL(DISPLAY_PAYMENT_LINK_URL);
  checkout.searchParams.set("client_reference_id", reference);
  checkout.searchParams.set("locale", "en");
  res.json({ active: false, checkout: checkout.href });
});

exports.displayWebhook = onRequest({ ...options, secrets: [secret] }, async (req, res) => {
  if (req.method !== "POST") return res.sendStatus(405);
  let event;
  try {
    event = await stripe.webhooks.constructEventAsync(req.rawBody, req.get("stripe-signature"), process.env[secret], 300, verify);
  } catch {
    return res.status(400).send("Invalid Stripe signature");
  }
  const o = event.data.object;
  const { DISPLAY_PAYMENT_LINK_URL, DISPLAY_PAYMENT_LINK_ID } = process.env;
  if (!DISPLAY_PAYMENT_LINK_URL || !DISPLAY_PAYMENT_LINK_ID) return res.sendStatus(503);
  const live = !DISPLAY_PAYMENT_LINK_URL.includes("/test_");
  if (event.livemode !== live) return res.status(400).send("Unexpected Stripe mode");
  const paid = ["checkout.session.completed", "checkout.session.async_payment_succeeded"].includes(event.type);
  const refund = event.type === "charge.refunded" && o.refunded === true;
  const dispute = ["charge.dispute.created", "charge.dispute.closed"].includes(event.type);
  if (!paid && !refund && !dispute) return res.sendStatus(200);
  const acceptedLinks = [DISPLAY_PAYMENT_LINK_ID, process.env.DISPLAY_PREVIOUS_PAYMENT_LINK_ID].filter(Boolean);
  if (paid && (!acceptedLinks.includes(o.payment_link) || o.mode !== "payment" || o.payment_status !== "paid")) return res.sendStatus(200);
  if (refund && o.metadata?.product && o.metadata.product !== "phoneasmonitor_lifetime") return res.sendStatus(200);
  const intent = o.payment_intent;
  if (typeof intent !== "string" || !/^pi_[a-zA-Z0-9]+$/.test(intent)) return res.sendStatus(200);
  // An order needs its app-generated reference even if a receipt is opened on another device.
  if (paid && !hex.test(o.client_reference_id || "")) {
    console.error("Paid display order needs manual recovery", o.id);
    return res.sendStatus(200);
  }
  await db.runTransaction(async transaction => {
    const order = db.collection("displayOrders").doc(intent);
    const state = (await transaction.get(order)).data() || {};
    if (refund && !o.metadata?.product && !state.reference) return;
    // A later delivery of the original checkout must preserve a support replacement.
    if (paid && !state.reference) state.reference = o.client_reference_id;
    if (refund) state.refunded = true;
    if (dispute && (!state.disputeClosed || event.type === "charge.dispute.closed")) {
      state.disputeClosed = event.type === "charge.dispute.closed";
      state.disputed = !state.disputeClosed || o.status !== "won";
    }
    transaction.set(order, state);
    if (state.reference) {
      const grant = db.collection("licenses").doc(state.reference).collection("grants").doc(intent);
      transaction.set(grant, { active: !state.refunded && !state.disputed });
    }
  });
  res.sendStatus(200);
});
