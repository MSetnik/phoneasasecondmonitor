'use strict';

// Exercise capture-to-presentation timing on an active, paired test viewer.
module.exports = async function measurePresentation(page) {
  const status = await page.waitForRequest(request => new URL(request.url()).pathname === '/video-status');
  const headers = status.headers();
  return page.evaluate(runProbe, {authorization: headers.authorization, 'x-video-id': headers['x-video-id']});
};

async function runProbe(headers) {
  // The host's uptime and performance.now() have different origins. Every clock
  // reply bounds the offset between request and response on the phone's clock.
  function responseTest(call, movie, cursorStamp, progress) {
    var runId, tag, cancelled, frameID, collecting = false, pendingStep = -1;
    var lower = -Infinity, upper = Infinity, seenStamp = 0;
    var cursorSamples = [], moves = [], presentations = [];
    var watchingMotion = false, firstMotionTime = null, firstMotionGap = null, motionUntil = 0, motionDone = false;
    var previousFrame, gapLower = 0, gapUpper = 0, intervalsSeen = 0, missedCallbacks = 0;
    var canvas = document.createElement('canvas');
    canvas.width = 20; canvas.height = 2;
    var ctx = canvas.getContext('2d', {willReadFrequently:true});
    function check() { if (cancelled) throw Error(cancelled); }
    function cancel(reason) { cancelled = reason || 'Test cancelled.'; collecting = watchingMotion = false; }
    function visibility() { if (document.hidden) cancel('Test interrupted. Keep the viewer in the foreground.'); }
    function sizeChanged() { cancel('Display size changed. Run the test again.'); }
    async function clock(samples) {
      for (var i = 0; i < samples; ++i) {
        check();
        var before = performance.now();
        var host = Number(await (await call('GET','/video-clock')).text());
        var after = performance.now();
        if (!Number.isFinite(host)) throw Error('Clock calibration is unavailable.');
        // Allow for reduced timestamp precision in a browser on a local HTTP address.
        lower = Math.max(lower, before-host-1);
        upper = Math.min(upper, after-host+1);
        if (lower > upper) throw Error('Clock calibration changed. Run the test again.');
      }
    }
    function animationFrame() {
      if (!collecting) return;
      var stamp = cursorStamp();
      if (stamp > seenStamp) {
        cursorSamples.push([stamp/1000, performance.now()]);
        seenStamp = stamp;
      }
      frameID = requestAnimationFrame(animationFrame);
    }
    function videoFrame(meta) {
      var previous = previousFrame;
      previousFrame = meta;
      if (watchingMotion && firstMotionTime !== null) {
        // Reading video pixels here would stall rendering on Android. Count all
        // submissions between callbacks, including ones the main thread missed.
        if (previous && previous.expectedDisplayTime >= firstMotionTime + 100) {
          var count = meta.presentedFrames - previous.presentedFrames;
          var elapsed = meta.expectedDisplayTime - previous.expectedDisplayTime;
          if (count >= 1 && elapsed > 0 && previous.expectedDisplayTime < motionUntil) {
            gapLower = Math.max(gapLower,elapsed/count);
            gapUpper = Math.max(gapUpper,elapsed);
            intervalsSeen += count;
            missedCallbacks += count-1;
          }
        }
        if (meta.expectedDisplayTime >= motionUntil) motionDone = true;
        return;
      }
      if (!watchingMotion && (!collecting || presentations[pendingStep] != null)) return;
      if (!Number.isFinite(meta.expectedDisplayTime) || !movie.videoWidth || !movie.videoHeight) return;
      try {
        var w = movie.videoWidth, h = movie.videoHeight, rows = watchingMotion ? 1 : 2;
        ctx.imageSmoothingEnabled = false;
        for (var row = 0; row < rows; ++row) {
          ctx.drawImage(movie, w * (row ? 0.52 : 0.12), Math.floor(h/2), w*0.36, 1, 0,row,20,1);
        }
        var bytes = ctx.getImageData(0,0,20,rows).data;
        for (var side = 0; side < rows; ++side) {
          var word = 0;
          for (var col = 0; col < 20; ++col) word = (word << 1) | Number(bytes[4*(20*side+col)] > 128);
          if (watchingMotion) {
            var frame = word & 255;
            if ((word >>> 8) === (0xB00 | tag) && frame <= 180) {
              firstMotionTime = meta.expectedDisplayTime;
              motionUntil = firstMotionTime + (180-frame)*1000/60;
              if (previous && meta.presentedFrames === previous.presentedFrames+1) {
                firstMotionGap = firstMotionTime - previous.expectedDisplayTime;
              }
            }
            return;
          }
          var step = (word >>> 3) & 31;
          if ((word >>> 8) === (0xA00 | tag) && (word & 7) === 5 && step > 0 &&
              step <= pendingStep && (step % 2) === side && presentations[step] == null) {
            presentations[step] = meta.expectedDisplayTime;
          }
        }
      } catch (_) { cancel('This browser could not read the video test marker.'); }
    }
    function summary(pairs, offset, uncertainty) {
      var values = pairs.map(pair => pair[1]-pair[0]-offset).sort((a,b) => a-b);
      if (values.some(value => value < -uncertainty)) throw Error('Inconsistent timestamps. Run the test again.');
      function percentile(q) { return Math.max(0,values[Math.ceil(q*values.length)-1]).toFixed(1); }
      if (!values.length) return null;
      return 'median ' + percentile(0.5) + ' ms' + (values.length >= 20 ? ', P95 ' + percentile(0.95) + ' ms' : '');
    }
    async function run() {
      if (!movie.requestVideoFrameCallback || !ctx) throw Error('This test needs video frame callbacks and canvas support.');
      document.addEventListener('visibilitychange',visibility);
      window.addEventListener('resize',sizeChanged);
      try {
        progress('Aligning the PC and phone clocks…');
        await clock(7); check();
        var setup = (await (await call('POST','/video-latency-start')).text()).split(' ');
        runId = setup[0]; tag = Number(setup[1]);
        if (!runId || !Number.isInteger(tag) || tag < 0 || tag > 255) throw Error('Invalid test configuration.');
        var startStamp;
        for (var step = 0; step <= 24; ++step) {
          check(); pendingStep = step;
          if (step === 1) {
            collecting = true;
            if (cursorStamp) {
              seenStamp = cursorStamp();
              frameID = requestAnimationFrame(animationFrame);
            }
          }
          progress((cursorStamp ? 'Move the PC pointer across the shared desktop. ' : '') + 'Window moves: ' + step + '/24');
          var reply = await (await call('POST','/video-latency-step',runId+' '+step)).text();
          var moved = Number(reply);
          if (!Number.isFinite(moved)) throw Error('Invalid window timestamp.');
          if (step === 1) startStamp = moved;
          moves[step] = moved;
          // Vary the interval so test movements are not locked to the display refresh.
          await new Promise(resolve => setTimeout(resolve,310+(step*19)%61));
        }
        for (var wait = 0; wait < 8 && presentations[24] == null; ++wait) {
          check();
          await new Promise(resolve => setTimeout(resolve,100));
        }
        check();
        collecting = false;
        progress('Keep the desktop still. A three-second drag will start automatically.');
        await new Promise(resolve => setTimeout(resolve,1800)); check();
        watchingMotion = true;
        var dragStart = Number(await (await call('POST','/video-latency-step',runId+' 25')).text());
        if (!Number.isFinite(dragStart)) throw Error('Invalid drag timestamp.');
        progress('Measuring changes in the moving window…');
        var finishBy = performance.now()+4300;
        while (!motionDone && performance.now() < finishBy) {
          check(); await new Promise(resolve => setTimeout(resolve,100));
        }
        watchingMotion = false;
        progress('Checking clock alignment…');
        await clock(3); check();
        var offset = (lower+upper)/2, uncertainty = (upper-lower)/2;
        var videoSamples = [];
        for (var i=1; i<=24; ++i) if (presentations[i] != null) videoSamples.push([moves[i],presentations[i]]);
        var visibleMoves = cursorSamples.filter(pair => pair[0] >= startStamp);
        var arrow = summary(visibleMoves,offset,uncertainty);
        var picture = summary(videoSamples,offset,uncertainty);
        var firstDelay = firstMotionTime === null ? NaN : firstMotionTime - dragStart - offset;
        var first = Number.isFinite(firstDelay) && firstDelay >= -uncertainty ? Math.max(0,firstDelay).toFixed(1)+' ms' : 'unavailable';
        var gap = 'insufficient frames';
        if (intervalsSeen > 0) {
          // With n presentations spanning t, the largest gap is between t/n and t.
          // For adjacent callbacks, both bounds equal the actual interval.
          var low = Math.round(gapLower), high = Math.round(gapUpper);
          gap = (low === high ? String(high) : low+'–'+high)+' ms';
          if (missedCallbacks) gap += ' ('+missedCallbacks+' presentations between callbacks)';
          if (!motionDone) gap += ' · incomplete';
        }
        return ['Stream target '+setup[2]+' FPS', 'First observed change after idle: '+first,
          'Gap into first motion frame: '+(firstMotionGap === null ? 'unobserved' : Math.round(firstMotionGap)+' ms'),
          'Longest presentation gap during drag: '+gap, cursorStamp ? 'PC pointer → browser frame' : 'Original Windows cursor', !cursorStamp ? 'Captured in the video.' : arrow ? arrow+' ('+visibleMoves.length+' moves)' :
            'No moves sampled. Use Low-latency arrow and move the PC pointer on the shared desktop.',
          'PC window move → video presentation', picture ? picture+' ('+videoSamples.length+'/24 moves)' :
            'No test markers detected (0/24).', 'Clock alignment ±'+uncertainty.toFixed(1)+' ms. Presentation is estimated.'].join('\n');
      } finally {
        collecting = watchingMotion = false;
        cancelAnimationFrame(frameID);
        document.removeEventListener('visibilitychange',visibility);
        window.removeEventListener('resize',sizeChanged);
        if (runId) { try { await call('POST','/video-latency-end',runId); } catch (_) {} }
      }
    }
    return {run:run, frame:videoFrame, cancel:cancel};
  }

  const movie = document.querySelector('#movie');
  async function call(method, path, body) {
    const response = await fetch(path, {method, headers, body, signal: AbortSignal.timeout(6000)});
    if (!response.ok) throw Error(await response.text() || 'Video ' + response.status);
    return response;
  }
  const probe = responseTest(call, movie, null, () => {});
  let callback;
  function frame(time, metadata) {
    probe.frame(metadata);
    callback = movie.requestVideoFrameCallback(frame);
  }
  callback = movie.requestVideoFrameCallback(frame);
  try { return await probe.run(); }
  finally { movie.cancelVideoFrameCallback(callback); }
}
