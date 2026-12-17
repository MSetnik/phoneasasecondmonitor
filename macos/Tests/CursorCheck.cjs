// Exercise cursor delivery with the video element paused so a new image cannot mask a stall.
const {chromium} = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const {spawn} = require('node:child_process');
const {createInterface} = require('node:readline');
const {once} = require('node:events');
const assert = require('node:assert/strict');

async function check(browser, native = false) {
  const host = spawn(process.env.MOTION_HOST || './build/MotionHost.app/Contents/MacOS/MotionHost',
    ['--idle-probe'], {stdio:['pipe','pipe','inherit']});
  const lines = createInterface({input:host.stdout});
  const read = () => once(lines, 'line', {signal:AbortSignal.timeout(8000)}).then(([line]) => line);
  const url = (await read()).match(/VIEWER (\S+)/)[1];
  const page = await browser.newPage({viewport:{width:960,height:432}, deviceScaleFactor:2, isMobile:true, hasTouch:true});
  try {
    await page.addInitScript(() => {
      const Base = window.RTCPeerConnection;
      window.RTCPeerConnection = class extends Base {
        constructor(...args) {
          super(...args);
          window.peer = this;
          this.addEventListener('datachannel', e => {
            if (e.channel.label !== 'cursor') return;
            window.cursorChannel = e.channel;
            e.channel.addEventListener('message', event => {
              const [, x, y] = event.data.split(',').map(Number);
              if (window.received?.x !== x || window.received?.y !== y) {
                window.received = {x, y, time:performance.timeOrigin + performance.now()};
                if (window.timing) timing.received[x+','+y] ??= received.time;
              }
            });
          });
        }
      };
    });
    await page.goto(url);
    assert.equal(await page.locator('#pointerMode').inputValue(), 'native');
    if (!native) {
      await page.locator('#connectionOptions summary').click();
      await page.locator('#pointerMode').selectOption('separate');
    }
    await page.locator('form button').click();
    await page.waitForFunction(() => document.querySelector('#movie').style.opacity === '1' &&
      document.querySelector('#surface').classList.contains('interactive'));
    if (native) {
      assert.equal(await page.evaluate(() => !!window.cursorChannel), false);
      assert(await page.locator('#remoteCursor').isHidden());
      return;
    }
    await page.waitForFunction(() => window.cursorChannel?.readyState === 'open');
    assert.deepEqual(await page.evaluate(() => [cursorChannel.ordered, cursorChannel.maxRetransmits]), [false,0]);
    await page.evaluate(() => {
      const el = document.querySelector('#remoteCursor');
      window.paint = {x:-1,y:-1};
      let changed = true;
      new MutationObserver(() => { changed = true; }).observe(el, {attributes:true});
      function sampleFrame() {
        if (changed) {
          changed = false;
          const rect = el.getBoundingClientRect();
          const x = el.hidden ? -1 : Math.round(rect.left), y = el.hidden ? -1 : Math.round(rect.top);
          if (paint.x !== x || paint.y !== y) {
            window.paint = {x,y,time:performance.timeOrigin + performance.now()};
            if (window.timing) timing.frames[x+','+y] ??= paint.time;
          }
        }
        requestAnimationFrame(sampleFrame);
      }
      requestAnimationFrame(sampleFrame);
      document.querySelector('#movie').pause();
    });
    async function postMove(x, y, command = 'cursor') {
      const ack = read();
      host.stdin.write(x < 0 ? 'cursor out\n' : command + ' ' + x + ' ' + y + '\n');
      return Number((await ack).split(' ')[1]);
    }
    async function move(x, y, command) {
      await postMove(x, y, command);
      await page.waitForFunction(([x,y]) => paint.x === x && paint.y === y,
        [x < 0 ? -1 : Math.round(x*960), y < 0 ? -1 : Math.round(y*432)], {timeout:2000});
    }
    const framePeriod = await page.evaluate(async () => {
      const frames = [];
      for (let i=0; i<16; i++) frames.push(await new Promise(requestAnimationFrame));
      return (frames[frames.length-1] - frames[0]) / (frames.length-1);
    });
    const samples = [];
    for (const quality of ['sharp','fast']) {
      await page.getByRole('button',{name:'Options'}).click();
      await page.locator('#quality').selectOption(quality);
      await page.getByRole('button',{name:'Options'}).click();
      await page.waitForResponse(res => res.url().endsWith('/video-status') &&
        res.request().headers()['x-viewport']?.endsWith(quality === 'sharp' ? '@2' : '@1'));
      await move(0.2,0.35);
      const positions = [];
      await page.evaluate(() => { window.timing = {received:{}, frames:{}}; });
      for (let i=0; i<32; i++) {
        // Dispatch from the host clock, independently of the preceding browser paint.
        await new Promise(done => setTimeout(done, 42 + ((i*13) % 23)));
        const x = 0.25+i*0.015, y = 0.4;
        positions.push({x, y, sent:await postMove(x,y)});
      }
      await page.waitForFunction(() => Object.keys(timing.frames).length >= 32);
      const {received, frames} = await page.evaluate(() => { const data = timing; window.timing = null; return data; });
      for (const {x,y,sent} of positions) {
        const packet = received[[Math.round(x*65535),Math.round(y*65535)]];
        const frame = frames[[Math.round(x*960),Math.round(y*432)]];
        assert(Number.isFinite(packet) && Number.isFinite(frame), 'Missing browser receipt or frame');
        samples.push({receive:packet-sent, frame:frame-sent});
      }
    }
    // A system warp can change the position without a mouse-moved notification.
    await move(0.8,0.2,'warp');
    // Unordered delivery must not rewind the pointer, and a lost hide must heal while idle.
    const before = await page.locator('#remoteCursor').evaluate(el => el.style.transform);
    await page.evaluate(() => cursorChannel.onmessage({data:'1,0,0'}));
    assert.equal(await page.locator('#remoteCursor').evaluate(el => el.style.transform), before);
    await page.evaluate(() => {
      const receive = cursorChannel.onmessage;
      cursorChannel.onmessage = event => {
        if (event.data.endsWith(',-1,-1')) { cursorChannel.onmessage = receive; return; }
        receive(event);
      };
    });
    await move(-1,-1);
    // Block remote echoes. Contact feedback must still move the arrow immediately.
    await page.evaluate(() => { window.saved = cursorChannel.onmessage; cursorChannel.onmessage = () => {}; });
    const cdp = await page.context().newCDPSession(page);
    await page.evaluate(() => document.querySelector('#surface').addEventListener('pointerdown', event => {
      window.dragID = event.pointerId;
    }, {once:true}));
    await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x:240,y:220}]});
    assert(await page.locator('#remoteCursor').evaluate(el => !el.hidden && Math.abs(el.getBoundingClientRect().left-240) < 1));
    await page.waitForTimeout(460);
    await cdp.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x:265,y:220}]});
    const raw = await page.evaluate(() => {
      if (!('onpointerrawupdate' in window)) return null;
      document.querySelector('#surface').dispatchEvent(new PointerEvent('pointerrawupdate', {
        pointerId:dragID, pointerType:'touch', clientX:278, clientY:220, bubbles:true
      }));
      return document.querySelector('#remoteCursor').getBoundingClientRect().left;
    });
    if (raw !== null) assert(Math.abs(raw-278) < 1, 'Raw drag should be visible before the next pointermove');
    await cdp.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x:244,y:220}]});
    assert(await page.locator('#remoteCursor').evaluate(el => Math.abs(el.getBoundingClientRect().left-244) < 1),
      'The pointer must follow a reversal without overshooting');
    await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
    await page.evaluate(() => { cursorChannel.onmessage = saved; cursorChannel.close(); });
    await move(0.6,0.3);
    await page.evaluate(() => peer.close());
    await page.waitForFunction(() => document.querySelector('#movie').hidden);
    await move(0.45,0.65);
    await move(-1,-1);
    function percentiles(key) {
      const sorted = samples.map(sample => sample[key]).sort((a,b) => a-b);
      return {median: +sorted[Math.floor(sorted.length/2)].toFixed(1), p95: +sorted[Math.ceil(sorted.length*0.95)-1].toFixed(1)};
    }
    console.log('Local synthetic moves',samples.length,'browser frame period (ms)',framePeriod.toFixed(1),
      'host-to-receive (ms)',percentiles('receive'),'host-to-next-animation-frame (ms)',percentiles('frame'));
    console.log('Passed touch preview, lost cursor channel, JPEG fallback and hidden cursor');
  } finally {
    lines.close(); host.kill(); await page.close();
  }
}
(async () => {
  const browser = await chromium.launch({channel:'chrome',headless:true});
  try { await check(browser); await check(browser,true); }
  finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode=1; });
