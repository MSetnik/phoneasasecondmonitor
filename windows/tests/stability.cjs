'use strict';
const assert=require('node:assert/strict');
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
module.exports=async function stability(sender,phone,host,connect,width,height){
  const baseline=process.argv.includes('--baseline');
  await sender.evaluate(()=>window.scrollFromStart=true);
  await phone.addInitScript(()=>{
    document.addEventListener('DOMContentLoaded',()=>{
      const movie=document.querySelector('#movie'),samples=window.presentations=[];
      let first;
      const ruler=document.createElement('canvas');ruler.width=24;ruler.height=1;
      const ctx=ruler.getContext('2d',{willReadFrequently:true});
      function next(now){
        first??=now;
        const q=movie.getVideoPlaybackQuality();
        const entry={ms:now-first,shown:q.totalVideoFrames-q.droppedVideoFrames,width:movie.videoWidth,height:movie.videoHeight};
        if(!samples.length || now-samples.at(-1).ms-first>=200){
          // Locate the dark vertical reference in decoded pixels, mapped to the visible surface.
          const surface=document.querySelector('#surface').getBoundingClientRect(),rect=movie.getBoundingClientRect();
          const fit=getComputedStyle(movie).objectFit;
          const scale=fit==='fill'?rect.width/movie.videoWidth:Math.max(rect.width/movie.videoWidth,rect.height/movie.videoHeight);
          ctx.drawImage(movie,0,Math.floor(movie.videoHeight/2),24,1,0,0,24,1);
          const data=ctx.getImageData(0,0,24,1).data;
          let mass=0,center=0;
          for(let x=2;x<22;x++){const darkness=1-data[x*4]/255;mass+=darkness;center+=darkness*(x+0.5);}
          if(mass>2)entry.x=rect.left-surface.left+(rect.width-movie.videoWidth*scale)/2+scale*center/mass;
          samples.push(entry);
        }
        movie.requestVideoFrameCallback(next);
      }
      movie.requestVideoFrameCallback(next);
    });
  });
  let pressure=false,forceRecovery=false;
  await phone.route('**/video-status',async route=>{
    const response=await route.fetch(forceRecovery ? {headers:{...route.request().headers(),'x-video-detail':'3'}} : {});
    if(!pressure || !response.ok())return route.fulfill({response});
    const values=(await response.text()).split(',');values[1]='45';values[2]='1';values[4]='0';
    return route.fulfill({response,body:values.join(',')});
  });
  let previews=0;
  phone.on('response',r=>{if(new URL(r.url()).pathname==='/frame' && r.status()===200)previews++;});
  await connect();
  if(!baseline){
    const settings=await sender.evaluate(()=>({hint:track.contentHint,sdp:pc.remoteDescription.sdp}));
    assert.equal(settings.hint,'text');
    assert.match(settings.sdp,/x-google-start-bitrate=\d+/);
    assert.doesNotMatch(settings.sdp,/a=fmtp:\d+ apt=[^\r\n]*x-google-start-bitrate/);
  }
  await delay(20500);
  const cold=await phone.evaluate(()=>window.presentations.slice());
  for(const [start,end] of [[0,5000],[5000,10000],[10000,20000]]){
    const series=cold.filter(s=>s.ms>=start && s.ms<=end);
    assert.ok(series.length>1,'No scrolling presentations in the startup interval.');
    const a=series[0],b=series.at(-1);console.log('Startup',start/1000,end/1000,'s, displayed FPS',Math.round(1000*(b.shown-a.shown)/(b.ms-a.ms)), 'short edges', [...new Set(series.map(s=>Math.min(s.width,s.height)))]);
  }
  console.log('Startup JPEG previews',previews);
  if(!baseline)assert.equal(previews,1);
  const peerID=host.peer.videoID;
  pressure=true;
  await phone.evaluate(()=>{
    const pc=window.testReceiver,stats=pc.getStats.bind(pc);
    let initial;
    pc.getStats=async()=>{
      const reports=await stats(),copy=new Map(reports);
      for(const [k,r] of reports)if(r.type==='inbound-rtp' && r.kind==='video'){
        initial??=r;
        const frames=Math.round((r.timestamp-initial.timestamp)*0.045);
        copy.set(k,{...r,framesReceived:initial.framesReceived+frames,framesDecoded:initial.framesDecoded+frames,
          packetsLost:initial.packetsLost,framesDropped:initial.framesDropped});
      }
      return copy;
    };
    window.feedbackAt=window.presentations.at(-1).ms;
  });
  await delay(11500);
  const result=await phone.evaluate(()=>{
    const samples=window.presentations.filter(s=>s.ms>window.feedbackAt+9500);
    const centers=window.presentations.filter(s=>Number.isFinite(s.x)).map(s=>s.x);
    return {sizes:[...new Set(samples.map(s=>s.width+'x'+s.height))],wander:Math.max(...centers)-Math.min(...centers)};
  });
  console.log('45 sent / 45 received / 45 decoded',result);
  if(!baseline){
    assert.deepEqual(result.sizes,[width+'x'+height]);
    const placement=()=>phone.locator('#movie').evaluate(m=>m.getBoundingClientRect().toJSON());
    const fullRect=await placement();
    forceRecovery=true;
    await phone.waitForFunction(()=>Math.min(movie.videoWidth,movie.videoHeight)===720,null,{timeout:8000});
    await delay(900);
    assert.deepEqual(await placement(),fullRect);
    forceRecovery=false;
    await phone.waitForFunction(w=>movie.videoWidth===w,width,{timeout:8000});
    await delay(900);
    assert.deepEqual(await placement(),fullRect);
    const drift=await phone.evaluate(()=>{
      const centers=window.presentations.map(s=>s.x).filter(Number.isFinite);
      return Math.max(...centers)-Math.min(...centers);
    });
    console.log('Decoded reference drift, full resolution through 720p and back, CSS pixels:',drift.toFixed(2));
    assert.ok(drift<=1,'Vertical scroll moved the decoded reference by more than one CSS pixel.');
  }
  assert.equal(host.peer.videoID,peerID);
};
