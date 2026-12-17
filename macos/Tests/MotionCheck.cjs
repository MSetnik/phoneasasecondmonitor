// Run on a Mac with Chrome. The test host auto-approves only generated images on loopback.
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const assert = require('node:assert/strict');

async function run(browser, target) {
  const host = spawn(process.env.MOTION_HOST || './build/MotionHost.app/Contents/MacOS/MotionHost',
    [], {stdio: ['ignore', 'pipe', 'inherit']});
  const page = await browser.newPage({viewport: {width: 904, height: 756}, deviceScaleFactor: 2, isMobile: true, hasTouch: true});
  try {
    const [data] = await Promise.race([once(host.stdout, 'data'),
      once(host, 'exit').then(() => { throw Error('Motion host stopped before pairing'); })]);
    const url = data.toString().match(/VIEWER (\S+)/)[1];
    let verifiedPassword = false, keyboardHTTP = 0, touchHTTP = 0;
    host.stdout.on('data', chunk => { if (chunk.toString().includes('PASSWORD_CHECK_OK')) verifiedPassword = true; });
    page.on('request', req => {
      const path = new URL(req.url()).pathname;
      if (path === '/keyboard') keyboardHTTP++;
      if (path === '/touch') touchHTTP++;
    });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.addInitScript(() => {
      const Base = window.RTCPeerConnection;
      window.RTCPeerConnection = class extends Base {
        constructor(...options) {
          super(...options);
          window.testPeer = this;
          this.addEventListener('datachannel', event => {
            const channel = event.channel, commands = new Map();
            if (channel.label !== 'keyboard') return;
            const send = channel.send.bind(channel);
            window.testInput = {sent: [], confirmed: [], inFlight: 0, peak: 0};
            const input = window.testInput;
            channel.send = data => {
              const msg = JSON.parse(data);
              if (msg.kind === 'touch' && window.edgeTaps) {
                const touch = JSON.parse(msg.body);
                if (touch.action === 'tap') window.edgeTaps.push([touch.x, touch.y]);
              }
              if (msg.kind === 'touch' && window.gestureLog) window.gestureLog.push(JSON.parse(msg.body).action);
              if (msg.kind === 'touch' && window.holdReplies) {
                const seq = JSON.parse(msg.body).sequence;
                commands.set(msg.id, seq); input.sent.push(seq);
                input.peak = Math.max(input.peak, ++input.inFlight);
              }
              send(data);
            };
            channel.addEventListener('message', event => {
              const reply = JSON.parse(event.data);
              if (!commands.has(reply.id)) return;
              event.stopImmediatePropagation();
              setTimeout(() => {
                if (reply.status === 204) input.confirmed.push(commands.get(reply.id));
                input.inFlight--;
                commands.delete(reply.id);
                channel.onmessage(event);
              }, 150);
            }, true);
          });
        }
        async getStats(...args) {
          const report = await super.getStats(...args);
          if (!window.testQueue) return report;
          const replacement = new Map(report);
          report.forEach(s => {
            if (s.kind === 'video' && s.type === 'inbound-rtp') {
              const queue = window.testQueue;
              if (queue.last != null) queue.delay += (s.jitterBufferEmittedCount - queue.last) * queue.extra;
              queue.last = s.jitterBufferEmittedCount;
              const sample = {...s, jitterBufferDelay:s.jitterBufferDelay + queue.delay};
              if (queue.pipelined) {
                sample.totalDecodeTime = s.totalDecodeTime + 0.035 * s.framesDecoded;
                // One missing frame per second must not cause a decoder reconfiguration.
                sample.framesDropped = Math.floor(s.framesDecoded / 60);
                sample.framesReceived = s.framesDecoded + sample.framesDropped;
                queue.samples++;
              }
              replacement.set(s.id, sample);
            }
          });
          return replacement;
        }
      };
    });
    await page.goto(url);
    await page.locator('#connectionOptions summary').click();
    assert.deepEqual(await page.locator('#fps option').evaluateAll(opts => opts.map(o=>o.value)), ['auto','120','90','60']);
    await page.locator('#fps').selectOption(String(target));
    await page.reload();
    assert.equal(await page.locator('#fps').inputValue(), String(target));
    await page.goto(url);
    await page.locator('form button').click();
    await page.waitForFunction(() => document.querySelector('#movie').style.opacity === '1', null, {timeout: 18000});
    await page.getByRole('button', {name:'Options'}).click();
    async function sample() {
      return page.evaluate(async () => {
        const stats = await window.testPeer.getStats();
        const track = [...stats.values()].find(item => item.type === 'inbound-rtp' && item.kind === 'video');
        return {codec:stats.get(track.codecId).mimeType, decoded:track.framesDecoded, width:track.frameWidth,
          height:track.frameHeight, time:performance.now()};
      });
    }
    await page.waitForTimeout(2500);
    const before = await sample();
    await page.waitForTimeout(4000);
    const after = await sample();
    const fps = 1000 * (after.decoded - before.decoded) / (after.time - before.time);
    console.log(target + ' FPS target: ' + fps.toFixed(1) + ' decoded FPS, ' + JSON.stringify(after));
    assert.equal(after.codec, 'video/H264');
    const expectedWidth = 1292;
    assert.equal(after.width, expectedWidth);
    assert.equal(after.height, 1080);
    assert.deepEqual(await page.locator('#quality option').allTextContents(), ['Low','Balanced','High']);
    assert.equal(await page.locator('#quality option:checked').textContent(), 'Balanced');
    assert.equal(await page.locator('#latencyTest, #latencyResult, #rate').count(), 0);
    assert(fps > target * 0.88 && fps < target * 1.08);
    if (target === 60) {
      assert.equal(await page.locator('#interfaceSize').inputValue(), '960');
      await page.locator('#quality').selectOption('sharp1440');
      await page.waitForFunction(() => { const m=document.querySelector('#movie'); return m.videoWidth===1722 && m.videoHeight===1438; });
      await page.locator('#interfaceSize').selectOption('800');
      // Every encoded frame must fit inside the actual 2x Retina backing.
      await page.waitForFunction(() => document.querySelector('#movie').videoWidth === 1600);
      assert.equal(await page.evaluate(() => localStorage.getItem('galaxy-display-desktop-points')), '800');
      await page.locator('#interfaceSize').selectOption('1280');
      await page.locator('#quality').selectOption('fast');
      await page.waitForFunction(() => document.querySelector('#movie').videoHeight === 900);
      assert.equal(await page.evaluate(() => localStorage.getItem('galaxy-display-quality')), 'fast');
      await page.locator('#interfaceSize').selectOption('960');
      await page.locator('#quality').selectOption('sharp');
      await page.waitForFunction(width => document.querySelector('#movie').videoWidth === width, expectedWidth);
    }
    if (target === 60) {
      await page.getByRole('button', {name:'Options'}).click();
      await page.evaluate(() => { window.holdReplies = true; });
      for (let i = 0; i < 8; i++) await page.mouse.click(200 + i * 5, 250);
      await page.waitForFunction(() => testInput.confirmed.length === 8);
      const input = await page.evaluate(() => testInput);
      assert(input.peak > 4 && input.peak <= 16);
      assert.equal(touchHTTP, 0);
      assert.deepEqual(input.confirmed, input.sent);
      assert.equal(new Set(input.sent).size, 8);
      await page.evaluate(() => { window.holdReplies = false; window.gestureLog = []; });
      const cdp = await page.context().newCDPSession(page);
      const finger = (type, y) => cdp.send('Input.dispatchTouchEvent',
        {type, touchPoints:y == null ? [] : [{x:220, y}]});
      await finger('touchStart', 260);
      assert(await page.locator('#contact').isVisible());
      assert.deepEqual(await page.evaluate(() => gestureLog), ['point']);
      await finger('touchEnd');
      assert(await page.locator('#contact').isHidden());
      assert.deepEqual(await page.evaluate(() => gestureLog), ['point','tap']);
      await page.evaluate(() => { gestureLog.length = 0; });
      await finger('touchStart', 270); await finger('touchMove', 230); await finger('touchEnd');
      const swipe = await page.evaluate(() => gestureLog);
      assert(swipe[0] === 'point' && swipe.includes('scroll') && !swipe.includes('tap'));
      await page.evaluate(() => { gestureLog.length = 0; });
      await finger('touchStart', 270); await finger('touchCancel');
      assert.deepEqual(await page.evaluate(() => gestureLog), ['point']);
      assert(await page.locator('#contact').isHidden());
      // A pipelined decoder can take 35 ms per frame while delivering all 60 FPS.
      await page.evaluate(() => { window.testQueue = {pipelined:true, samples:0, extra:0, delay:0}; });
      await page.waitForFunction(() => window.testQueue.samples >= 5);
      assert.equal(await page.locator('#movie').evaluate(el => el.videoWidth), expectedWidth);
      // Inject receiver buffer growth, then verify the actual encoded track recovers.
      await page.evaluate(() => { window.testQueue = {extra:0.12, delay:0}; });
      await page.waitForFunction(width => document.querySelector('#movie').videoWidth < width, after.width, {timeout:12000});
      // Recovery must keep working once the user stops scrolling to read text.
      await page.route('**/video-status', async route => {
        const response = await route.fetch();
        const values = (await response.text()).split(',');
        values[2] = '0';
        await route.fulfill({response, body:values.join(',')});
      });
      await page.evaluate(() => { window.testQueue.extra = 0; });
      await page.waitForFunction(width => document.querySelector('#movie').videoWidth === width, after.width, {timeout:30000});
      await page.getByRole('button', {name:'Options'}).click();
      await page.unroute('**/video-status');
      console.log('Passed ordered burst input, adaptive resolution and static desktop recovery');
    }
    await page.getByRole('button', {name:'Keyboard',exact:true}).click();
    await page.getByRole('button', {name:'Enter password'}).click();
    const secure = page.locator('#passwordTyping');
    assert.equal(await secure.evaluate(el=>el===document.activeElement && el.type==='password'),true);
    await page.keyboard.insertText('Ča');
    await secure.evaluate(el=>{
      el.dispatchEvent(new CompositionEvent('compositionstart'));
      el.value += '🔒';
      el.dispatchEvent(new InputEvent('input',{isComposing:true}));
      el.dispatchEvent(new CompositionEvent('compositionend',{data:'🔒'}));
      el.dispatchEvent(new InputEvent('input',{inputType:'insertCompositionText',data:'🔒'}));
    });
    await page.keyboard.insertText('9');
    assert.equal(await secure.inputValue(),'\u200b');
    await page.keyboard.press('Backspace');
    await page.keyboard.insertText('7');
    await page.keyboard.press('Enter');
    await page.locator('#keyboardBar').waitFor({state:'hidden'});
    assert(verifiedPassword && keyboardHTTP === 0, 'Secure entry failed or used HTTP');
    if (target === 60) {
      await page.getByRole('button', {name:'Options'}).click();
      await page.locator('#interfaceSize').selectOption('960');
      await page.getByRole('button', {name:'Options'}).click();
      for (const [width, height] of [[960,384], [384,960]]) {
        await page.setViewportSize({width, height});
        await page.waitForFunction(([w,h]) => {
          const v = document.querySelector('#movie'), bounds = v.getBoundingClientRect();
          return bounds.left === 0 && bounds.top === 0 && bounds.width === w && bounds.height === h &&
            getComputedStyle(v).objectFit === 'fill' && v.videoWidth === w * 2 && v.videoHeight === h * 2;
        }, [width, height]);
        await page.evaluate(() => { window.edgeTaps = []; });
        for (const [x,y] of [[2,2], [width-2,2], [width-2,height-2], [2,height-2]]) await page.mouse.click(x,y);
        await page.waitForFunction(() => window.edgeTaps.length === 4);
        const taps = await page.evaluate(() => window.edgeTaps);
        for (const [i, [x,y]] of taps.entries()) {
          assert(Math.abs(x - (i === 1 || i === 2 ? 1 : 0)) < 0.01);
          assert(Math.abs(y - (i >= 2 ? 1 : 0)) < 0.01);
        }
      }
      console.log('Passed edge-to-edge video and four-corner touch in both orientations');
    }
    await page.getByRole('button', {name:'Options'}).click();
    await page.setViewportSize({width: 756, height: 904});
    await page.waitForFunction(() => { const v=document.querySelector('#movie'); return v.videoHeight > v.videoWidth; });
    await page.getByRole('button', {name:'Keyboard',exact:true}).click();
    await page.getByRole('button', {name:'Enter password'}).click();
    await page.evaluate(() => window.testPeer.close());
    await page.waitForFunction(() => document.querySelector('#movie').hidden);
    await page.waitForFunction(height => document.querySelector('#picture').naturalHeight === height, expectedWidth);
    assert.equal(await page.locator('#picture').evaluate(el => getComputedStyle(el).objectFit), 'fill');
    assert(await page.locator('#keyboardBar').isHidden() && keyboardHTTP === 0);
    await page.getByRole('button',{name:'Options'}).click();
    await page.getByRole('button',{name:'Keyboard',exact:true}).click();
    await page.getByText(/To enter a password, wait for the secure video connection/).waitFor();
    assert(await page.locator('#startPassword').isHidden());
    assert(await page.locator('#keyboardBar').isHidden());
    if (target === 60) {
      await page.waitForFunction(() => document.querySelector('#movie').style.opacity === '1', null, {timeout:18000});
      console.log('Passed automatic WebRTC recovery');
    }
    await page.getByRole('button',{name:'Options'}).click();
    await page.getByRole('button', {name:'Disconnect'}).click();
    await page.locator('form').waitFor({state:'visible'});
    assert.deepEqual(errors, []);
    console.log('Passed rotation, JPEG recovery and disconnect');
  } finally {
    host.kill();
    await page.close();
  }
}

(async () => {
  const browser = await chromium.launch({channel:'chrome', headless:true});
  try { for (const target of [60, 120]) await run(browser, target); }
  finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode=1; });
