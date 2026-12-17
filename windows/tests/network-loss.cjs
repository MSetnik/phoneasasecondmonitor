'use strict';
// Run with node windows/tests/browser.cjs --scroll --loss. Only the test
// renderer's WebRTC traffic is impaired, and all counters are real.
const assert=require('node:assert/strict');
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
module.exports=async function networkLoss(sender,phone,connect){
  const net=await sender.context().newCDPSession(sender);
  await net.send('Network.enable');
  function condition(packetLoss){
    return net.send('Network.emulateNetworkConditionsByRule',{offline:false,matchedNetworkConditions:[{
      urlPattern:'',latency:packetLoss?12:0,downloadThroughput:-1,uploadThroughput:packetLoss?1500000:-1,
      packetLoss,packetQueueLength:64
    }]});
  }
  async function snapshot(){
    const [receiver,outbound]=await Promise.all([phone.evaluate(async()=>{
      const stats=await window.testReceiver.getStats();
      const r=[...stats.values()].find(s=>s.type==='inbound-rtp' && s.kind==='video');
      if(!r)return {at:performance.now(),stream:null};
      return {at:performance.now(),stream:r.ssrc,received:r.framesReceived,decoded:r.framesDecoded,
        lost:r.packetsLost,nacks:r.nackCount,repairs:r.retransmittedPacketsReceived||0};
    }),sender.evaluate(async()=>{
      if(!sender)return null;
      const report=[...(await sender.getStats()).values()].find(r=>r.type==='outbound-rtp' && r.kind==='video');
      return report ? {ssrc:report.ssrc,frames:report.framesSent} : null;
    })]);
    return {...receiver,outbound};
  }
  async function measure(label,seconds){
    const first=await snapshot();let prev=first,rates=[],sentRates=[];
    const counts={received:0,decoded:0,lost:0,nacks:0,repairs:0};
    for(let i=0;i<seconds;i++){
      await delay(1000);
      const now=await snapshot();
      const same=now.stream!=null && now.stream===prev.stream;
      for(const key of Object.keys(counts))counts[key]+=same ? now[key]-prev[key] : 0;
      const elapsed=(now.at-prev.at)/1000;
      rates.push(same?Math.round((now.received-prev.received)/elapsed):0);
      sentRates.push(now.outbound && now.outbound.ssrc===prev.outbound?.ssrc ? Math.round((now.outbound.frames-prev.outbound.frames)/elapsed) : null);
      prev=now;
    }
    const fps=key=>Math.round(counts[key]*1000/(prev.at-first.at));
    const min=Math.min(...rates);
    const result={received:fps('received'),decoded:fps('decoded'),min,sentAtMin:sentRates[rates.indexOf(min)],
      lost:counts.lost,nacks:counts.nacks,repairs:counts.repairs};
    console.log(label,result);
    return result;
  }
  try{
    await condition(0);await connect();
    const negotiated=await sender.evaluate(()=>{
      const answer=pc.remoteDescription.sdp;
      return {vp8:/a=rtpmap:\d+ VP8\//i.test(answer),rtx:/a=rtpmap:\d+ rtx\//i.test(answer)};
    });
    console.log('Negotiated',negotiated);
    await sender.evaluate(()=>window.scrollDesktop(true));
    await delay(3500);
    const before=await measure('Before loss',6);
    await condition(3);
    const during=await measure('3% packet loss, 12 Mbps',24);
    // Interrupt a running stream, then restore the same impaired link. This
    // exercises recovery from missing reference frames during continuous scroll.
    await condition(90);
    await measure('Two-second loss burst',2);
    await condition(3);
    const recovering=await measure('First ten seconds after burst',10);
    await condition(0);
    const after=await measure('After loss',12);
    assert.ok(during.nacks>0 || during.lost>0,'No packet loss observed in the test.');
    assert.ok(before.decoded>0);
    if(!process.argv.includes('--baseline')){
      assert.ok(negotiated.vp8 && negotiated.rtx);
      assert.ok(during.repairs>0,'The receiver must recover packets using RTX.');
      assert.ok(recovering.decoded>0,'Decoding must resume with some loss still present.');
      assert.ok(after.decoded>20,'Playback must recover after the network clears.');
    }
  }finally{
    await net.send('Network.emulateNetworkConditionsByRule',{offline:false,matchedNetworkConditions:[]});
    await net.detach();
  }
};
