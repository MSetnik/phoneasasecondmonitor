// Browser integration for the shared viewer. Only generated frames and a memory-backed field are served.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const {chromium} = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const {execFileSync} = require('node:child_process');

async function run() {
  const resources = path.resolve(__dirname, '../Resources');
  let platform = 'macos', grant = 'test-grant', editable = true, value = '', lease = 0, beginDelay = 0;
  const gestures = [], shortcuts = [], errors = [];
  let trialDeadline = null, holdPair;
  function demoHeaders() {
    return trialDeadline === null ? {} : {'X-Demo-Remaining': String(Math.max(0, Math.ceil((trialDeadline - Date.now()) / 1000)))};
  }
  const assets = {'/':['viewer.html','text/html'], '/controls.js':['controls.js','text/javascript'],
    '/display-icon.png':['display-icon.png','image/png'], '/display.webmanifest':['display.webmanifest','application/manifest+json'],
    '/menu.js':['menu.js','text/javascript'], '/awake.mp4':['awake.mp4','video/mp4']};
  const server = http.createServer(async (req, res) => {
    function reply(code, body, headers = {}) { res.writeHead(code, headers); res.end(body); }
    if (assets[req.url]) {
      const [name, type] = assets[req.url];
      return reply(200, fs.readFileSync(path.join(resources, name)), {'Content-Type':type});
    }
    if (req.url === '/pair') {
      if (holdPair) await holdPair;
      return reply(200, 'paired', demoHeaders());
    }
    if (req.url === '/frame') {
      const headers = {...demoHeaders(), ...(grant ? {'X-Touch-Grant':grant} : {})};
      if (req.headers['x-drawn'] === '1') return reply(204, '', headers);
      return reply(200,'<svg xmlns="http://www.w3.org/2000/svg" width="320" height="240"><rect width="320" height="240" fill="#374c60"/></svg>',
        {...headers,'X-Frame':'1','Content-Type':'image/svg+xml'});
    }
    if (req.url === '/capabilities' && trialDeadline !== null && Date.now() >= trialDeadline) return reply(402);
    if (req.url === '/capabilities') return reply(200, JSON.stringify({platform,
      actions:['keyboard','keyboardShortcuts','rightClick','dock','missionControl','start','taskView']}),{'Content-Type':'application/json', ...demoHeaders()});
    if (req.url === '/leave') return reply(204);
    if (req.url !== '/touch' && req.url !== '/keyboard') return reply(404);
    if (req.headers['authorization'] !== 'Bearer paired' || !grant || req.headers['x-touch-grant'] !== grant) return reply(403);
    let raw=''; for await (const chunk of req) raw += chunk;
    const cmd = JSON.parse(raw);
    if (req.url === '/touch') { gestures.push(cmd.action); if (cmd.shortcut) shortcuts.push(cmd.shortcut); return reply(204); }
    if (cmd.action === 'begin') {
      if (beginDelay) await new Promise(resolve => setTimeout(resolve, beginDelay));
      if (editable) return reply(200,String(++lease));
    }
    if (!editable || cmd.lease !== String(lease)) return reply(409,'Select the text field again.');
    if (cmd.action === 'edit') value = value.slice(0,value.length-cmd.remove)+cmd.text;
    if (cmd.action === 'backspace') value = value.slice(0,-1);
    return reply(204);
  });
  await new Promise((ok,fail)=>server.once('error',fail).listen(Number(process.env.IME_PORT || 0),'127.0.0.1',ok));
  const url = 'http://' + (process.env.IME_CDP ? '10.0.2.2' : '127.0.0.1') + ':' + server.address().port;
  let browser;
  const wait = ms => new Promise(ok=>setTimeout(ok,ms));
  async function until(test) {
    for (let i=0; i<100; i++) { if (test()) return; await wait(30); }
    assert.fail('Expected state did not arrive');
  }
  try {
    browser = process.env.IME_CDP ? await chromium.connectOverCDP(process.env.IME_CDP) :
      await chromium.launch({channel:'chrome',headless:true});
    const page = process.env.IME_CDP ? browser.contexts()[0].pages()[0] :
      await browser.newPage({viewport:{width:734,height:583},isMobile:true,hasTouch:true});
    page.on('pageerror',e=>errors.push(e.message));
    const button = name => page.getByRole('button',{name,exact:true});
    const android = process.env.IME_CDP && await page.context().newCDPSession(page);
    async function tap(control) {
      if (!android) return control.tap();
      await control.scrollIntoViewIfNeeded();
      const {x,y,width,height} = await control.boundingBox();
      await android.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x:x+width/2,y:y+height/2}]});
      await android.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
    }
    // Keep the Mac's reply pending to verify that the trusted tap enters fullscreen first.
    const connect = page.getByRole('button',{name:'Connect device'});
    await page.bringToFront();
    await page.goto('about:blank');
    await page.goto(url + '/#12345678');
    await connect.waitFor();
    await page.waitForFunction(() => document.querySelector('#code').value.length === 8);
    await page.locator('.brand img').evaluate(img => img.decode());
    if (process.env.FULLSCREEN_CAPTURE) await page.screenshot({path:process.env.FULLSCREEN_CAPTURE});
    let approve;
    holdPair = new Promise(resolve => { approve = resolve; });
    await tap(connect);
    await page.waitForFunction(() => document.fullscreenElement === document.documentElement);
    assert(await page.locator('#stage').isHidden());
    approve();
    holdPair = null;
    await page.locator('#stage').waitFor();
    assert(await page.locator('#fullOffer').isHidden());
    await page.evaluate(() => document.exitFullscreen());
    assert(await page.locator('#fullOffer').isHidden());
    await page.reload();
    await page.locator('#fullStart').waitFor();
    await tap(page.locator('#fullStart'));
    await page.waitForFunction(() => document.fullscreenElement === document.documentElement);
    await page.locator('#fullOffer').waitFor({state:'hidden'});
    await tap(button('Options')); await tap(button('Disconnect'));
    await page.waitForFunction(() => !document.fullscreenElement);
    console.log('Verified trusted Connect tap, fullscreen before approval, deliberate exit, one-tap fullscreen after session restore, and disconnect.');
    if (process.env.FULLSCREEN_ONLY) return;
    if (!android) {
      await tap(connect);
      assert(await page.locator('#codeError').isVisible());
      await page.goto(url + '/#12345678');
      await page.waitForFunction(() => document.querySelector('#code').value === '12345678');
      await page.evaluate(() => {
        document.documentElement.requestFullscreen = () => Promise.reject(new Error('Browser denied fullscreen'));
      });
      await tap(connect);
      await page.locator('#fullStart').waitFor();
      await page.evaluate(() => { delete document.documentElement.requestFullscreen; });
      await tap(page.locator('#fullStart'));
      await page.waitForFunction(() => !!document.fullscreenElement);
      await tap(button('Options')); await tap(button('Disconnect'));
    }
    async function pair() {
      await page.goto(url + '/'); await page.locator('#code').fill('12345678');
      await page.locator('form button').click(); await page.locator('#stage').waitFor({state:'visible'});
      await button('Options').click();
    }
    await pair();
    await button('Keyboard').waitFor(); assert(await button('Show Dock').isVisible());
    assert(await button('Start menu').count()===0);
    await button('Right-click').click();
    await page.locator('#surface').click({position:{x:200,y:240}});
    await until(()=>gestures.includes('rightClick'));
    await page.locator('#surface').click({position:{x:200,y:240}});
    await until(()=>gestures.at(-1)==='tap');
    await button('Options').click(); await button('Right-click').click();
    await page.mouse.move(200,240); await page.mouse.down();
    await until(()=>gestures.at(-1)==='rightClick');
    assert(await page.locator('#feedback').isHidden());
    await page.locator('#surface').dispatchEvent('pointercancel',{pointerId:1,isPrimary:true});
    await page.mouse.up(); await page.mouse.click(200,240);
    await until(()=>gestures.at(-1)==='tap');
    assert.deepEqual(gestures.slice(-4),['rightClick','tap','rightClick','tap']);
    await page.mouse.move(200,240); await page.mouse.down(); await wait(520); await page.mouse.up();
    await until(()=>gestures.at(-1)==='rightClick');
    await page.mouse.down(); await wait(520); await page.mouse.move(245,240); await page.mouse.up();
    await until(()=>gestures.slice(-3).join(',')==='down,move,up');
    await button('Options').click(); await button('Show Dock').click(); await until(()=>gestures.at(-1)==='dock');
    await button('Options').click(); await button('Keyboard').click();
    const input = page.locator('#typing');
    assert(await input.evaluate(e=>e===document.activeElement));
    if (process.env.IME_ADB) {
      await wait(700);
      const state = execFileSync(process.env.IME_ADB,['-s','emulator-5582','shell','dumpsys','input_method'],{encoding:'utf8'});
      assert(/mInputShown=true|mIsInputViewShown=true/.test(state),'Android IME did not open');
      console.log('Android input method visible');
    }
    await input.fill('Čaj'); await until(()=>value==='Čaj');
    await input.fill('Čaj 🧋'); await until(()=>value==='Čaj 🧋');
    await input.fill('Čaj 🍵'); await until(()=>value==='Čaj 🍵');
    await input.fill('Č'); await until(()=>value==='Č');
    await input.fill(''); await until(()=>value==='');
    value='X'; await input.press('Backspace'); await until(()=>value==='');
    editable=false; await input.fill('z');
    await page.getByText('Select the text field again.').waitFor();
    assert.equal(value,''); assert(await input.evaluate(e=>e===document.activeElement));
    await button('Copy').click(); await until(()=>shortcuts.includes('copy'));
    editable=true; await page.locator('#surface').click({position:{x:200,y:240}});
    await page.waitForFunction(()=>document.querySelector('#keyStatus').textContent==='');
    await input.fill('Bok'); await button('Done').click(); await until(()=>value==='Bok');
    await page.locator('#keyboardBar').waitFor({state:'hidden'});
    await button('Options').click(); await button('Disconnect').click();
    platform='windows'; grant=''; await pair(); await button('Start menu').waitFor();
    assert(await button('Task View').isVisible() && await button('Show Dock').count()===0);
    assert(await button('Keyboard').isDisabled()); grant='new-grant';
    await page.waitForFunction(()=>!document.querySelector('#keyboard').disabled);
    await button('Start menu').click(); await until(()=>gestures.at(-1)==='start');
    if (!process.env.IME_CDP) {
      const ios = await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true,
        userAgent:'Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1'});
      await ios.addInitScript(() => {
        window.fieldFocusCount = 0;
        document.addEventListener('focusin', e => { if (e.target.id === 'typing') window.fieldFocusCount++; });
      });
      await ios.goto(url + '/#12345678');
      assert(await ios.locator('#setup #iosInstall').isVisible());
      await ios.locator('form button').click();
      const options = ios.getByRole('button',{name:'Options'}), keyboard = ios.locator('#keyboard');
      await options.click();
      assert(await ios.locator('#toolbar #iosInstall').isVisible());
      editable=false; beginDelay=200;
      await keyboard.click();
      assert(await ios.locator('#keyboardBar').isVisible());
      const receiver = await ios.locator('#typing').evaluate(e=>({width:e.offsetWidth,opacity:getComputedStyle(e).opacity}));
      assert(receiver.width <= 1 && receiver.opacity === '0');
      const gap = await ios.evaluate(() => {
        const v = window.visualViewport, bar = document.querySelector('#keyboardBar');
        Object.defineProperty(v,'height',{configurable:true,value:470});
        Object.defineProperty(v,'offsetTop',{configurable:true,value:18});
        v.dispatchEvent(new Event('resize'));
        const heightGap = Math.abs(bar.getBoundingClientRect().bottom - 488);
        Object.defineProperty(v,'offsetTop',{configurable:true,value:7});
        v.dispatchEvent(new Event('scroll'));
        return Math.max(heightGap,Math.abs(bar.getBoundingClientRect().bottom - v.offsetTop - v.height));
      });
      assert(gap < 2,'Shortcut bar missed the visual viewport edge');
      await ios.getByText('Select the text field again.').waitFor();
      assert.equal(await ios.evaluate(()=>window.fieldFocusCount),1);
      assert(await ios.locator('#typing').evaluate(e=>e===document.activeElement));
      value='existing';
      await ios.locator('#typing').fill('q'); assert.equal(value,'existing');
      await ios.locator('#primaryKey').click(); await ios.locator('#typing').fill('v');
      await until(()=>shortcuts.at(-1)==='paste');
      await ios.getByText('Select the text field again.').waitFor();
      await ios.evaluate(()=> {
        delete visualViewport.height; delete visualViewport.offsetTop;
        visualViewport.dispatchEvent(new Event('resize'));
      });
      await ios.locator('#keyboardBar').waitFor({state:'hidden'});
      assert.equal(value,'existing');
      editable=true;
      await options.click(); await keyboard.click();
      await ios.locator('#typing').fill('bok');
      await until(()=>value==='existingbok');
      await ios.locator('#typingDone').click();
      await ios.addInitScript(()=>Object.defineProperty(navigator,'standalone',{value:true}));
      await ios.reload();
      assert(await ios.locator('#iosInstall').isHidden() && await ios.locator('#full').isHidden());
      await ios.close();
    }
    if (!process.env.IME_CDP) {
      trialDeadline = Date.now() + 20 * 60000;
      const trialPage = await browser.newPage({viewport:{width:735,height:584}, isMobile:true, hasTouch:true});
      await trialPage.goto(url + '/#12345678');
      await trialPage.locator('form button').click();
      await trialPage.locator('#stage').waitFor();
      const badge = trialPage.locator('#demoClock');
      await badge.waitFor();
      assert.match(await badge.innerText(), /Free demo (20:00|19:59)/);
      assert.equal(await badge.evaluate(el => getComputedStyle(el).pointerEvents), 'none');
      const badgePosition = await badge.boundingBox();
      assert(badgePosition.y < 25 && badgePosition.x + badgePosition.width > 700);
      trialDeadline = Date.now() + 3000;
      await trialPage.reload();
      await trialPage.waitForFunction(() => /^Free demo 00:0[123]$/.test(document.querySelector('#demoClock').textContent));
      trialDeadline = null; // Lifetime unlock received while the display is active.
      await badge.waitFor({state:'hidden'});
      assert(await trialPage.locator('#stage').isVisible());
      trialDeadline = Date.now() + 1500;
      await badge.waitFor();
      await trialPage.getByRole('heading', {name:'Your free demo has ended'}).waitFor();
      assert(await trialPage.locator('#stage').isHidden());
      assert(await badge.isHidden());
      assert(await trialPage.locator('#form').isHidden());
      await trialPage.getByRole('button', {name:'Reconnect after unlocking'}).click();
      assert(await trialPage.locator('#form').isVisible());
      await trialPage.close();
    }
    assert.deepEqual(errors,[]);
    console.log('Passed conditional macOS/Windows menus, view-only, right click, shortcuts, live Unicode, IME replacements, focus loss and disconnect');
  } finally {
    if (browser && !process.env.IME_CDP) await browser.close();
    server.closeAllConnections(); server.close();
  }
}
run().then(()=>process.exit(0)).catch(e=>{console.error(e);process.exit(1)});
