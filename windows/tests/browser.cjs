'use strict';
// Runs the production sender, viewer and LAN routes with a changing test image.
const {chromium}=require('playwright-core');
const {Sharing}=require('../app/server');
const path=require('node:path');
const assert=require('node:assert/strict');
async function main(){
  const browser=await chromium.launch({executablePath:process.env.PASM_CHROME,channel:process.env.PASM_CHROME?undefined:'msedge',headless:true,
    args:process.argv.includes('--software-encoder')?['--disable-accelerated-video-encode']:[]});
  let host;
  try{
    const sender=await browser.newPage();let id=0;const calls=new Map(),events=[];
    await sender.exposeFunction('mediaReply',(id,value,error)=>{const call=calls.get(id);if(!call)return;calls.delete(id);error?call.reject(Error(error)):call.resolve(value);});
    await sender.exposeFunction('dataInput',async(videoID,msg)=>{
      assert.equal(videoID,host.peer.videoID);assert.equal(msg.token,host.peer.token);
      return host.input(host.peer,msg.kind,msg.grant,JSON.parse(msg.body),true);
    });
    const media=(op,args={})=>new Promise((resolve,reject)=>{
      const current=++id;calls.set(current,{resolve,reject});
      sender.evaluate(r=>window.sendToCapture(r),{id:current,op,args}).catch(reject);
    });
    host=new Sharing({touchAllowed:()=>false,rememberTouch(){},remaining:()=>1160,changed(){},media,stopMedia(){void media('stop').catch(()=>{});},
      cursorPacket:()=>[Math.round(performance.now()*1000),32768,32768].join(','),
      async startMedia(size,p){
        await media('stop');
        if(p.cursor==='separate')await sender.evaluate(area=>{window.rawDesktop=new Uint8Array(area.width*area.height*4);},size);
        await media('start',{source:'test',area:size,cursor:p.cursor,quality:size.quality});return size;},
      async showMarker(area,tag,step){
        const stamp=performance.now();await sender.evaluate(args=>window.testMarker(...args),[tag,step]);return stamp;
      },
      async sendInput(input){events.push(input);return {status:204,responseText:''};}});
    await host.listen('127.0.0.1',0,path.resolve(__dirname,'../viewer'));
    const url='http://'+host.address;
    await sender.route(url+'/test-sender',r=>r.fulfill({contentType:'text/html',body:'<video muted autoplay></video>'}));
    await sender.goto(url+'/test-sender');
    await sender.evaluate(()=>{
      window.capture={listen:fn=>window.sendToCapture=fn,reply:(id,v,e)=>window.mediaReply(id,v instanceof Uint8Array?Array.from(v):v,e),input:window.dataInput,onCursor:fn=>window.emitCursor=fn,cleanFrame:async()=>{const bytes=window.rawDesktop;window.rawDesktop=null;return bytes;}};
      const image=document.createElement('canvas');image.width=800;image.height=600;
      const ctx=image.getContext('2d');let counter=0;
      function draw(){ctx.fillStyle=counter++%2?'#183aca':'#fe8b38';ctx.fillRect(0,0,800,600);}
      draw();const timer=setInterval(draw,40);window.freezeDesktop=()=>clearInterval(timer);
      window.testMarker=(tag,step)=>{
        const motion=step===25, left=motion || step%2===0?96:416;
        function paint(frame){
          ctx.fillStyle='#181818';ctx.fillRect(0,0,800,600);
          const word=(motion?0xB0000:0xA0000)|(tag<<8)|(motion?frame:(step<<3)|5);
          for(let i=0;i<20;i++){
            ctx.fillStyle=(word & (1<<(19-i)))?'#fff':'#000';ctx.fillRect(left+Math.round(i*14.4),282,15,36);
          }
        }
        paint(0);
        if(motion){let frame=0;const moving=setInterval(()=>{paint(++frame);if(frame===180)clearInterval(moving);},1000/60);}
      };
      navigator.mediaDevices.getUserMedia=async()=>image.captureStream(25);
    });
    await sender.addScriptTag({path:path.resolve(__dirname,'../app/video-size.js')});
    await sender.addScriptTag({path:path.resolve(__dirname,'../app/frame-pacer.js')});
    await sender.addScriptTag({path:path.resolve(__dirname,'../app/media.js')});
    if(process.argv.includes('--scroll')){
      const quality=process.argv.includes('--qhd')?'sharp1440':process.argv.includes('--fast')?'fast':'sharp';
      await require('./scroll.cjs')(browser,sender,host,url,quality);
      return;
    }
    const phone=await browser.newPage({viewport:{width:800,height:600},isMobile:true,hasTouch:true,deviceScaleFactor:2});
    const network=[];
    phone.on('response',r=>{
      const path=new URL(r.url()).pathname;
      if(r.url().startsWith('http:') && (path!=='/frame' || r.status()!==200))network.push(path+' '+r.status());
    });
    await phone.goto(url+'/#'+host.code);
    assert.equal(await phone.locator('#fps').inputValue(),'auto');
    assert.deepEqual(await phone.locator('#fps option').evaluateAll(opts=>opts.map(o=>o.value)),['auto','120','90','60']);
    await phone.locator('#fps').selectOption('60');
    const pairing=phone.waitForResponse(r=>r.url().endsWith('/pair'));
    await phone.locator('#form button').click();await pairing;await host.approve(true);
    await phone.waitForFunction(()=>document.querySelector('#movie').currentTime>0.3,null,{timeout:25000});
    await phone.locator('#menu').click();
    assert.equal(await phone.locator('[data-action=start]').isVisible(),true);
    assert.equal(await phone.locator('[data-action=missionControl]').isVisible(),false);
    await phone.locator('[data-action=taskView]').click();
    for(let i=0;i<30&&!events.length;i++)await new Promise(r=>setTimeout(r,100));
    assert.equal(events.at(-1)?.body.action,'taskView');assert.equal(events.at(-1)?.encrypted,true);
    await sender.evaluate(()=>window.freezeDesktop());
    const playback=()=>phone.locator('#movie').evaluate(movie=>{
      const q=movie.getVideoPlaybackQuality();
      return {total:q.totalVideoFrames,dropped:q.droppedVideoFrames};
    });
    await new Promise(r=>setTimeout(r,2800));
    const first=await playback(),start=Date.now();
    await new Promise(r=>setTimeout(r,4000));
    const end=await playback(),seconds=(Date.now()-start)/1000;
    const received=(end.total-first.total)/seconds;
    const displayed=received-(end.dropped-first.dropped)/seconds;
    console.log('60 FPS idle target, receiver total / displayed frames per second:',received.toFixed(1),displayed.toFixed(1));
    // A headless compositor has its own refresh budget. Check the idle stream's
    // rate independently of frames the test machine discards during playback.
    assert.ok(received>=45 && displayed>0,'A stationary source must keep delivering frames.');
    if(!await phone.locator('#interfaceSize').isVisible())await phone.locator('#menu').click();
    assert.equal(await phone.locator('#interfaceSize').inputValue(),'960');
    assert.equal(await phone.locator('#toolbar #latencyTest, #toolbar #latencyResult, #toolbar #rate').count(),0);
    assert.deepEqual(await phone.locator('#quality option').allTextContents(),['Low','Balanced','High']);
    assert.equal(await phone.locator('#quality option:checked').textContent(),'Balanced');
    const measured=await require('./latency-probe.cjs')(phone);
    assert.match(measured,/\((2[0-4])\/24 moves\)/);
    for(const rate of [90,120]){
      const left=phone.waitForResponse(r=>r.url().endsWith('/leave'));
      await phone.locator('#leave').click();await left;await phone.locator('#code').fill(host.code);
      await phone.locator('#fps').selectOption(String(rate));
      await phone.locator('#pointerMode').selectOption('separate');
      const paired=phone.waitForResponse(r=>r.url().endsWith('/pair') && r.status()===200);
      await phone.locator('#form button').click();await paired;await host.approve(true);
      await phone.waitForFunction(()=>!document.querySelector('#remoteCursor').hidden && document.querySelector('#movie').currentTime>0,null,{timeout:10000});
      assert.equal(host.peer.size.fps,rate);
      // Measure outbound frames independently of the test machine's physical panel refresh rate.
      const count=()=>sender.evaluate(async()=>{
        const reports=await sender.getStats();
        return [...reports.values()].find(r=>r.type==='outbound-rtp' && r.kind==='video').framesSent;
      });
      // Allow WebRTC's congestion controller and encoder to ramp up on the new peer.
      await new Promise(r=>setTimeout(r,3200));
      let first=await count(),start=Date.now();
      await new Promise(r=>setTimeout(r,2000));
      const sent=(await count()-first)*1000/(Date.now()-start);
      const metrics=await sender.evaluate(async()=>{
        const reports=await sender.getStats();
        const source=[...reports.values()].find(r=>r.type==='media-source' && r.kind==='video');
        const video=[...reports.values()].find(r=>r.type==='outbound-rtp' && r.kind==='video');
        return {width:video.frameWidth,height:video.frameHeight,sourceFPS:source?.framesPerSecond,
          limited:video.qualityLimitationReason,codec:reports.get(video.codecId)?.mimeType};
      });
      console.log(rate+' FPS idle target, sender frames per second: '+sent.toFixed(1),metrics);
      assert.deepEqual([metrics.width,metrics.height],[host.peer.size.width,host.peer.size.height],
        'Sharper text keeps the capture dimensions during a stationary stream.');
      const encoding=await sender.evaluate(()=>{
        const params=sender.getParameters();
        return [params.degradationPreference,params.encodings[0].scaleResolutionDownBy];
      });
      assert.deepEqual(encoding,['maintain-resolution',1],'A healthy idle peer keeps sharp text at full resolution.');
      assert.ok(sent>=rate*0.70,'High refresh must advance frames while the source is stationary');
      await phone.locator('#menu').click();
      if(rate===120){
        await phone.locator('#quality').selectOption('fast');
        await phone.locator('#interfaceSize').selectOption('1280');
        for(let i=0;i<65 && !(host.peer?.ready && host.peer.size.desktopPoints===1280 && host.peer.size.quality==='fast');i++)
          await new Promise(r=>setTimeout(r,100));
        assert.deepEqual([host.peer.size.width,host.peer.size.height],[1200,900]);
        assert.equal(host.peer.size.desktopPoints,1280);
        try{
          await phone.waitForFunction(()=>!document.querySelector('#movie').hidden && document.querySelector('#movie').style.opacity==='1',null,{timeout:15000});
        }catch(error){
          const p=host.peer;
          throw Error(error.message+' after resize '+JSON.stringify({ready:p?.ready,busy:p?.busy,error:p?.error,
            size:p?.size,offer:typeof p?.offer,requests:network.slice(-24),
            viewer:await phone.locator('#message').textContent(),
            sender:await sender.evaluate(()=>({track:track?.readyState,writes:pacer?.count(),peer:pc?.connectionState}))}));
        }
      }
    }
    console.log('Receiver detected the moving test window and reported the measured presentation times:',measured.match(/\(\d+\/24 moves\)/)[0]);
    console.log('Browser received and decoded WebRTC frames and sent an authenticated Windows action over the data channel.');
  }finally{
    // Finish in-flight status requests before closing their test server.
    for(const context of browser.contexts()){
      for(const page of context.pages())await page.unrouteAll({behavior:'wait'});
    }
    host?.close();await browser.close();
  }
}
main().catch(e=>{console.error(e.message);process.exitCode=1;});
