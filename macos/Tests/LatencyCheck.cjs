// Exercise the visible marker end to end through the real encoder and decoder.
const {chromium} = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const {spawn} = require('node:child_process');
const {createInterface} = require('node:readline');
const {once} = require('node:events');
const assert = require('node:assert/strict');

async function check(separate) {
  const browser = await chromium.launch({channel:'chrome',headless:true});
  const host = spawn(process.env.MOTION_HOST || './build/MotionHost.app/Contents/MacOS/MotionHost',
    ['--idle-probe'], {stdio:['pipe','pipe','inherit']});
  let movement;
  try {
    const lines = createInterface({input:host.stdout});
    const [line] = await once(lines,'line',{signal:AbortSignal.timeout(8000)});
    const page = await browser.newPage({viewport:{width:960,height:432},deviceScaleFactor:2,isMobile:true,hasTouch:true});
    await page.route('**/controls.js',async route=>{
      const response=await route.fetch();
      await route.fulfill({response,body:await response.text()+`
        const productionCursor=displayCursor;
        displayCursor=(...args)=>{const c=productionCursor(...args);window.probeCursor=c.visibleStamp;return c;};
      `});
    });
    await page.goto(line.match(/^VIEWER (\S+)/)[1]);
    if (separate) {
      await page.locator('#connectionOptions summary').click();
      await page.locator('#pointerMode').selectOption('separate');
    }
    await page.locator('form button').click();
    await page.waitForFunction(() => document.querySelector('#movie').currentTime>0.25);
    const request=await page.waitForRequest(r=>new URL(r.url()).pathname==='/video-status');
    const headers=request.headers();
    await page.addScriptTag({path:require('node:path').join(__dirname,'LatencyProbe.js')});
    await page.evaluate(({headers,separate})=>{
      const movie=document.querySelector('#movie');
      async function call(method,path,body){
        const reply=await fetch(path,{method,headers,body,signal:AbortSignal.timeout(6000)});
        if(!reply.ok)throw Error(await reply.text());
        return reply;
      }
      window.runProbe=async()=>{
        const probe=responseTest(call,movie,separate?window.probeCursor:null,t=>window.probeProgress=t);
        window.cancelProbe=()=>probe.cancel();
        let callback;
        function frame(time,meta){probe.frame(meta);callback=movie.requestVideoFrameCallback(frame);}
        callback=movie.requestVideoFrameCallback(frame);
        try{return await probe.run();}finally{movie.cancelVideoFrameCallback(callback);}
      };
    },{headers:{authorization:headers.authorization,'x-video-id':headers['x-video-id']},separate});
    const cancelled=page.evaluate(()=>runProbe().catch(error=>error.message));
    await page.waitForFunction(()=>window.probeProgress?.includes('1/24'));
    await page.evaluate(()=>cancelProbe());
    assert.match(await cancelled,/cancelled/);
    let step = 0;
    movement = setInterval(() => host.stdin.write('cursor '+(0.1+(step++%64)/100)+' 0.4\n'), 55);
    const report=await page.evaluate(()=>runProbe());
    if (!separate) assert.match(report,/Original Mac cursor\nCaptured in the video/);
    else assert.match(report,/Mac pointer → browser frame\nmedian [\d.]+ ms, P95 [\d.]+ ms/);
    assert.match(report,/Mac window move → video presentation\nmedian [\d.]+ ms, P95 [\d.]+ ms \(2[0-4]\/24 moves\)/);
    assert.match(report,/Stream target 60 FPS/);
    assert.match(report,/First observed change after idle: [\d.]+ ms/);
    assert.match(report,/Longest presentation gap during drag: \d+(?:–\d+)? ms/);
    assert.match(report,/Clock alignment ±[\d.]+ ms/);
    console.log(report);
  } finally {
    clearInterval(movement);
    host.kill();
    await browser.close();
  }
}
(async () => { await check(false); await check(true); })().catch(error => { console.error(error); process.exitCode = 1; });
