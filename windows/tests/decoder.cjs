'use strict';
// The reported counters reproduce receiver pressure. SDP, codecs, playback,
// encoder dimensions, data channels and capture sessions remain real.
const assert=require('node:assert/strict');
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
module.exports=async function decoderTest(sender,phone,host,connect){
  const rollback=process.argv.includes('--rollback'),baseline=process.argv.includes('--baseline');
  let changes=0;
  phone.on('request',r=>{if(new URL(r.url()).pathname==='/video-codec'){changes++;console.log('SDP codec change',changes);}});
  await phone.route('**/video-status',async route=>{
    const response=await route.fetch(),values=(await response.text()).split(',');
    if(!response.ok())return route.fulfill({response});
    values[1]='45';values[2]='0';
    await route.fulfill({response,body:values.join(',')});
  });
  await connect();
  const session=host.peer,videoID=session.videoID,grant=session.grant;
  const full=await phone.locator('#movie').evaluate(m=>[m.videoWidth,m.videoHeight]);
  await sender.evaluate(()=>window.scrollDesktop(true));
  await phone.evaluate(rollback=>{
    const peer=window.testReceiver,movie=document.querySelector('#movie');
    const real=peer.getStats.bind(peer),quality=movie.getVideoPlaybackQuality.bind(movie);
    window.realVideo=async()=>{
      const stats=await real();
      const video=[...stats.values()].filter(s=>s.type==='inbound-rtp' && s.kind==='video' && s.framesDecoded>0)
        .sort((a,b)=>(b.lastPacketReceivedTimestamp||0)-(a.lastPacketReceivedTimestamp||0))[0];
      return video && {codec:stats.get(video.codecId)?.mimeType,profile:stats.get(video.codecId)?.sdpFmtpLine,
        frames:video.framesDecoded,width:movie.videoWidth,height:movie.videoHeight};
    };
    let last,playback;
    peer.getStats=async()=>{
      const report=await real(),copy=new Map(report);
      for(const [key,r] of report)if(r.type==='inbound-rtp' && r.kind==='video' && typeof r.framesDecoded==='number'){
        const prev=last?.id===r.id?last:r,dt=(r.timestamp-prev.timestamp)/1000;
        const h264=report.get(r.codecId)?.mimeType?.toLowerCase()==='video/h264';
        window.showRecovered=h264 && !rollback;
        const slow=window.testSlow && (!h264 || rollback);
        last={id:r.id,timestamp:r.timestamp,framesReceived:prev.framesReceived+45*dt,framesDecoded:prev.framesDecoded+(slow?5:45)*dt};
        copy.set(key,{...r,framesReceived:Math.floor(last.framesReceived),framesDecoded:Math.floor(last.framesDecoded)});
      }
      return copy;
    };
    movie.getVideoPlaybackQuality=()=>{
      const q=quality(),prev=playback||q,dt=(q.creationTime-prev.creationTime)/1000;
      playback={creationTime:q.creationTime,totalVideoFrames:prev.totalVideoFrames+45*dt,
        droppedVideoFrames:prev.droppedVideoFrames+(window.showRecovered?1:43)*dt};
      return {...playback,totalVideoFrames:Math.floor(playback.totalVideoFrames),droppedVideoFrames:Math.floor(playback.droppedVideoFrames)};
    };
  },rollback);
  await delay(6000);
  assert.equal(changes,0,'Presentation drops alone must not trigger a codec change.');
  const before=await phone.evaluate(()=>window.realVideo());
  console.log('Initial real decoder stream',before);
  if(!baseline)assert.equal(before.codec?.toLowerCase(),'video/vp8','VP8 must decode at full dimensions before any recovery.');
  await phone.evaluate(()=>window.testSlow=true);
  if(baseline){
    await delay(15500);
    console.log('Old receiver after sustained 45/45/5/2',await phone.evaluate(()=>window.realVideo()));
    assert.equal(changes,0);
    return;
  }
  await phone.waitForFunction(()=>Math.min(document.querySelector('#movie').videoWidth,document.querySelector('#movie').videoHeight)===720,null,{timeout:10000});
  const compact=await sender.evaluate(()=>sender.getParameters().encodings[0]);
  assert.equal(compact.maxFramerate,60);assert.ok(compact.maxBitrate<=8000000);
  await phone.waitForFunction(async()=>(await window.realVideo())?.codec?.toLowerCase()==='video/h264',null,{timeout:18000});
  const alternate=await phone.evaluate(()=>window.realVideo());
  await delay(1500);
  assert.ok((await phone.evaluate(()=>window.realVideo())).frames>alternate.frames,'Actual H.264 fallback frames must decode.');
  if(rollback){
    if(changes<2)await phone.waitForRequest(r=>new URL(r.url()).pathname==='/video-codec',{timeout:18000});
    await phone.waitForFunction(async()=>(await window.realVideo())?.codec?.toLowerCase()==='video/vp8',null,{timeout:6000});
    await delay(8500);assert.equal(changes,2,'Only one codec trial and rollback per peer.');
  }else{
    await phone.waitForFunction(([w,h])=>{const m=document.querySelector('#movie');return m.videoWidth===w && m.videoHeight===h;},full,{timeout:27000});
    assert.equal(changes,1,'Keep the codec that caught up.');
  }
  assert.equal(host.peer,session);assert.equal(host.peer.videoID,videoID);assert.equal(host.peer.grant,grant);
  await sender.waitForFunction(()=>pc.connectionState==='connected');
  await phone.locator('#menu').click();
  const ack=sender.waitForEvent('console',{predicate:m=>m.text()==='decoder-test input acknowledged',timeout:8000});
  await sender.evaluate(()=>{const input=capture.input;capture.input=async(...args)=>{const reply=await input(...args);if(reply.status===204)console.log('decoder-test input acknowledged');return reply;};});
  await phone.locator('[data-action=taskView]').click();await ack;
  console.log(rollback?'Rolled back an unimproved codec trial':'Retained improved codec and restored full dimensions',await phone.evaluate(()=>window.realVideo()));
};
