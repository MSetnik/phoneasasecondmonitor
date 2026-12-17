// Render the press artwork from the release's English native captures and real viewer UI.
// Uses the same Chrome and Playwright installation as the web integration tests.
const { createRequire } = require('node:module');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const http = require('node:http');
const { once } = require('node:events');
const { chromium } = createRequire(path.join(__dirname, '../windows/tests/package.json'))('playwright-core');
const root = path.join(__dirname, 'public');
const output = path.join(__dirname, '../out/promo-render');
fs.mkdirSync(output, { recursive: true });

async function verifySite(browser) {
  const mime = {'.html':'text/html', '.css':'text/css', '.js':'text/javascript', '.png':'image/png',
    '.svg':'image/svg+xml', '.webp':'image/webp', '.ttf':'font/ttf', '.woff2':'font/woff2', '.zip':'application/zip'};
  const server = http.createServer((req, res) => {
    const name = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
    const file = path.resolve(root, '.' + (name === '/' ? '/index.html' : name));
    if (!file.startsWith(root + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
      res.writeHead(404).end(); return;
    }
    res.setHeader('Content-Type', mime[path.extname(file)] || 'application/octet-stream');
    if (req.method === 'HEAD') res.end();
    else fs.createReadStream(file).pipe(res);
  });
  server.listen(0,'127.0.0.1');
  await once(server, 'listening');
  const home = 'http://127.0.0.1:' + server.address().port + '/';
  try {
    for (const width of [1440, 1024, 768, 760, 390, 320]) {
      const page = await browser.newPage({viewport:{width,height:900},reducedMotion:'reduce'});
      page.setDefaultTimeout(12000);
      const errors = [];
      page.on('pageerror', error => errors.push(error.message));
      page.on('response', response => { if (response.status() >= 400) errors.push(response.url() + ' ' + response.status()); });
      await page.goto(home);
      await page.getByRole('button',{name:'Decline',exact:true}).click();
      await page.evaluate(() => document.fonts.ready);
      assert(await page.getByRole('heading',{name:'Use your phone as a second monitor.'}).isVisible());
      const downloads = await page.locator('a[download]').all();
      assert.equal(downloads.length, 4);
      assert(await page.getByRole('link',{name:'Download for Mac',exact:true}).first().isVisible());
      for (const link of downloads) {
        const href = await link.getAttribute('href');
        const filename = await link.getAttribute('download');
        const platform = filename.endsWith('.zip') ? 'mac' : 'windows';
        assert.equal(href, 'https://phoneasasecondmonitor.app/get/' + platform);
        assert.equal(filename, platform === 'mac' ? 'Phone-as-a-Second-Monitor-1.0.zip' : 'Phone-as-a-Second-Monitor-Windows-x64-Setup.exe');
      }
      await page.locator('.hero-image img').evaluate(image => image.decode());
      assert(await page.evaluate(() => document.fonts.check('700 80px "DM Sans"')));
      const cta = await page.locator('.hero .primary').boundingBox();
      assert(cta.y + cta.height < 700);
      if (width === 1440 || width === 390) {
        await page.screenshot({path:path.join(output,'Promo-'+width+'.png')});
        await page.screenshot({path:path.join(output,'Promo-full-'+width+'.png'), fullPage:true});
      }
      const fits = () => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);
      assert(await fits(), 'Home overflows at ' + width);
      const tourLink = page.getByRole('link',{name:'How it works',exact:true});
      if (await tourLink.isVisible()) {
        await tourLink.click();
        await page.waitForURL('**/#setup');
      } else {
        await page.locator('#setup').scrollIntoViewIfNeeded();
      }
      for (const name of ['Pairing','Desktop','Touch','Setup']) {
        const button = page.getByRole('button',{name,exact:true});
        await button.click();
        assert.equal(await button.getAttribute('aria-pressed'),'true');
        assert.equal(await page.locator('.step[aria-pressed="true"]').count(), 1);
        assert.equal(await page.locator('.preview-panel:visible').count(), 1);
        const target = page.locator('#' + await button.getAttribute('aria-controls'));
        assert(await target.isVisible());
        const shot = target.locator('img');
        if (await shot.count()) await shot.evaluate(image => image.decode());
        if (name === 'Desktop') {
          const note = page.locator('.note-window');
          const wallpapers = await target.locator('.display').evaluateAll(screens =>
            screens.map(screen => getComputedStyle(screen).backgroundImage));
          assert.equal(wallpapers.length, 2);
          assert.match(wallpapers[0], /alpine-desktop\.webp/);
          assert.equal(wallpapers[0], wallpapers[1]);
          assert(await page.locator('.mac-display .note-window').isVisible());
          await page.getByRole('button',{name:'Move window to phone'}).click();
          assert(await page.locator('.phone-display .note-window').isVisible());
          const phone = page.locator('.phone-display');
          const phoneBounds = await phone.boundingBox();
          const noteBounds = await note.boundingBox();
          const phoneBar = await phone.locator('.menu-strip').boundingBox();
          assert(noteBounds.y >= phoneBar.y + phoneBar.height, JSON.stringify({width, phoneBounds, noteBounds, phoneBar}));
          assert(noteBounds.y + noteBounds.height <= phoneBounds.y + phoneBounds.height);
          assert.equal(await page.locator('#workspace-status').innerText(), 'Shot list on the phone');
          assert.equal(await note.count(), 1);
          if (width === 1440 || width === 390)
            await target.screenshot({path:path.join(output,'Promo-desktop-preview-'+width+'.png')});
          await page.getByRole('button',{name:'Move back to Mac'}).click();
          assert(await page.locator('.mac-display .note-window').isVisible());
        }
        if (name === 'Touch') {
          const screen = target.locator('.viewer-frame');
          const wallpaper = await page.locator('.mac-display').evaluate(mac => getComputedStyle(mac).backgroundImage);
          assert.equal(await screen.evaluate(frame => getComputedStyle(frame).backgroundImage), wallpaper);
          assert.equal(await screen.evaluate(frame => getComputedStyle(frame).backgroundSize), 'cover');
          const bounds = await screen.boundingBox();
          assert(Math.abs(bounds.width / bounds.height - 16 / 9) < .01);
          const bar = await screen.locator('.menu-strip').boundingBox();
          assert.equal(bar.y, bounds.y);
          assert.equal(bar.width, bounds.width);
          const menu = target.locator('#touch-menu');
          assert(await menu.isHidden());
          await page.getByRole('button',{name:'Open touch menu'}).click();
          assert(await menu.isVisible());
          const edge = page.getByRole('button',{name:'Toggle the example touch menu'});
          assert.equal(await edge.getAttribute('aria-expanded'), 'true');
          if (width === 1440 || width === 390)
            await target.screenshot({path:path.join(output,'Promo-touch-preview-'+width+'.png')});
          await edge.focus();
          await page.keyboard.press('Enter');
          assert.equal(await edge.getAttribute('aria-expanded'), 'false');
          assert(await menu.isHidden());
        }
      }
      await page.getByText('How does the 20-minute demo work?',{exact:true}).click();
      assert(await page.locator('details[open]').isVisible());
      assert(await page.locator('#pricing').getByText('€6.99',{exact:true}).isVisible());
      for (const name of ['Support','Privacy']) {
        await page.getByRole('link',{name,exact:true}).last().click();
        await page.getByRole('heading',{name:name === 'Support' ? 'Setup and pairing help' : 'Privacy policy',exact:true}).waitFor();
        assert(await fits(), name+' overflows at '+width);
        await page.goBack();
      }
      assert.deepEqual(errors, []);
      await page.close();
    }
    const motion = await browser.newPage({viewport:{width:390,height:844},reducedMotion:'no-preference'});
    try {
      await motion.goto(home);
      await motion.getByRole('button',{name:'Decline',exact:true}).click();
      await motion.locator('.devices').scrollIntoViewIfNeeded();
      await motion.waitForFunction(() => {
        const departing = document.querySelector('.mac-display .note-window[aria-hidden="true"]');
        if (!departing) return false;
        const moving = departing.getBoundingClientRect();
        return moving.left < document.querySelector('.mac-display').getBoundingClientRect().right &&
          moving.right > document.querySelector('.phone-display').getBoundingClientRect().left;
      });
      const caption = motion.locator('#workspace-status');
      for (let cycle = 0; cycle < 2; cycle++) {
        await caption.filter({hasText:'Shot list on the phone'}).waitFor();
        await caption.filter({hasText:'Shot list on the Mac'}).waitFor();
      }
      await motion.getByRole('button',{name:'Pause animation'}).click();
      assert.equal(await motion.locator('.note-window').count(), 1);
      assert(await motion.locator('.mac-display .note-window').isVisible());
      await motion.clock.install();
      await motion.clock.runFor(6000);
      assert.equal(await caption.innerText(), 'Shot list on the Mac');
      await motion.getByRole('button',{name:'Resume animation'}).click();
      await caption.filter({hasText:'Shot list on the phone'}).waitFor();
      await motion.getByRole('button',{name:'Move back to Mac'}).click();
      await motion.getByRole('button',{name:'Resume animation'}).click();
      await caption.filter({hasText:'Shot list on the Mac'}).waitFor();
      await caption.filter({hasText:'Shot list on the phone'}).waitFor();
    } finally {
      await motion.close();
    }

    const plain = await browser.newPage({javaScriptEnabled:false,viewport:{width:390,height:844}});
    await plain.goto(home);
    assert.equal(await plain.locator('.preview-panel:visible').count(),4);
    assert(await plain.locator('#touch-menu').isVisible());
    assert.equal(await plain.locator('a[download]:visible').count(),4);
    assert.equal(await plain.locator('.touch-action:visible,.move-action:visible,.edge-target:visible').count(),0);
    await plain.close();

    const social = await browser.newPage({viewport:{width:1200,height:630},reducedMotion:'reduce'});
    await social.goto(home);
    await social.getByRole('button',{name:'Decline',exact:true}).click();
    await social.addStyleTag({content:`
      .mast {position:absolute;top:25px;left:0;right:0;padding:0;}
      .mast-inner {justify-content:center;padding:0;min-height:34px;border:0;background:transparent;box-shadow:none;backdrop-filter:none}
      .mast nav,.mast .nav-download,.hero .actions,.hero-terms,.hero .intro,.hero-image figcaption {display:none}
      .hero-copy {padding:83px 30px 0}.hero h1 {font-size:77px;line-height:.99}
      .hero-image {width:925px;max-width:925px;margin:18px auto 0}
    `});
    await social.evaluate(async()=>{await document.fonts.ready;await document.querySelector('.hero-image img').decode();});
    await social.screenshot({path:path.join(root,'assets/social-card.png')});
    await social.close();
  } finally {
    server.closeAllConnections();
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
}

async function main() {
  const browser = await chromium.launch({channel:'chrome',headless:true});
  try {
    if (!process.argv.includes('--site-only')) {
      require('node:child_process').execFileSync('python3',[path.join(__dirname,'../macosappstore/render-store.py')],{stdio:'inherit'});
    }
    await verifySite(browser);
    console.log('Website verified on desktop, tablet and mobile.');
  } finally {
    await browser.close();
  }
}
main().catch(error => {console.error(error); process.exitCode = 1;});
