// Use an isolated Firestore emulator. Pass --stripe to verify the dedicated sandbox QA purchase too.
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const {once} = require('node:events');
const express = require('express');
const Stripe = require('stripe');
const {verifyPurchase, replaceAccess, stripeReader} = require('../../Release/license-recovery.cjs');
if (process.env.GCLOUD_PROJECT !== 'demo-phone-recovery-qa' || !/^127\.0\.0\.1:\d+$/.test(process.env.FIRESTORE_EMULATOR_HOST || '')) {
    throw Error('This check requires the isolated demo-phone-recovery-qa emulator.');
}
process.env.DISPLAY_WEBHOOK_SECRET = 'whsec_recovery_fixture';
process.env.DISPLAY_PAYMENT_LINK_ID = 'plink_fixture';
process.env.DISPLAY_PAYMENT_LINK_URL = 'https://buy.stripe.com/test_fixture';
const {displayLicense, displayWebhook} = require('../index');
const {getFirestore, Timestamp} = require('firebase-admin/firestore');
const db = getFirestore();
const stripe = new Stripe('offline-test-only');
const catalog = {product:'prod_lifetime'};
const sourceKey = crypto.randomBytes(32).toString('hex');
const intent = 'pi_' + crypto.randomBytes(10).toString('hex');
const reference = crypto.createHash('sha256').update(sourceKey).digest('hex');
const session = {id:'cs_test_fixture',livemode:false, payment_intent:intent, payment_link:'plink_fixture', created:1735689600, status:'complete', payment_status:'paid', mode:'payment', customer_details:{email:'original@example.test'}, client_reference_id:reference};
const charge = {id:'ch_fixture', livemode:false, payment_intent:intent, status:'succeeded', paid:true, captured:true, amount_captured:1499, amount_refunded:0, refunded:false};
function verified({payment={}, charged={}, checkout={}, product=catalog.product, disputes=[]} = {}) {
    const list = data => ({data,has_more:false});
    const get = path => {
        if (path.startsWith('/v1/payment_intents/')) return {id:intent,livemode:false,status:'succeeded',amount_received:1499,latest_charge:{...charge,...charged},...payment};
        if (path === '/v1/disputes') return list(disputes);
        if (path === '/v1/checkout/sessions') return list([{...session,...checkout}]);
        if (path.endsWith('/line_items')) return list([{quantity:1,price:{type:'one_time',product}}]);
        throw Error('Unexpected Stripe query');
    };
    return verifyPurchase(get,catalog,false,intent);
}

async function main() {
    const app = express();
    app.use(express.json({verify:(req,res,body)=>{req.rawBody=body;}}));
    app.post('/license',displayLicense);
    app.post('/webhook',displayWebhook);
    const server = app.listen(0,'127.0.0.1');
    await once(server,'listening');
    const base = 'http://127.0.0.1:'+server.address().port;
    async function active(key) {
        const res=await fetch(base+'/license',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({license:key})});
        assert.equal(res.status,200);
        return (await res.json()).active;
    }
    async function event(type,object) {
        const body=JSON.stringify({type,livemode:false,data:{object}});
        const header=stripe.webhooks.generateTestHeaderString({payload:body,secret:process.env.DISPLAY_WEBHOOK_SECRET});
        const res=await fetch(base+'/webhook',{method:'POST',headers:{'Content-Type':'application/json','stripe-signature':header},body});
        assert.equal(res.status,200);
    }
    try {
        const purchase = verified();
        assert.equal(purchase.date,'2025-01-01');
        for (const invalid of [{payment:{livemode:true}},{payment:{status:'processing'}},{checkout:{payment_status:'unpaid'}},{product:'prod_other'},
            {charged:{amount_refunded:1499}},{charged:{captured:false}},{disputes:[{status:'needs_response'}]},{disputes:[{status:'lost'}]},
            {checkout:{customer_details:{}}}]) assert.throws(()=>verified(invalid));
        assert.equal(verified({charged:{disputed:true},disputes:[{status:'won'}]}).intentId,intent);
        assert.equal(verified({charged:{amount_refunded:500}}).intentId,intent);
        await event('checkout.session.completed',session);
        assert.equal(await active(sourceKey),true);
        const start = () => replaceAccess(db,purchase);
        const confirm = code => replaceAccess(db,purchase,code);
        const a = await start();
        const b = await start();
        await assert.rejects(confirm(a.proof),/did not match/);
        await assert.rejects(replaceAccess(db,{...purchase,email:'different@example.test'},b.proof),/did not match/);
        const pending = db.collection('displayOrders').doc(intent).collection('supportRecovery').doc('pending');
        await pending.update({expiresAt:Timestamp.fromMillis(Date.now()-1)});
        await assert.rejects(confirm(b.proof),/expired/);
        const locked = await start();
        for (let i=0;i<5;i++) await assert.rejects(confirm('incorrect'),/did not match/);
        await assert.rejects(confirm(locked.proof),/verification|Verification/);
        assert.equal(await active(sourceKey),true);
        const {proof} = await start();
        const attempts=await Promise.allSettled([confirm(proof),confirm(proof)]);
        assert.equal(attempts.filter(r=>r.status==='fulfilled').length,1);
        const replacement=attempts.find(r=>r.status==='fulfilled').value.code;
        assert.equal(await active(sourceKey),false);
        assert.equal(await active(replacement),true);
        await event('checkout.session.completed',session);
        assert.equal(await active(sourceKey),false);
        assert.equal(await active(replacement),true);
        await event('charge.dispute.created',{payment_intent:intent});
        await assert.rejects(start(),/refund or dispute/);
        assert.equal(await active(replacement),false);
        await event('charge.dispute.closed',{payment_intent:intent,status:'won'});
        assert.equal(await active(replacement),true);
        await event('charge.refunded',{payment_intent:intent,refunded:true});
        await event('checkout.session.completed',session);
        assert.equal(await active(replacement),false);
        await assert.rejects(start(),/refund or dispute/);
        assert.equal((await db.collection('displayOrders').doc(intent).collection('replacements').get()).size,1);
        console.log('Passed mailbox proof, expiry, attempt limit, concurrent issuance, replay, refunds, disputes and restore checks.');
        if (process.argv.includes('--stripe')) {
            const realCatalog = require('../../Release/verified-package.json').stripeCheckoutTest;
            const reader = stripeReader(realCatalog,false);
            const candidates = reader('/v1/checkout/sessions',{'customer_details[email]':'checkout-qa@example.com',status:'complete'});
            const qa = candidates.data.find(s=>s.payment_link===realCatalog.paymentLink && s.payment_status==='paid' && s.customer_details?.email==='checkout-qa@example.com');
            assert.ok(qa,'A past sandbox QA purchase is required.');
            const order=verifyPurchase(reader,realCatalog,false,qa.payment_intent);
            const {proof}=await replaceAccess(db,order);
            const {code}=await replaceAccess(db,order,proof);
            assert.equal(await active(code),true);
            console.log('Verified historical Stripe sandbox lookup, issuance into the isolated emulator and restore through the app license endpoint.');
        }
    } finally {
        server.closeAllConnections();
        await new Promise(done=>server.close(done));
        await db.terminate();
    }
}
main().catch(error=>{console.error(error.message);process.exitCode=1;});
