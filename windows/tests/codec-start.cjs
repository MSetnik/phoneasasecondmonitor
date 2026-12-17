'use strict';
const assert=require('node:assert/strict');
module.exports=async function codecStart(sender,phone,host,connect){
  const unsupported=process.argv.includes('--no-vp8');
  if(unsupported)await phone.addInitScript(()=>{
    const caps=RTCRtpReceiver.getCapabilities.bind(RTCRtpReceiver);
    RTCRtpReceiver.getCapabilities=kind=>{
      const result=caps(kind);
      if(kind==='video')result.codecs=result.codecs.filter(c=>c.mimeType.toLowerCase()!=='video/vp8');
      return result;
    };
  });
  const attempts=[];
  await phone.route('**/video-answer',async route=>{
    const sdp=route.request().postData();
    const codec=/a=rtpmap:\d+ VP8\//i.test(sdp)?'VP8':'H264';
    attempts.push(codec);
    if(!unsupported && attempts.length===1)return route.fulfill({status:503,body:'Test first codec failure'});
    return route.continue();
  });
  await connect();
  assert.deepEqual(attempts,unsupported?['H264']:['VP8','H264']);
  const codec=await sender.evaluate(async()=>{
    const stats=await pc.getStats();
    const outbound=[...stats.values()].find(s=>s.type==='outbound-rtp' && s.framesSent>0);
    return stats.get(outbound.codecId).mimeType;
  });
  assert.equal(codec.toLowerCase(),'video/h264');
  assert.ok(host.peer.approved);
  console.log('Starting codec attempts',attempts,'live codec',codec);
};
