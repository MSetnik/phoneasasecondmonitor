// Desktop capture can sleep between repaints. Keep only the newest captured
// frame and give each WebRTC presentation its own monotonic timestamp.
function paceDesktop(input, area, cleanFrame, onMotion) {
  const output = new MediaStreamTrackGenerator({kind:'video'});
  const writer = output.writable.getWriter();
  const reader = input && new MediaStreamTrackProcessor({track:input}).readable.getReader();
  const interval = 1000 / area.fps;
  let firstFrame, endWaiting;
  const ready=new Promise((resolve,reject)=>{firstFrame=resolve;endWaiting=reject;});
  // Native capture frames can carry a padded coded rectangle and a separate
  // visible crop. Sample fresh and repeated frames through the same surface
  // so their encoder geometry and pixel conversion stay identical.
  const surface=new OffscreenCanvas(area.width,area.height);
  const context=surface.getContext('2d',{alpha:false});
  let painted, writes=0;
  function sample(timestamp) {
    if (painted!==latest) {
      context.drawImage(latest,0,0,area.width,area.height);
      painted=latest;
    }
    return new VideoFrame(surface,{timestamp,duration:Math.round(interval*1000)});
  }
  let latest, closed = false, fetching = false, writing = false, timer;
  let lastCapture = -Infinity, lastTimestamp = -1, due = performance.now();
  let lastInspection = -Infinity, lastChange = -Infinity, previousPixels, motionContext;
  function inspect(frame, now) {
    if (now-lastInspection < 150) return;
    lastInspection=now;
    if (!motionContext) {
      motionContext=new OffscreenCanvas(48,36).getContext('2d',{alpha:false,willReadFrequently:true});
      motionContext.imageSmoothingEnabled=false;
    }
    motionContext.drawImage(frame,0,0,48,36);
    const pixels=motionContext.getImageData(0,0,48,36).data;
    // Sample actual desktop changes. A driver can deliver identical captures
    // at the full refresh rate even while the user is reading a static page.
    if (previousPixels) {
      let changed=0;
      for (let i=0;i<pixels.length;i+=4) {
        const distance=Math.abs(pixels[i]-previousPixels[i])+Math.abs(pixels[i+1]-previousPixels[i+1])+Math.abs(pixels[i+2]-previousPixels[i+2]);
        if (distance>36 && ++changed>=8) {
          const resuming=now-lastChange>=1200;
          lastChange=now;
          if(resuming)onMotion();
          break;
        }
      }
    }
    previousPixels=pixels;
  }
  function replace(frame) {
    if (closed) { frame.close(); return; }
    latest?.close();
    latest = frame;firstFrame();
    lastCapture = performance.now();
    if (onMotion) {
      try { inspect(frame,lastCapture); }
      catch { onMotion=null; } // Keep capturing if the thumbnail surface is lost.
    }
  }
  if (reader) (async () => {
    try {
      while (!closed) {
        const {value,done} = await reader.read();
        if (done) break;
        replace(value);
      }
    } catch { /* Cancelling the reader also releases pending reads. */ }
  })();
  async function fetchPixels() {
    fetching = true;
    try {
      const bytes = await cleanFrame();
      if (!closed && bytes) replace(new VideoFrame(bytes,{format:'BGRX',codedWidth:area.width,
        codedHeight:area.height,timestamp:Math.round(performance.now()*1000)}));
    } catch { /* The main process reports capture loss to the session. */ }
    finally { fetching = false; }
  }
  function tick() {
    if (closed) return;
    const now = performance.now();
    if (now >= due - 0.25) {
      const skipped = Math.max(0,Math.floor((now-due)/interval));
      due += skipped*interval;
      if (!reader && !fetching) void fetchPixels();
      if (latest && !writing && writer.desiredSize > 0) {
        const timestamp = Math.max(lastTimestamp+1,Math.round(due*1000));
        lastTimestamp = timestamp;
        const frame = sample(timestamp);
        writing = true;
        writer.write(frame).then(()=>{writes++;}).catch(()=>{}).finally(()=>{frame.close();writing=false;});
      }
      due += interval;
    }
    timer = setTimeout(tick,Math.max(1,Math.ceil(due-performance.now())));
  }
  tick();
  return {track:output, ready, count:()=>writes,
    draw(canvas){
      if(!latest)return false;
      if(canvas.width!==latest.displayWidth)canvas.width=latest.displayWidth;
      if(canvas.height!==latest.displayHeight)canvas.height=latest.displayHeight;
      canvas.getContext('2d',{alpha:false}).drawImage(latest,0,0);
      return true;
    }, moving:()=>onMotion ? performance.now()-lastChange<1200 : performance.now()-lastCapture<250, stop(){
    closed=true;clearTimeout(timer);endWaiting(Error('Capture ended.'));
    latest?.close();latest=painted=previousPixels=motionContext=null;
    reader?.cancel().catch(()=>{});input?.stop();
    writer.close().catch(()=>{});output.stop();
  }};
}
