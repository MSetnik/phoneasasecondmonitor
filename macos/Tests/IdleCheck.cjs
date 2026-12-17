// Measure the first changed pixel after the generated desktop has been stationary.
const {chromium} = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const {spawn} = require('node:child_process');
const {createInterface} = require('node:readline');
const {once} = require('node:events');
const assert = require('node:assert/strict');

async function run(rate) {
  const host = spawn(process.env.MOTION_HOST || './build/MotionHost.app/Contents/MacOS/MotionHost',
    ['--idle-probe'], {stdio:['pipe','pipe','inherit']});
  const lines = createInterface({input:host.stdout});
  let browser;
  try {
    const [line] = await once(lines, 'line', {signal:AbortSignal.timeout(8000)});
    const url = line.match(/VIEWER (\S+)/)[1];
    browser = await chromium.launch({channel:'chrome', headless:true});
    const page = await browser.newPage({viewport:{width:904,height:756}, deviceScaleFactor:2, isMobile:true, hasTouch:true});
    await page.addInitScript(() => localStorage.setItem('galaxy-display-idle-fps','10'));
    await page.route('**/video-status', route => route.continue({headers:{...route.request().headers(), 'x-idle-fps':'10'}}));
    await page.addInitScript(() => {
      const Native = window.RTCPeerConnection;
      window.RTCPeerConnection = class extends Native { constructor(...args) { super(...args); window.testPeer = this; } };
    });
    await page.goto(url);
    await page.locator('#connectionOptions summary').click();
    await page.locator('#fps').selectOption(String(rate));
    await page.locator('form button').click();
    await page.waitForFunction(() => document.querySelector('#movie').style.opacity === '1' &&
      document.querySelector('#surface').classList.contains('interactive'));
    if (rate > 60) {
      const decoded = () => page.evaluate(async () => [...(await testPeer.getStats()).values()]
        .find(s => s.type === 'inbound-rtp' && s.kind === 'video').framesDecoded);
      await page.waitForTimeout(2000);
      const start = performance.now(), before = await decoded();
      await page.waitForTimeout(3500);
      const fps = (await decoded() - before) * 1000 / (performance.now()-start);
      assert(fps > rate * .88 && fps < rate * 1.08);
      console.log('Stationary desktop at',rate,'FPS:',fps.toFixed(1),'decoded FPS with legacy idle setting');
      return;
    }
    await page.evaluate(() => {
      const movie = document.querySelector('#movie');
      const context = document.createElement('canvas').getContext('2d', {willReadFrequently:true});
      window.pixel = null;
      window.framesSeen = 0;
      function frame(time, meta) {
        framesSeen = meta.presentedFrames;
        context.drawImage(movie, 0, 0, 1, 1);
        const value = Number(context.getImageData(0, 0, 1, 1).data[0] > 128);
        if (window.pixel?.value !== value) window.pixel = {value, time:performance.timeOrigin + meta.expectedDisplayTime};
        movie.requestVideoFrameCallback(frame);
      }
      movie.requestVideoFrameCallback(frame);
      document.addEventListener('pointerup', e => { window.released = performance.timeOrigin + e.timeStamp; }, true);
    });
    await page.waitForFunction(() => window.pixel?.value === 0);
    const samples = {return:[], tap:[], scroll:[], moving:[]};
    const touch = await page.context().newCDPSession(page);
    const dispatch = (type, y) => touch.send('Input.dispatchTouchEvent', {type,
      touchPoints:type === 'touchEnd' ? [] : [{x:200, y}]});
    async function change(kind) {
      const next = once(lines, 'line', {signal:AbortSignal.timeout(5000)});
      if (kind === 'tap') await page.touchscreen.tap(200,250);
      else if (kind === 'scroll') {
        await dispatch('touchStart',280); await dispatch('touchMove',240); await dispatch('touchEnd');
      } else host.stdin.write('change\n');
      const [event] = await next;
      const [,value,posted] = event.match(/^PIXEL (\d) (\S+)/);
      await page.waitForFunction(expected => window.pixel?.value === expected, Number(value), {timeout:4500});
      const result = await page.evaluate(() => ({display:pixel.time, released:window.released}));
      samples[kind].push(Math.round(result.display - (kind === 'tap' ? result.released : Number(posted))));
    }
    assert.equal(await page.locator('#idleCadence').count(), 0);
    const idleRates = [];
    for (const pause of [3300, 6100, 10500]) {
      for (const kind of ['return','tap','scroll']) {
        const before = await page.evaluate(() => framesSeen);
        await page.waitForTimeout(pause);
        idleRates.push((await page.evaluate(() => framesSeen) - before) * 1000 / pause);
        await change(kind);
      }
      for (let i=0; i<4; i++) { await page.waitForTimeout(85); await change('moving'); }
    }
    console.log('Idle / active display latency in ms', JSON.stringify(samples), 'idle FPS', idleRates.map(Math.round));
    assert(Object.values(samples).flat().every(ms => ms >= -5 && ms < 700),
      'A changed frame should not stall after the desktop has been idle');
    assert(idleRates.every(fps => fps > 53 && fps < 65), 'The viewer should keep receiving 60 FPS while idle, including with an old preference');
  } finally {
    lines.close(); host.kill(); if (browser) await browser.close();
  }
}
(async () => { await run(120); await run(90); await run(60); })().catch(e => { console.error(e); process.exitCode=1; });
