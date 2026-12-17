'use strict';
// Run with node windows/tests/browser.cjs --scroll.
const assert=require('node:assert/strict');
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));

module.exports=async function scrollTest(browser,sender,host,url,quality){
  const fast=quality==='fast';
  const viewport=fast?{width:690,height:829}:{width:829,height:690};
  const [width,height,loadedShortSide]=quality==='sharp1440'?[1730,1440,1080]:fast?[900,1082,720]:[1298,1080,900];
  await sender.evaluate(()=>{
    window.freezeDesktop();
    let timer;
    navigator.mediaDevices.getUserMedia=async({video:{mandatory}})=>{
      clearInterval(timer);
      const width=mandatory.maxWidth,height=mandatory.maxHeight;
      const paper=new OffscreenCanvas(width,height*2),ink=paper.getContext('2d');
      ink.fillStyle='#fff';ink.fillRect(0,0,width,paper.height);
      ink.font='26px sans-serif';
      for(let row=0;row*38<paper.height;row++){
        ink.fillStyle=row%5?'#282a36':'#255d95';
        const line='Paragraph '+row+'   The quick brown fox jumps over the lazy dog.   ';
        ink.fillText(line.repeat(3),28,row*38+32);
      }
      const screen=document.createElement('canvas');screen.width=width;screen.height=height;
      const ctx=screen.getContext('2d',{alpha:false});
      let offset=0;
      function paint(){ctx.drawImage(paper,0,offset,width,height,0,0,width,height);ctx.fillStyle='#fff';ctx.fillRect(0,0,50,height);ctx.fillStyle='#000';ctx.fillRect(11,0,5,height);}
      window.scrollDesktop=on=>{
        clearInterval(timer);
        if(on)timer=setInterval(()=>{offset=(offset+11)%height;paint();},1000/60);
      };
      const stream=screen.captureStream(120);
      if(window.scrollFromStart)window.scrollDesktop(true);
      setTimeout(paint,70);
      return stream;
    };
  });
  const phone=await browser.newPage({viewport,deviceScaleFactor:2.625,isMobile:true,hasTouch:true});
  await phone.addInitScript(q=>{if(!localStorage.getItem('galaxy-display-quality'))localStorage.setItem('galaxy-display-quality',q);},quality);
  await phone.addInitScript(()=>{
    const Native=RTCPeerConnection;
    window.RTCPeerConnection=class extends Native{
      constructor(...args){super(...args);window.testReceiver=this;}
      async getStats(...args){
        const reports=await super.getStats(...args);
        if(!window.slowDecode && !window.slowDelivery)return reports;
        const copy=new Map(reports);
        for(const [key,r] of reports)if(r.type==='inbound-rtp' && r.kind==='video'){
          if(window.slowDelivery){
            const previous=window.deliveryCounters||r,seconds=(r.timestamp-previous.timestamp)/1000;
            const frames=seconds*(window.recoveredFPS||2);
            const next={timestamp:r.timestamp,framesReceived:previous.framesReceived+frames,framesDecoded:previous.framesDecoded+frames,
              bytesReceived:previous.bytesReceived+seconds*(window.recoveredBitrate||4000000)/8};
            window.deliveryCounters=next;
            copy.set(key,{...r,framesReceived:Math.floor(next.framesReceived),framesDecoded:Math.floor(next.framesDecoded),
              bytesReceived:Math.floor(next.bytesReceived)});
          }else{
            window.baseDecode??=r;
            const seconds=(r.timestamp-window.baseDecode.timestamp)/1000;
            copy.set(key,{...r,framesDecoded:window.baseDecode.framesDecoded+Math.floor(seconds*window.slowDecode),
              framesReceived:window.baseDecode.framesReceived+Math.floor(seconds*38)});
          }
        }
        return copy;
      }
    };
  });
  let constrained=false,holdStatus;
  await phone.route('**/video-status',async route=>{
    if(holdStatus)await holdStatus;
    const response=await route.fetch();
    if(!constrained || !response.ok())return route.fulfill({response});
    const values=(await response.text()).split(',');
    values[1]=String(constrained);
    return route.fulfill({response,body:values.join(',')});
  });
  const geometry=()=>phone.locator('#movie').evaluate(m=>[m.videoWidth,m.videoHeight]);
  async function connect(){
    await phone.goto(url+'/#'+host.code);
    await phone.locator('#code').fill(host.code);
    await phone.locator('#fps').selectOption(process.argv.includes('--120')?'120':'60');
    const paired=phone.waitForResponse(r=>r.url().endsWith('/pair') && r.ok());
    await phone.locator('#form button').click();await paired;await host.approve(true);
    await phone.waitForFunction(w=>document.querySelector('#movie').videoWidth===w,width,{timeout:20000});
  }
  async function counters(){
    const sent=await sender.evaluate(async()=>{
      const video=[...(await sender.getStats()).values()].find(r=>r.type==='outbound-rtp' && r.kind==='video');
      return video.framesSent;
    });
    return phone.evaluate(async sent=>{
      const peer=window.testReceiver;
      const video=[...(await peer.getStats()).values()].find(r=>r.type==='inbound-rtp' && r.kind==='video');
      const q=document.querySelector('#movie').getVideoPlaybackQuality();
      return {time:performance.now(),sent,decoded:video.framesDecoded,displayed:q.totalVideoFrames-q.droppedVideoFrames};
    },sent);
  }
  async function sample(label){
    const first=await counters();await delay(4000);const last=await counters(),rates={};
    for(const name of ['sent','decoded','displayed'])rates[name]=Math.round((last[name]-first[name])*1000/(last.time-first.time));
    console.log(label,await geometry(),rates);
    assert.ok(rates.decoded>0 && rates.displayed>0);
  }
  if(process.argv.includes('--switch-resolution')){
    await connect();
    const paired=host.peer;
    await phone.locator('#menu').click();
    for(const [profile,w,h] of [['sharp1440',1730,1440],['sharp',1298,1080],['fast',1082,900]]){
      if(await phone.locator('#menu').getAttribute('aria-expanded')==='false'){
        await phone.locator('#menu').click();
      }
      await phone.locator('#quality').selectOption(profile);
      await phone.waitForFunction(([w,h])=>{
        const m=document.querySelector('#movie');
        return !m.hidden && m.videoWidth===w && m.videoHeight===h;
      },[w,h],{timeout:20000});
      const codec=await phone.evaluate(async()=>{
        const reports=await window.testReceiver.getStats();
        const inbound=[...reports.values()].find(r=>r.type==='inbound-rtp' && r.kind==='video');
        return reports.get(inbound.codecId).mimeType;
      });
      assert.equal(codec,'video/VP8');
      assert.equal(host.peer,paired);
      assert.equal(host.peer.size.quality,profile);
      assert.equal(host.peer.size.desktopPoints,960);
      assert.equal(await phone.evaluate(()=>localStorage.getItem('galaxy-display-quality')),profile);
      await sender.evaluate(()=>window.scrollDesktop(true));
      await delay(2500);await sample(profile+' VP8 scroll');
    }
    return;
  }
  if(process.argv.includes('--codec-start')){
    await require('./codec-start.cjs')(sender,phone,host,connect);
    return;
  }
  if(process.argv.includes('--stability')){
    await require('./stability.cjs')(sender,phone,host,connect,width,height);
    return;
  }
  if(process.argv.includes('--loss')){
    await require('./network-loss.cjs')(sender,phone,connect);
    return;
  }
  if(process.argv.includes('--decoder')){
    await require('./decoder.cjs')(sender,phone,host,connect);
    return;
  }
  await connect();
  await sender.evaluate(()=>window.scrollDesktop(true));
  await delay(4000);
  await sample('Scrolling text, measured');
  await sender.evaluate(()=>window.scrollDesktop(false));
  await phone.locator('#menu').click();
  const left=phone.waitForResponse(r=>r.url().endsWith('/leave'));
  await phone.locator('#leave').click();await left;
  // Exercise a sustained decode shortfall on a fast local receiver.
  // Only feedback is overridden. Dimensions below come from the actual decoder.
  await connect();
  const peerID=host.peer.videoID;
  await delay(3200);
  assert.deepEqual(await geometry(),[width,height]);
  constrained=38;await phone.evaluate(rate=>window.slowDecode=rate,fast?6:22);
  await sender.evaluate(()=>window.scrollDesktop(true));
  await phone.waitForFunction(limit=>{
    const m=document.querySelector('#movie'),side=Math.min(m.videoWidth,m.videoHeight);
    return side>0 && side<=limit;
  },loadedShortSide,{timeout:11000});
  const [sw,sh]=await geometry();
  assert.ok(Math.min(sw,sh)>=loadedShortSide-2 && Math.abs(sw/sh-width/height)<0.01);
  console.log('Reduced resolution under confirmed receiver pressure',[sw,sh]);
  constrained=false;await phone.evaluate(()=>window.slowDecode=false);
  await sender.evaluate(()=>window.scrollDesktop(false));
  await phone.waitForFunction(w=>document.querySelector('#movie').videoWidth===w,width,{timeout:17000});
  await delay(1000);await sample('Reading, measured');
  assert.deepEqual(await geometry(),[width,height]);
  assert.deepEqual([host.peer.area.width,host.peer.area.height],[width,height]);
  assert.equal(host.peer.videoID,peerID);
  let resume;
  holdStatus=new Promise(resolve=>resume=resolve);
  try{
    await sender.evaluate(()=>window.scrollDesktop(true));
    if(fast){
      await sender.waitForFunction(scale=>sender.getParameters().encodings[0].scaleResolutionDownBy>=scale,
        Math.min(width,height)/loadedShortSide-0.001,{timeout:1600});
    }else{
      await delay(1500);
      assert.equal(await sender.evaluate(()=>sender.getParameters().encodings[0].scaleResolutionDownBy),1,
        'Resuming scroll should retain sharp text after recovery.');
    }
  }finally{
    holdStatus=null;resume();await sender.evaluate(()=>window.scrollDesktop(false));
  }
  // Keep capture still to exercise a lost motion hint. The link reports
  // 40 sent / 2 complete frames, with 4 Mbps of payload reaching the phone.
  await delay(2500);
  constrained=40;await phone.evaluate(()=>window.slowDelivery=true);
  await sender.waitForFunction(()=>{
    const e=sender.getParameters().encodings[0];
    return e.maxBitrate>=1500000 && e.maxBitrate<=3201000 && e.scaleResolutionDownBy===1;
  },null,{timeout:7000});
  assert.deepEqual(await geometry(),[width,height]);
  assert.equal(host.peer.videoID,peerID);
  console.log('40 sent / 2 received feedback reduced the actual encoder bitrate while retaining full idle resolution.');
  const cut=await sender.evaluate(()=>sender.getParameters().encodings[0].maxBitrate);
  // A VP8 sender recovering from a loss burst can be slower than 12 FPS and
  // unable to fill even the minimum bitrate budget. It must still probe.
  constrained=fast?40:8;
  await phone.evaluate(({rate,bitrate})=>{
    window.recoveredFPS=rate;window.recoveredBitrate=bitrate;
  },{rate:constrained,bitrate:cut*(fast?0.9:0.3)});
  await sender.evaluate(()=>window.scrollDesktop(true));
  await sender.waitForFunction(bitrate=>sender.getParameters().encodings[0].maxBitrate>bitrate,cut,{timeout:16000});
  assert.equal(host.peer.videoID,peerID);
  console.log('Sustained healthy delivery raised the bitrate on the same peer.');
};
