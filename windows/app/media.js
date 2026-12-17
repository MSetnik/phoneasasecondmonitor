'use strict';
const canvas=document.createElement('canvas');
let track,stream,pc,videoID,sender,frames,previousTime,fps,level,pacer,cursorChannel;
let generation=0,pictureQuality='fast',bitrate=30000000,captureArea,previousWrites;
let requestedDetail=0,limitKbps=0,appliedKbps=0,encoderUpdate=Promise.resolve();
capture.onCursor(packet=>{
  if(cursorChannel?.readyState==='open' && cursorChannel.bufferedAmount<256)cursorChannel.send(packet);
});
function closePeer(){if(pc)pc.close();pc=null;cursorChannel=null;sender=null;videoID=null;frames=previousTime=previousWrites=undefined;level=-1;requestedDetail=limitKbps=appliedKbps=0;encoderUpdate=Promise.resolve();}
function stop(){++generation;closePeer();pacer?.stop();pacer=null;track=stream=null;}
async function configureEncoder(active,detail,kbps) {
  const params=active.getParameters();
  if(!params.encodings?.length)return;
  // Keep desktop geometry and DPI fixed. Only the encoded stream changes size.
  const scale=videoDownscale(captureArea.width,captureArea.height,pictureQuality,detail);
  // Receiver feedback selects the size. A second automatic downscale makes
  // text unreadable even when the selected fast profile fits the connection.
  params.degradationPreference='maintain-resolution';
  const pictureBitrate=detail===3 ? Math.min(12000000,8000000*fps/60) :
    pictureQuality!=='fast'?Math.round(bitrate/(scale*scale)):[30000000,18000000,10000000][detail];
  Object.assign(params.encodings[0],{maxFramerate:fps,
    maxBitrate:kbps?Math.min(pictureBitrate,kbps*1000):pictureBitrate,
    scaleResolutionDownBy:scale});
  await active.setParameters(params);
  if(active===sender){level=detail;appliedKbps=kbps;}
}
function updateEncoder() {
  const active=sender;
  const next=encoderUpdate.then(async()=>{
    if(!active || active!==sender)return;
    const detail=pictureQuality!=='fast' || requestedDetail===3 || pacer.moving() ? requestedDetail : 0;
    if(level!==detail || appliedKbps!==limitKbps)await configureEncoder(active,detail,limitKbps);
  });
  // Serialize the getParameters/setParameters transaction across motion changes
  // and receiver reports. A failed or superseded update can be retried.
  encoderUpdate=next.catch(()=>{});
  return next;
}
async function offer(id,cursor){
  closePeer();const peer=pc=new RTCPeerConnection({iceServers:[]});videoID=id;
  sender=peer.addTrack(track,stream);
  const transceiver=peer.getTransceivers()[0],codecs=RTCRtpSender.getCapabilities('video')?.codecs || [];
  const vp8=codecs.filter(c=>c.mimeType.toLowerCase()==='video/vp8');
  if(vp8.length && transceiver.setCodecPreferences){
    transceiver.setCodecPreferences([...vp8,...codecs.filter(c=>!vp8.includes(c))]);
  }
  if(cursor==='separate')cursorChannel=peer.createDataChannel('cursor',{ordered:false,maxRetransmits:0});
  const data=peer.createDataChannel('keyboard',{ordered:true});
  let queued=0;
  data.onmessage=async e=>{
    if(peer!==pc||typeof e.data!=='string'||e.data.length>18000||++queued>40){data.close();return;}
    try{
      const msg=JSON.parse(e.data);
      const result=await capture.input(id,msg);
      if(data.readyState==='open')data.send(JSON.stringify({id:msg.id,...result}));
    }catch{}finally{queued--;}
  };
  await peer.setLocalDescription(await peer.createOffer());
  if(peer!==pc)throw Error('Connection ended.');
  await updateEncoder();
  if(peer.iceGatheringState!=='complete')await new Promise(resolve=>{
    const end=()=>{clearTimeout(timer);peer.removeEventListener('icegatheringstatechange',change);resolve();};
    const change=()=>{if(peer.iceGatheringState==='complete')end();};
    const timer=setTimeout(end,2000);peer.addEventListener('icegatheringstatechange',change);change();
  });
  if(peer!==pc)throw Error('Connection ended.');
  return peer.localDescription.sdp;
}
function initialVideoBitrate(sdp,kbps) {
  const sections=sdp.split(/(?=^m=)/m);
  return sections.map(section=>{
    if(!section.startsWith('m=video '))return section;
    const codecs=[...section.matchAll(/^a=rtpmap:(\d+) (?:H264|VP8)\/[^\r\n]+/gmi)];
    for(const [mapping,pt] of codecs){
      const fmtp=new RegExp('^a=fmtp:'+pt+' [^\\r\\n]+','m');
      const parameters=fmtp.exec(section);
      const hint='x-google-start-bitrate='+kbps;
      if(!parameters) section=section.replace(mapping,mapping+'\r\na=fmtp:'+pt+' '+hint);
      else if(!parameters[0].includes('x-google-start-bitrate=')) section=section.replace(fmtp,line=>line+';'+hint);
    }
    return section;
  }).join('');
}
const operations={
  async start({source,area,cursor,quality}){
    stop();
    const current=generation;
    let input;
    if(cursor!=='separate'){
      const desktop=await navigator.mediaDevices.getUserMedia({audio:false,video:{mandatory:{
        chromeMediaSource:'desktop',chromeMediaSourceId:source,minWidth:area.width,maxWidth:area.width,
        minHeight:area.height,maxHeight:area.height,maxFrameRate:area.fps}}});
      input=desktop.getVideoTracks()[0];
    }
    if(current!==generation){input?.stop();throw Error('Capture ended.');}
    pictureQuality=quality || 'fast';captureArea=area;
    const onMotion=videoDownscale(area.width,area.height,pictureQuality,2)>1 ? ()=>{
      if(pictureQuality==='fast' && requestedDetail>0)void updateEncoder();
    } : null;
    try {pacer=paceDesktop(input,area,capture.cleanFrame,onMotion);} catch(error){input?.stop();throw error;}
    fps=area.fps;track=pacer.track;stream=new MediaStream([track]);
    if(pictureQuality!=='fast')track.contentHint='text';
    bitrate=Math.round(Math.max(30000000,Math.min(65000000,area.width*area.height*fps*0.25)));
    await pacer.ready;return true;
  },
  stop,closePeer,offer:({id,cursor})=>offer(id,cursor),
  async answer({id,sdp}){
    if(id!==videoID||!pc)throw Error('Video session ended.');
    const peer=pc;
    // Seed Chromium's first estimate for this LAN video session. This is
    // neither a bandwidth floor nor a limit on subsequent congestion control.
    const kbps=Math.round(Math.max(1500,Math.min(6000,captureArea.width*captureArea.height*fps*0.05/1000)));
    const initial=initialVideoBitrate(sdp,kbps);
    try{await peer.setRemoteDescription({type:'answer',sdp:initial});}
    catch(error){
      if(peer!==pc || initial===sdp || peer.signalingState!=='have-local-offer')throw error;
      await peer.setRemoteDescription({type:'answer',sdp});
    }
  },
  async renegotiate({id,sdp}){
    const peer=pc;
    if(id!==videoID || !peer || peer.signalingState!=='stable')throw Error('Video session changed.');
    await peer.setRemoteDescription({type:'offer',sdp});
    try{
      await peer.setLocalDescription(await peer.createAnswer());
    }catch(error){
      if(peer.signalingState==='have-remote-offer')await peer.setRemoteDescription({type:'rollback'});
      throw error;
    }
    if(peer!==pc)throw Error('Video session ended.');
    // The answer is already committed. A transient encoder-parameter error
    // must not discard it; the next status report retries the same limits.
    level=-1;await updateEncoder().catch(()=>{});
    return peer.localDescription.sdp;
  },
  async stats({detail,limitKbps:receiverLimit=0}){
    if(!sender||!pc)throw Error('Video session ended.');
    requestedDetail=detail;
    limitKbps=receiverLimit;
    await updateEncoder();
    const moving=pacer.moving();
    let sent=-1,paced=-1,cpuLimited=false;
    for(const report of (await sender.getStats()).values()){
      if(report.type!=='outbound-rtp'||report.kind!=='video')continue;
      const count=report.framesSent??report.framesEncoded;
      cpuLimited=report.qualityLimitationReason==='cpu';
      if(frames!==undefined && report.timestamp>previousTime)sent=Math.round((count-frames)*1000/(report.timestamp-previousTime));
      const writes=pacer?.count();
      if(previousWrites!==undefined && report.timestamp>previousTime) paced=Math.round((writes-previousWrites)*1000/(report.timestamp-previousTime));
      frames=count;previousWrites=writes;previousTime=report.timestamp;
    }
    return {fps:sent,paced,moving,cpuLimited};
  },
  async jpeg(){
    if(!pacer?.draw(canvas))return null;
    const blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/jpeg',pictureQuality==='fast'?0.83:0.94));
    return new Uint8Array(await blob.arrayBuffer());
  }
};
capture.listen(async ({id,op,args})=>{try{const result=await operations[op](args);capture.reply(id,result,null);}catch(e){capture.reply(id,null,e.message);}});
