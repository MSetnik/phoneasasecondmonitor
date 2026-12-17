// Private support tool. Nothing in this module is mounted as an HTTP endpoint.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const {execFileSync} = require('node:child_process');
const {createRequire} = require('node:module');
const {createInterface} = require('node:readline/promises');
const billing = createRequire(path.resolve(__dirname, '../Billing/index.js'));
const {FieldValue, Timestamp, getFirestore} = billing('firebase-admin/firestore');
const hash = value => crypto.createHash('sha256').update(value).digest('hex');
const validReference = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
const validEmail = value => typeof value === 'string' && /^[^\s@<>,";\x00-\x1f\x7f]+@[^\s@<>,";\x00-\x1f\x7f]+\.[^\s@<>,";\x00-\x1f\x7f]+$/u.test(value);

function stripeReader(catalog, live) {
    const pinned = path.resolve(__dirname, '../build/deps/stripe-sandbox-cli');
    const cli = fs.existsSync(pinned) ? pinned : 'stripe';
    function get(endpoint, params = {}) {
        const profile = live ? 'phone-as-monitor-live' : 'phone-as-monitor';
        const args = ['get', endpoint, '--confirm', '--project-name', profile, '--color', 'off'];
        if (live) args.push('--live');
        for (const [key, value] of Object.entries(params)) args.push('-d', key + '=' + value);
        try {
            const output = execFileSync(cli, args, {encoding:'utf8', timeout:30000, maxBuffer:8*1024*1024, stdio:['ignore','pipe','pipe']});
            const result = JSON.parse(output.slice(output.indexOf('{')));
            if (result.error) throw Error();
            return result;
        } catch {
            throw Error('Stripe could not read ' + endpoint + '. Check the payment ID, profile access and connection.');
        }
    }
    if (process.env.STRIPE_API_KEY || get('/v1/account').id !== catalog.account) throw Error('Wrong Stripe account for this catalog.');
    return get;
}

function* pages(get, endpoint, params) {
    let cursor = {};
    while (true) {
        const result = get(endpoint, {...params, limit:100, ...cursor});
        yield* result.data;
        if (!result.has_more) return;
        if (!result.data.length) throw Error('Stripe returned an incomplete page.');
        cursor = {starting_after:result.data.at(-1).id};
    }
}

async function prepareMessage(ui, to, subject, body) {
    const choice = (await ui.question('Prepare a new draft in Apple Mail? [y/N] (Return shows text for other mail apps): ')).trim().toLowerCase();
    if (choice === 'y' || choice === 'yes') {
        const literal = value => '"' + value.replaceAll('\\','\\\\').replaceAll('"','\\"') + '"';
        const script = 'tell application "Mail"\n' +
            'set draft to make new outgoing message with properties {visible:false, subject:' + literal(subject) + ', content:' + literal(body) + '}\n' +
            'tell draft to make new to recipient at end of to recipients with properties {address:' + literal(to) + '}\n' +
            'set visible of draft to true\nactivate\nend tell';
        try {
            execFileSync('/usr/bin/osascript', ['-'], {input:script, stdio:['pipe','ignore','pipe'], timeout:60000});
            console.log('Draft prepared in Mail. Review the recipient and send when ready.');
            return;
        } catch { console.log('Mail could not prepare the draft. Copy this message into your mail app.'); }
    }
    console.log('\nTo: ' + to + '\nSubject: ' + subject + '\n\n' + body);
    await ui.question('\nPress Return after copying the message to close this tool. ');
}

function verifyPurchase(get, catalog, live, intentId) {
    if (!/^pi_[a-zA-Z0-9]+$/.test(intentId)) throw Error('Enter the Stripe payment ID beginning with pi_.');
    const intent = get('/v1/payment_intents/' + intentId, {'expand[]':'latest_charge'});
    const charge = intent.latest_charge;
    if (intent.id !== intentId || intent.livemode !== live || intent.status !== 'succeeded' ||
        !(intent.amount_received > 0) || !charge || charge.payment_intent !== intentId ||
        charge.livemode !== live || charge.status !== 'succeeded' || !charge.paid || !charge.captured ||
        !(charge.amount_captured > charge.amount_refunded) || charge.refunded) {
        throw Error('This payment has no eligible settled balance.');
    }
    const disputes = [...pages(get, '/v1/disputes', {charge:charge.id})];
    if ((charge.disputed && disputes.length === 0) || disputes.some(d => d.status !== 'won')) {
        throw Error('The charge has an unresolved or lost dispute. Review it in Stripe.');
    }
    const paid = [...pages(get, '/v1/checkout/sessions', {payment_intent:intentId})].filter(s =>
        s.payment_intent === intentId && s.livemode === live && s.status === 'complete' && s.mode === 'payment' && s.payment_status === 'paid');
    if (paid.length !== 1) throw Error('Could not identify a unique completed Checkout for this payment.');
    const session = paid[0];
    const items = [...pages(get, '/v1/checkout/sessions/' + session.id + '/line_items', {})];
    if (items.length !== 1 || items[0].quantity !== 1 || items[0].price?.type !== 'one_time' ||
        items[0].price.product !== catalog.product) throw Error('This purchase is not the lifetime display license.');
    const email = session.customer_details?.email || session.customer_email;
    if (!validEmail(email)) throw Error('The original Checkout has no usable email address. Escalate the case.');
    return {intentId, sessionId:session.id, email, receiptNumber:charge.receipt_number, originalReference:session.client_reference_id,
        date:new Date(session.created * 1000).toISOString().slice(0,10)};
}

// Store only hashes. A challenge is bound to one payment and its original Checkout mailbox.
async function replaceAccess(db, purchase, response) {
    const order = db.collection('displayOrders').doc(purchase.intentId);
    const pending = order.collection('supportRecovery').doc('pending');
    const audit = order.collection('replacements').doc();
    const issuing = response !== undefined;
    const proof = issuing ? response.trim().replaceAll('-', '').toLowerCase() : crypto.randomBytes(8).toString('hex');
    const digest = hash([purchase.intentId, purchase.sessionId, purchase.email, proof].join('\n'));
    const code = issuing ? crypto.randomBytes(32).toString('hex') : undefined;
    const reference = issuing ? hash(code) : undefined;
    const result = await db.runTransaction(async tx => {
        const [snapshot, challenge] = await tx.getAll(order, pending);
        const state = snapshot.data() || {};
        if (state.refunded || state.disputed) throw Error('License records show a refund or dispute. Review this order before recovery.');
        if (!issuing) {
            tx.set(pending, {digest, expiresAt:Timestamp.fromMillis(Date.now() + 30*60*1000), attempts:0});
            return {proof:proof.match(/.{4}/g).join('-')};
        }
        const saved = challenge.data();
        if (!saved || saved.expiresAt.toMillis() <= Date.now() || saved.attempts >= 5) {
            throw Error('Verification is missing, expired or used. Send a new verification message.');
        }
        if (!crypto.timingSafeEqual(Buffer.from(saved.digest, 'hex'), Buffer.from(digest, 'hex'))) {
            tx.update(pending, {attempts:saved.attempts + 1});
            return {mismatch:true};
        }
        const previous = state.reference || purchase.originalReference;
        const grant = ref => db.collection('licenses').doc(ref).collection('grants').doc(purchase.intentId);
        if (validReference(previous)) tx.set(grant(previous), {active:false});
        tx.set(grant(reference), {active:true});
        tx.set(order, {reference}, {merge:true});
        tx.create(audit, {issuedAt:FieldValue.serverTimestamp(), session:purchase.sessionId, previous:validReference(previous) ? previous : null, reference});
        tx.delete(pending);
        return {code};
    });
    if (result.mismatch) throw Error('Verification code did not match. The license is unchanged.');
    return result;
}

async function main() {
    const args = process.argv.slice(2);
    if (args.length > 1 || args.some(a => a !== '--live')) throw Error('Usage: Recover License.command [--live]');
    if (!process.stdin.isTTY || !process.stdout.isTTY) throw Error('Open the support tool in a private, interactive terminal.');
    const live = args.includes('--live');
    const sandbox = require('./verified-package.json').stripeCheckoutTest;
    let catalog = sandbox;
    if (live) {
        if (process.env.FIRESTORE_EMULATOR_HOST) throw Error('Remove the emulator setting before choosing production.');
        const file = path.resolve(__dirname,'../build/stripe-live.json');
        if (!fs.existsSync(file)) throw Error('The production catalog has not been configured.');
        catalog = JSON.parse(fs.readFileSync(file,'utf8'));
        if (catalog.mode !== 'live' || !/^acct_[a-zA-Z0-9]+$/.test(catalog.account) || !/^prod_[a-zA-Z0-9]+$/.test(catalog.product) ||
            [sandbox.account, 'acct_1QfIJILvaSibRDzm'].includes(catalog.account)) throw Error('Unexpected live catalog.');
    } else {
        const status = await fetch('http://127.0.0.1:18651/health', {signal:AbortSignal.timeout(3000)}).catch(() => null);
        const health = status?.ok ? await status.json() : {};
        if (health.service !== 'phone-monitor-sandbox' || health.account !== sandbox.account || !health.ready) throw Error('Open Start Sandbox.command and try again.');
        if (health.supportRecovery !== 1) throw Error('Restart the local test service to load support for replacement codes.');
        process.env.FIRESTORE_EMULATOR_HOST = '127.0.0.1:18652';
    }
    const reader = stripeReader(catalog, live);
    const projectId = live ? 'phone-as-monitor-mcode' : 'demo-phone-monitor-sandbox';
    const db = getFirestore(billing('firebase-admin/app').initializeApp({projectId}));
    const ui = createInterface({input:process.stdin, output:process.stdout});
    try {
        console.log('\nPhone as a Second Monitor · ' + (live ? 'LIVE SUPPORT' : 'SANDBOX SUPPORT'));
        let input = (await ui.question('Purchase email or Stripe payment ID (pi_): ')).trim();
        if (validEmail(input)) {
            const sessions = [...pages(reader, '/v1/checkout/sessions', {'customer_details[email]':input, status:'complete'})]
                .filter(s => s.livemode === live && s.payment_status === 'paid' && s.mode === 'payment' &&
                    s.customer_details?.email?.toLowerCase() === input.toLowerCase() && /^pi_[a-zA-Z0-9]+$/.test(s.payment_intent));
            if (!sessions.length) throw Error('No matching purchases. Search the receipt number in Stripe Dashboard and use its payment ID.');
            sessions.forEach((s,i) => console.log((i+1) + '. ' + new Date(s.created*1000).toISOString().slice(0,19).replace('T',' ') + ' UTC   ' + s.payment_intent));
            const choice = (await ui.question('Select the matching payment number: ')).trim();
            if (!/^[1-9][0-9]*$/.test(choice) || !sessions[Number(choice)-1]) throw Error('No payment selected.');
            input = sessions[Number(choice)-1].payment_intent;
        }
        const purchase = verifyPurchase(reader, catalog, live, input);
        console.log('Verified lifetime purchase on ' + purchase.date + '. Original checkout email: ' + purchase.email);
        if (purchase.receiptNumber) console.log('Stripe receipt: ' + purchase.receiptNumber);
        const action = (await ui.question('1. Prepare mailbox verification\n2. Issue replacement after a verified reply\nChoose 1 or 2 (Enter to cancel): ')).trim();
        if (action !== '1' && action !== '2') return;
        const response = action === '2' ? await ui.question('Verification code returned by the purchaser: ') : undefined;
        // Repeat the Stripe eligibility check immediately before the write.
        const current = verifyPurchase(reader, catalog, live, input);
        const result = await replaceAccess(db, current, response);
        if (action === '1') {
            await prepareMessage(ui, current.email, 'Verify your Phone as a Second Monitor recovery request',
                'Reply to support with this verification code within 30 minutes: ' + result.proof +
                '\nIf you did not request a replacement, you can ignore this message. Your license is still active.');
        } else {
            await prepareMessage(ui, current.email, 'Your replacement recovery code',
                'Open Phone as a Second Monitor and choose Restore with a recovery code. Paste this code and select Restore license.\n\n' +
                result.code + '\n\nSave this code in your password manager.');
        }
    } finally { ui.close(); await db.terminate(); }
}

module.exports = {verifyPurchase, replaceAccess, stripeReader};
if (require.main === module) main().catch(error => { console.error(error.message); process.exitCode = 1; });
