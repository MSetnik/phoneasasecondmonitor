// Run against a fresh local Firestore emulator. No Stripe account credentials are used.
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const express = require('express');
const Stripe = require('stripe');
const { once } = require('node:events');
if (!process.env.FIRESTORE_EMULATOR_HOST || !process.env.GCLOUD_PROJECT?.startsWith('demo-')) {
  throw Error('Use a demo project and a local Firestore emulator.');
}
process.env.DISPLAY_WEBHOOK_SECRET = 'whsec_local_fixture_only';
process.env.DISPLAY_PAYMENT_LINK_ID = 'plink_testFixture';
process.env.DISPLAY_PREVIOUS_PAYMENT_LINK_ID = 'plink_previousFixture';
process.env.DISPLAY_PAYMENT_LINK_URL = 'https://buy.stripe.com/test_local_fixture';
const { displayWebhook, displayLicense } = require('../index');
const stripe = new Stripe('local-test-only');
const app = express();
app.use(express.json({verify:(req,res,body)=>{ req.rawBody = body }}));
app.post('/webhook', displayWebhook);
app.post('/license', displayLicense);
async function main() {
  const server = app.listen(0,'127.0.0.1');
  await once(server,'listening');
  try {
    const base='http://127.0.0.1:'+server.address().port;
    const code=crypto.randomBytes(32).toString('hex');
    const reference=crypto.createHash('sha256').update(code).digest('hex');
    const get=async license=>fetch(base+'/license',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({license})});
    const status=async()=>{const r=await get(code);assert.equal(r.status,200);return r.json()};
    const source={id:'cs_fixture',mode:'payment',payment_status:'paid',client_reference_id:reference,payment_intent:'pi_local'+reference.slice(0,12),payment_link:process.env.DISPLAY_PAYMENT_LINK_ID};
    const send=async(type,obj,opts={})=>{
      const payload=JSON.stringify({type,livemode:opts.live??false,data:{object:obj}});
      const header=stripe.webhooks.generateTestHeaderString({payload,secret:opts.invalid?'wrong':process.env.DISPLAY_WEBHOOK_SECRET});
      return fetch(base+'/webhook',{method:'POST',headers:{'Content-Type':'application/json','stripe-signature':header},body:payload});
    };
    const checkout='checkout.session.completed';
    const refund={payment_intent:source.payment_intent,refunded:true,metadata:{product:'phoneasmonitor_lifetime'}};
    assert.equal((await get('bad')).status,400);
    const configuredUrl=process.env.DISPLAY_PAYMENT_LINK_URL;
    process.env.DISPLAY_PAYMENT_LINK_URL='';
    assert.equal((await get(code)).status,404);
    process.env.DISPLAY_PAYMENT_LINK_URL=configuredUrl;
    const locked=await status();
    assert.equal(locked.active,false);assert.equal(new URL(locked.checkout).searchParams.get('client_reference_id'),reference);
    assert.equal((await send(checkout,source,{invalid:true})).status,400);
    assert.equal((await send(checkout,source,{live:true})).status,400);
    await send(checkout,{...source,payment_link:'unrelated'});
    await send(checkout,{...source,payment_status:'unpaid'});assert.equal((await status()).active,false);
    await Promise.all([send(checkout,source),send(checkout,source)]);
    process.env.DISPLAY_PAYMENT_LINK_URL='';
    assert.deepEqual(await status(),{active:true,checkout:null});
    process.env.DISPLAY_PAYMENT_LINK_URL=configuredUrl;
    await send('charge.refunded',{...refund,metadata:{product:'another-product'}});assert.equal((await status()).active,true);
    const dispute={payment_intent:source.payment_intent};
    await send('charge.dispute.created',dispute);assert.equal((await status()).active,false);
    await send('charge.dispute.closed',{...dispute,status:'won'});
    await send('charge.dispute.created',dispute);assert.equal((await status()).active,true);
    await send('charge.refunded',refund);
    await send(checkout,source);assert.equal((await status()).active,false);
    const earlier={...source, payment_link:process.env.DISPLAY_PREVIOUS_PAYMENT_LINK_ID, payment_intent:source.payment_intent+'prior'};
    await send(checkout,earlier);assert.equal((await status()).active,true);
    await send('charge.refunded',{...refund,payment_intent:earlier.payment_intent});assert.equal((await status()).active,false);
    const second=source.payment_intent+'new';
    await send('charge.refunded',{...refund,payment_intent:second});
    await send(checkout,{...source,payment_intent:second});assert.equal((await status()).active,false);
    console.log('Verified signature, mode, product, entitlement, concurrent delivery, refunds, disputes and out-of-order events.');
  } finally {
    server.closeAllConnections();await new Promise(done=>server.close(done));
    await require('firebase-admin/firestore').getFirestore().terminate();
  }
}
main().catch(err=>{console.error(err);process.exitCode=1});
