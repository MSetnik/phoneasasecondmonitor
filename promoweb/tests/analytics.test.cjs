const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { createRequire } = require('node:module');
const { chromium } = createRequire(path.resolve(__dirname, '../../windows/tests/package.json'))('playwright-core');

const origin = 'https://phoneasasecondmonitor.app';
const measurementId = 'G-6CFXSBG6F5';
const headers = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*' };

test('the production tag respects consent and sends one sanitized page view', { timeout: 60000 }, async t => {
  const browser = await chromium.launch({ channel: 'chrome' });
  t.after(() => browser.close());
  const context = await browser.newContext({ serviceWorkers: 'block', reducedMotion: 'reduce' });
  const external = [];
  const hits = [];
  const downloadReceived = Promise.withResolvers();

  await context.route('**/*', async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin === origin) {
      if (url.pathname.startsWith('/get/')) return route.fulfill({ status: 204 });
      const file = url.pathname === '/' ? 'index.html' : url.pathname;
      return route.fulfill({ path: path.join(__dirname, '../public', file) });
    }
    external.push(url);
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });

    // Fetch only public scripts. All collection, installation and download requests end locally.
    if ((url.origin === 'https://www.gstatic.com' && /^\/firebasejs\/[\d.]+\/firebase-(?:app|analytics)\.js$/.test(url.pathname)) ||
        (url.origin === 'https://www.googletagmanager.com' && url.pathname === '/gtag/js')) {
      const response = await fetch(url, { redirect: 'error' });
      assert.equal(response.status, 200);
      return route.fulfill({ body: await response.text(), contentType: 'text/javascript', headers });
    }
    if (url.hostname === 'firebase.googleapis.com') {
      return route.fulfill({ json: { appId: '1:719241945117:web:15afaf27ce536c5758a6f4', measurementId }, headers });
    }
    if (url.hostname === 'firebaseinstallations.googleapis.com') {
      return route.fulfill({
        json: { fid: request.postDataJSON().fid, refreshToken: 'fixture', authToken: { token: 'fixture', expiresIn: '604800s' } },
        headers
      });
    }
    if (url.pathname === '/g/collect') {
      for (const line of (request.postData() || '').split(/\r?\n/)) {
        const hit = { ...Object.fromEntries(url.searchParams), ...Object.fromEntries(new URLSearchParams(line)) };
        hits.push(hit);
        if (hit.en === 'download_click') downloadReceived.resolve();
      }
      return route.fulfill({ status: 204, headers });
    }
    return route.abort();
  });

  const page = await context.newPage();
  const campaign = origin + '/?utm_source=test&utm_medium=referral';
  await page.goto(campaign + '&token=private-test-value#private-fragment');
  assert.equal(external.length, 0);
  await page.getByRole('button', { name: 'Decline', exact: true }).click();
  await page.reload();
  await page.locator('.step[data-panel="touch"]').click();
  assert.equal(external.length, 0);

  await page.locator('.analytics-settings').click();
  await page.getByRole('button', { name: 'Allow analytics' }).click();
  // Exercise the real link's event handler without opening the native Save dialog.
  await page.locator('#pricing a[href$="/get/windows"]').evaluate(link => {
    link.addEventListener('click', event => event.preventDefault(), { once: true });
    link.click();
  });
  await downloadReceived.promise;
  assert.deepEqual(hits.filter(hit => hit.en === 'page_view').map(hit => hit.dl), [campaign]);
  const downloads = hits.filter(hit => hit.en === 'download_click');
  assert.equal(downloads.length, 1);
  assert.equal(downloads[0].tid, measurementId);
  assert.equal(downloads[0]['ep.download_platform'], 'windows');
  assert.equal(downloads[0]['ep.cta_location'], 'pricing');
  assert.doesNotMatch(JSON.stringify(hits), /private-test-value|private-fragment/);

  await page.locator('.analytics-settings').click();
  await Promise.all([
    page.waitForEvent('load'),
    page.getByRole('button', { name: 'Decline', exact: true }).click()
  ]);
  assert(!(await context.cookies()).some(cookie => cookie.name.startsWith('_ga')));
  const afterWithdrawal = external.length;
  await page.reload();
  assert.equal(external.length, afterWithdrawal);
});
