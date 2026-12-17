// Local host for the same license and webhook handlers used by the website edition.
const {spawn, execFileSync} = require('node:child_process');
const {createRequire} = require('node:module');
const {createInterface} = require('node:readline');
const {once} = require('node:events');
const path = require('node:path');
const {existsSync} = require('node:fs');
const root = path.resolve(__dirname, '..');
const billing = createRequire(path.join(root, 'Billing/index.js'));
const catalog = require('../build/stripe-test.json');
const profile = 'phone-as-monitor';
const sandboxAccount = 'acct_1UfbXiL5k4uog4rZ';
const bundledCLI = path.join(root, 'build/deps/stripe-sandbox-cli');
const cli = existsSync(bundledCLI) ? bundledCLI : 'stripe';
const cliArgs = ['--project-name', profile, '--color', 'off'];
const project = 'demo-phone-monitor-sandbox';
const host = '127.0.0.1';
const port = 18651;
const events = ['checkout.session.completed', 'checkout.session.async_payment_succeeded', 'charge.refunded', 'charge.dispute.created', 'charge.dispute.closed'];

function get(endpoint) {
    const output = execFileSync(cli, ['get', endpoint, '--confirm', ...cliArgs], {encoding:'utf8', timeout:25000, stdio:['ignore', 'pipe', 'pipe']});
    return JSON.parse(output.slice(output.indexOf('{')));
}

async function main() {
    if (process.env.FIRESTORE_EMULATOR_HOST !== host + ':18652' || process.env.GCLOUD_PROJECT !== project) {
        throw Error('Start the local Firestore emulator with Start Sandbox.command.');
    }
    if (process.env.STRIPE_API_KEY || catalog.mode !== 'test' || catalog.account !== sandboxAccount || get('/v1/account').id !== sandboxAccount) {
        throw Error('Select the PhoneAsASecondMonitor sandbox in the phone-as-monitor Stripe CLI profile.');
    }
    const link = get('/v1/payment_links/' + catalog.id);
    const items = get('/v1/payment_links/' + catalog.id + '/line_items').data;
    const price = items[0]?.price;
    if (link.id !== catalog.id || link.livemode !== false || !link.active || !link.url.startsWith('https://buy.stripe.com/test_') ||
        items.length !== 1 || items[0].quantity !== 1 || price?.id !== catalog.price || price.currency !== 'eur' || price.unit_amount !== 699 || price.type !== 'one_time') {
        throw Error('The dedicated sandbox must contain the active EUR 6.99 lifetime checkout.');
    }
    process.env.DISPLAY_PAYMENT_LINK_ID = link.id;
    process.env.DISPLAY_PAYMENT_LINK_URL = link.url;
    const express = billing('express');
    const app = express();
    const {displayWebhook, displayLicense} = billing('./index.js');
    let ready = false;
    app.use(express.json({limit:'1mb', verify:(req, res, body) => { req.rawBody = body; }}));
    app.get('/health', (req, res) => res.status(ready ? 200 : 503).json({service:'phone-monitor-sandbox', account:catalog.account, supportRecovery:1, ready}));
    app.post('/api/license', (req, res) => ready ? displayLicense(req, res) : res.sendStatus(503));
    app.post('/api/stripe', (req, res) => ready ? displayWebhook(req, res) : res.sendStatus(503));
    const server = app.listen(port, host);
    await once(server, 'listening');
    const listener = spawn(cli, ['listen', ...cliArgs, '--events', events.join(','), '--forward-to', 'http://' + host + ':' + port + '/api/stripe'], {stdio:['ignore', 'pipe', 'pipe']});
    const timeout = setTimeout(() => {
        console.error('Stripe did not connect. Check your network and the phone-as-monitor CLI login.');
        listener.kill();
    }, 60000);
    for (const stream of [listener.stderr, listener.stdout]) {
        createInterface({input:stream}).on('line', line => {
            const secret = line.match(/\bwhsec_[a-zA-Z0-9]+/);
            if (secret) {
                process.env.DISPLAY_WEBHOOK_SECRET = secret[0];
                ready = true;
                clearTimeout(timeout);
                console.log('Ready for sandbox purchases. Keep this service running while testing.');
            }
        });
    }
    const stop = () => listener.kill();
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
    try {
        await once(listener, 'exit');
        if (!ready) throw Error('The Stripe sandbox event listener could not start.');
    } finally {
        clearTimeout(timeout);
        ready = false;
        server.closeAllConnections();
        server.close();
        await billing('firebase-admin/firestore').getFirestore().terminate();
    }
}
main().catch(error => {
    // Stripe CLI subprocess diagnostics may contain credentials. Print only our own errors.
    console.error(error.cmd ? 'Stripe CLI request failed. Check the phone-as-monitor login and network connection.' : error.message);
    process.exitCode = 1;
});
