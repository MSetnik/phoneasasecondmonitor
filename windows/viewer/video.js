// A receive-only LAN peer. Browsers without WebRTC continue using the JPEG viewer.
(function () {
  'use strict';
  if (!window.RTCPeerConnection || !window.fetch) return;

  var intervals = [], previous = 0, refreshHz = 60;
  function measureRefresh(time) {
    var delta = time - previous;
    previous = time;
    if (delta >= 5 && delta <= 50) intervals.push(delta);
    if (intervals.length >= 10) {
      var sorted = intervals.slice().sort(function (a, b) { return a - b; });
      refreshHz = Math.round(1000 / sorted[Math.floor(sorted.length / 3)]);
    }
    if (intervals.length < 60) requestAnimationFrame(measureRefresh);
  }
  requestAnimationFrame(measureRefresh);

  function start(token, displayHeaders, onLive, onEnd, retryCodec, onTouchGrant, onInputClosed, onDemoTime, onCursor, geometry) {
    var movie = document.getElementById('movie');
    var quality = document.getElementById('quality'), separateCursor = false, motionScaling = false;
    var offeredLayout, decodedRate=null, receivedRate=null;
    var pc, id, closed = false, live = false, liveSince = 0, frameCallback, watchdog, tick, disconnectTimer;
    var firstCount, firstTime, rendered = null, sent = null, target = null, codec = 'Video';
    var previousPlayback, playbackFPS = null;
    var detail = 0, badSamples = 0, goodSamples = 0, frozenSamples = 0, previousStats;
    var deliveryControl = false, limitKbps = 0, deliveryGood = 0, lastCut = -Infinity;
    var decoderRecovery=false, decoderLimited=false, decoderBad=0, decoderGood=0, restoreAfter=10;
    var alternateCodec=null, triedAlternate=false, codecTrial=null;
    var frameAge = null, lastFrameTime = 0, roundTrip = null, bufferDelay = null;
    var cursorChannel, cursorPoll, lastCursorAt = 0;
    async function pollMissingCursor() {
      if (closed) return;
      var fresh = cursorChannel && cursorChannel.readyState === 'open' && performance.now() - lastCursorAt < 550;
      if (!fresh) {
        try {
          var packet = await (await call('GET', '/video-cursor')).text();
          if (!closed) onCursor(packet);
        } catch (_) {}
      }
      if (!closed) cursorPoll = setTimeout(pollMissingCursor, fresh ? 250 : 32);
    }
    var inputChannel, nextInputID = 0, pendingInputs = new Map();
    function closeInput() {
      var hadChannel = !!inputChannel;
      inputChannel = null;
      pendingInputs.forEach(function (done) { done({status:0}); });
      pendingInputs.clear();
      if (hadChannel) onInputClosed(handle);
    }
    function input(kind, grant, command, done) {
      if (!inputChannel || inputChannel.readyState !== 'open') { done({status:0}); return; }
      var id = ++nextInputID;
      var timer = setTimeout(function () { complete({status:0}); }, kind === 'touch' ? 1800 : 3500);
      function complete(reply) { clearTimeout(timer); pendingInputs.delete(id); done(reply); }
      pendingInputs.set(id, complete);
      try { inputChannel.send(JSON.stringify({kind:kind, id:id, token:token, grant:grant, body:JSON.stringify(command)})); }
      catch (_) { complete({status:0}); }
    }
    async function call(method, path, body) {
      var headers = Object.assign(displayHeaders(), {Authorization: 'Bearer ' + token});
      if (id) headers['X-Video-ID'] = id;
      if (path === '/video-status') {
        headers['X-Video-Detail'] = String(decoderLimited ? 3 : detail);
        if (deliveryControl) headers['X-Video-Kbps'] = String(limitKbps);
        if (live) headers['X-Video-Playing'] = '1';
      }
      var abort = window.AbortController && new AbortController();
      var timer = abort && setTimeout(function () { abort.abort(); }, 5500);
      try {
        var res = await fetch(path, {method: method, headers: headers, body: body, cache: 'no-store', signal: abort ? abort.signal : undefined});
        if (!res.ok) {
          var failure = Error('Video ' + res.status);
          failure.status = res.status;
          throw failure;
        }
        return res;
      } finally { clearTimeout(timer); }
    }
    function close(notify, resized) {
      if (closed) return;
      closed = true;
      closeInput();
      clearTimeout(cursorPoll);
      clearTimeout(watchdog); clearTimeout(tick); clearTimeout(disconnectTimer);
      if (frameCallback && movie.cancelVideoFrameCallback) movie.cancelVideoFrameCallback(frameCallback);
      movie.onloadeddata = null;
      if (pc) { pc.onconnectionstatechange = pc.oniceconnectionstatechange = pc.ontrack = null; pc.close(); }
      movie.srcObject = null;
      movie.hidden = true;
      if (geometry) geometry.setDesktop(0,0);
      movie.style.opacity = '0';
      if (id) call('POST', '/video-stop').catch(function () {});
      if (notify) onEnd(!live && !retryCodec ? alternateCodec : null, resized || (live && offeredLayout !== JSON.stringify(displayHeaders())));
    }
    function visibleFrame() {
      if (closed || live) return;
      live = true;
      liveSince = performance.now();
      clearTimeout(watchdog);
      movie.style.opacity = '1';
      onLive();
    }
    function countFrame(time, meta) {
      if (closed) return;
      visibleFrame();
      var age = meta.expectedDisplayTime - meta.captureTime;
      if (Number.isFinite(age) && age >= 0 && age < 10000) {
        frameAge = frameAge === null || time - lastFrameTime > 1000 ? age : frameAge * 0.9 + age * 0.1;
      } else { frameAge = null; }
      lastFrameTime = time;
      if (firstTime == null) { firstTime = time; firstCount = meta.presentedFrames; }
      if (time - firstTime >= 900) {
        rendered = Math.round(1000 * (meta.presentedFrames - firstCount) / (time - firstTime));
        firstTime = time; firstCount = meta.presentedFrames;
      }
      frameCallback = movie.requestVideoFrameCallback(countFrame);
    }
    function trackDelivery(seconds, kbps, loss, moving) {
      if (!deliveryControl || !live || performance.now()-liveSince<2400 || !(seconds>0 && seconds<3) ||
          sent===null || receivedRate===null || !(kbps>=0)) { deliveryGood=0; return; }
      // Whole frames can stop arriving even while the sender keeps counting
      // frames. React before decoding, independently of the desktop motion hint.
      var now=performance.now();
      var stalled=sent>=12 && receivedRate<sent*0.45;
      if (stalled && now-lastCut>=2500) {
        var ceiling=limitKbps ? limitKbps*0.75 : 12000;
        limitKbps=Math.max(1500,Math.floor(Math.min(ceiling,kbps*0.8)));
        lastCut=now;
      }
      // A still desktop uses little bandwidth and cannot establish headroom.
      // Probe upwards only after the receiver sustained the current budget.
      var delivered=sent>=12 && receivedRate>=sent*0.9 && loss<0.02;
      // After a burst the sender can be capped at only a few frames per
      // second. A moving desktop that receives those frames can probe again.
      var recovering=limitKbps>0 && moving && now-lastCut>2500 && sent>=3 &&
        sent<Math.min(36,target*0.7) && receivedRate>=sent*0.8 && loss<0.04;
      deliveryGood=limitKbps && moving && (recovering || (delivered && kbps>=limitKbps*0.65)) ? deliveryGood+seconds : 0;
      if (deliveryGood>=(recovering?3:8)) {
        limitKbps=Math.ceil(limitKbps*(recovering?2:1.25));
        if (limitKbps>=65000) limitKbps=0;
        deliveryGood=0;
      }
    }
    function codecPreferences(mime) {
      var caps=window.RTCRtpReceiver && RTCRtpReceiver.getCapabilities && RTCRtpReceiver.getCapabilities('video');
      if (!caps) return [];
      var primary=caps.codecs.filter(c=>c.mimeType.toLowerCase()===mime);
      var repair=caps.codecs.filter(c=>/^video\/(rtx|red|ulpfec|flexfec(-03)?)$/i.test(c.mimeType));
      return primary.length ? primary.concat(repair) : [];
    }
    function mimeFor(name) { return name==='VP8' ? 'video/vp8' : 'video/h264'; }
    async function changeCodec(name) {
      const peer=pc, transceiver=peer.getTransceivers()[0], previous=codecPreferences(mimeFor(codec));
      let posted=false;
      try {
        transceiver.setCodecPreferences(codecPreferences(mimeFor(name)));
        await peer.setLocalDescription(await peer.createOffer());
        posted=true;
        const answer=await (await call('POST','/video-codec',peer.localDescription.sdp)).text();
        if (closed) return false;
        await peer.setRemoteDescription({type:'answer',sdp:answer});
        previousStats=previousPlayback=undefined;
        goodSamples=badSamples=frozenSamples=decoderBad=decoderGood=0;
        return true;
      } catch (error) {
        if (!closed) {
          // If the answer was lost, the remote peer may have switched already.
          if (posted && !error.status) {close(true);return false;}
          try {
            if (peer.signalingState==='have-local-offer') await peer.setLocalDescription({type:'rollback'});
            transceiver.setCodecPreferences(previous);
          } catch (_) { close(true); }
        }
        return false;
      }
    }
    async function trackDecoder(seconds, loss) {
      if (!decoderRecovery || !live || document.hidden) return false;
      var now=performance.now();
      if (seconds>=3) {
        decoderBad=decoderGood=0;
        if (codecTrial) codecTrial.start=now;
        return false;
      }
      if (codecTrial && now-codecTrial.start>=14000) {
        var original=codecTrial.original;
        codecTrial=null;
        return changeCodec(original);
      }
      var delivered=seconds>0 && seconds<3 && sent>=15 && receivedRate>=15 && receivedRate>=sent*0.75 && loss<0.04;
      if (!delivered || decodedRate===null || now-liveSince<2500) {
        decoderBad=decoderGood=0; return false;
      }
      var ratio=Math.min(1,decodedRate/receivedRate);
      var shown=playbackFPS===null?rendered:playbackFPS;
      if (codecTrial) {
        if (now-codecTrial.start<2000 || codec!==codecTrial.alternate) return false;
        codecTrial.received+=receivedRate*seconds;
        codecTrial.decoded+=decodedRate*seconds;
        if (shown!==null) {codecTrial.shown+=shown*seconds;codecTrial.shownTime+=seconds;}
        codecTrial.seconds+=seconds;
        if (codecTrial.seconds>=5) {
          var improved=codecTrial.decoded/codecTrial.received>=Math.max(0.15,codecTrial.baseline*1.25) &&
            codecTrial.decoded/codecTrial.seconds>=Math.max(2,codecTrial.beforeDecoded*1.2) &&
            (codecTrial.beforeShown===null || !codecTrial.shownTime || codecTrial.shown/codecTrial.shownTime>=Math.max(1,codecTrial.beforeShown*1.15));
          var previousCodec=codecTrial.original;
          codecTrial=null;
          if (!improved) return changeCodec(previousCodec);
        }
        return false;
      }
      decoderBad=ratio<0.45 ? decoderBad+seconds : 0;
      decoderGood=ratio>=0.85 ? decoderGood+seconds : 0;
      if (!decoderLimited && decoderBad>=2) {
        decoderLimited=true;decoderBad=decoderGood=0;
      } else if (decoderLimited && decoderGood>=restoreAfter) {
        decoderLimited=false;decoderGood=0;
        restoreAfter=Math.min(60,restoreAfter*2);
      } else if (decoderLimited && decoderBad>=5 && alternateCodec && !triedAlternate && codec!==alternateCodec) {
        triedAlternate=true;
        var originalCodec=codec;
        if (await changeCodec(alternateCodec)) {
          codecTrial={original:originalCodec,alternate:alternateCodec,start:performance.now(),baseline:ratio,beforeDecoded:decodedRate,
            beforeShown:shown===null?null:Math.min(shown,decodedRate),received:0,decoded:0,shown:0,shownTime:0,seconds:0};
          return true;
        }
      }
      return false;
    }
    // Keep one pixel grid throughout normal scrolling. Falling below the
    // requested refresh rate alone says nothing about whether fewer pixels help.
    function trackSharpDetail(seconds,moving,cpuLimited,loss) {
      if (!(seconds>0 && seconds<3) || decoderLimited || receivedRate===null || decodedRate===null || sent===null) {
        if (decoderLimited) detail=0;
        badSamples=goodSamples=0;return;
      }
      var deliverySlow=limitKbps>0 && sent>=15 && receivedRate<sent*0.65;
      var starved=moving && limitKbps>0 && limitKbps<=3500 && sent>0 && sent<16 && receivedRate>=sent*0.75;
      var decodeSlow=receivedRate>=15 && decodedRate<receivedRate*0.75;
      var encodeSlow=moving && cpuLimited && sent<Math.min(30,target*0.45);
      var overloaded=deliverySlow || decodeSlow || encodeSlow || starved;
      var caughtUp=sent>=10 && receivedRate>=sent*0.85 && decodedRate>=receivedRate*0.9 && loss<0.025;
      badSamples=overloaded ? badSamples+seconds : 0;
      goodSamples=!overloaded && caughtUp ? goodSamples+seconds : 0;
      if (badSamples>=3) detail=starved ? 3 : 2;
      else if (goodSamples>=8) detail=0;
    }
    async function measureVideo(contentMoving,cpuLimited) {
      var report = await pc.getStats(), video, selected, nominated;
      if (closed) return;
      report.forEach(function (s) {
        if (s.type === 'inbound-rtp' && (s.kind || s.mediaType) === 'video' && typeof s.framesDecoded==='number' &&
            (!video || (s.lastPacketReceivedTimestamp || 0)>=(video.lastPacketReceivedTimestamp || 0))) video = s;
        if (s.type === 'transport' && s.selectedCandidatePairId) selected = report.get(s.selectedCandidatePairId);
        if (s.type === 'candidate-pair' && s.nominated && s.state === 'succeeded') nominated = s;
      });
      var negotiated = video && report.get(video.codecId);
      if (negotiated && negotiated.mimeType) codec = negotiated.mimeType.split('/')[1].replace(/^H264$/i,'H.264');
      var pair = selected || nominated;
      roundTrip = pair && Number.isFinite(pair.currentRoundTripTime) ? 1000 * pair.currentRoundTripTime : null;
      var old = previousStats;
      previousStats = video;
      if (movie.getVideoPlaybackQuality) {
        var current = movie.getVideoPlaybackQuality(), prior = previousPlayback;
        previousPlayback = current;
        playbackFPS = null;
        if (prior && !document.hidden && current.totalVideoFrames > 0) {
          var elapsed = (current.creationTime - prior.creationTime) / 1000;
          var total = current.totalVideoFrames - prior.totalVideoFrames;
          var discarded = current.droppedVideoFrames - prior.droppedVideoFrames;
          if (elapsed > 0 && elapsed < 3 && discarded >= 0 && discarded <= total) {
            playbackFPS = Math.round((total - discarded) / elapsed);
          }
        }
      }
      bufferDelay = null;
      if (!video || !old || video.id !== old.id || document.hidden) {
        badSamples=goodSamples=frozenSamples=deliveryGood=decoderBad=decoderGood=0;
        if (codecTrial && document.hidden) codecTrial.start=performance.now();
        await trackDecoder(0,0);
        return;
      }
      var seconds = (video.timestamp - old.timestamp) / 1000;
      var decoded = video.framesDecoded - old.framesDecoded;
      decodedRate=seconds>0 && seconds<3 && decoded>=0 ? Math.round(decoded/seconds) : null;
      var arrived = video.framesReceived - old.framesReceived;
      receivedRate=seconds>0 && seconds<3 && arrived>=0 ? Math.round(arrived/seconds) : null;
      var emitted = video.jitterBufferEmittedCount - old.jitterBufferEmittedCount;
      var buffered = 1000 * (video.jitterBufferDelay - old.jitterBufferDelay) / emitted;
      if (emitted > 0 && Number.isFinite(buffered)) bufferDelay = Math.max(0, buffered);
      var received = video.packetsReceived - old.packetsReceived;
      var lost = Math.max(0, video.packetsLost - old.packetsLost);
      var loss = received + lost >= 20 ? lost / (received + lost) : 0;
      var decodeMs = decoded > 0 ? 1000 * (video.totalDecodeTime - old.totalDecodeTime) / decoded : 0;
      trackDelivery(seconds,8*(video.bytesReceived-old.bytesReceived)/(1000*seconds),loss,contentMoving);
      if (await trackDecoder(seconds,loss) || closed) return;
      // Idle refresh frames can restore sharp text once the receiver has caught up.
      var sharp = quality && (quality.value === 'sharp' || quality.value === 'sharp1440');
      if (sharp && decoderRecovery) {
        trackSharpDetail(seconds,contentMoving,cpuLimited,loss);
        // Allow the bitrate cut and the alternative decoder to take effect.
        // A completely frozen receiver must still be able to reconnect.
        frozenSamples=contentMoving && seconds>0 && seconds<3 && sent>=10 && decoded===0 && !codecTrial ?
          frozenSamples+seconds : 0;
        if (frozenSamples>=12) close(true);
        return;
      }

      if ((!contentMoving && (detail === 0 || motionScaling)) || !(seconds > 0 && seconds < 3) ||
          (motionScaling ? decodedRate === null || !live || performance.now()-liveSince<2400 : !(decoded >= 5 * seconds || sent >= 10))) {
        badSamples = goodSamples = frozenSamples = 0; return;
      }
      frozenSamples = contentMoving && live && sent >= 10 && decoded === 0 ? frozenSamples + 1 : 0;
      if (frozenSamples >= 5 && !(codecTrial || (decoderBad>0 && alternateCodec && !triedAlternate))) { close(true); return; }
      var freshAge = frameAge !== null && performance.now() - lastFrameTime < 1000;
      var excessAge = freshAge && roundTrip !== null ? frameAge - roundTrip / 2 : null;
      // Hardware can decode multiple frames in parallel. Per-frame duration alone
      // can exceed a refresh interval even when every frame arrives on time.
      var dropped = video.framesDropped - old.framesDropped;
      // Compare actual throughput with the requested rate. A receiver can decode
      // every frame it receives and still show only six frames in a second.
      var throughput = motionScaling ? Math.min(decodedRate,sent === null ? target : sent)/target : 1;
      var presentation = motionScaling && playbackFPS !== null ? playbackFPS/Math.min(refreshHz,target) : 1;
      var sharpAtPace = sharp && throughput >= 0.85 && presentation >= 0.8 && decoded > 0 &&
        arrived > 0 && dropped >= 0 && dropped <= Math.floor(arrived * 0.03) &&
        arrived - decoded <= Math.max(2, arrived * 0.05);
      var slowDecode = !sharpAtPace && decodeMs > 950 / target;
      var latePicture = !sharpAtPace && excessAge !== null && excessAge > 100;
      var pressured = (bufferDelay !== null && bufferDelay > 60) || loss > 0.035 ||
        slowDecode || latePicture || throughput < 0.8 || presentation < 0.7 || (sent >= 10 && decoded === 0);
      var healthy = throughput >= 0.9 && presentation >= 0.85 && decoded >= 5 * seconds && (bufferDelay === null || bufferDelay < 38) && loss < 0.01 &&
        (sharpAtPace || (!(decodeMs > 750 / target) && (excessAge === null || excessAge < 70)));
      // Give a short display-only spike a second sample before softening text.
      var severe = bufferDelay > 150 || (!sharp && latePicture && excessAge > 180) || loss > 0.12 || throughput < 0.5 || presentation < 0.4;
      var immediate = severe && (!motionScaling || (sent >= target/2 && decodedRate < sent/2));
      badSamples = !contentMoving ? 0 : immediate ? 2 : (pressured || severe ? badSamples + 1 : 0);
      goodSamples = healthy ? goodSamples + 1 : 0;
      var recoverySamples = motionScaling ? 15 : sharpAtPace ? 4 : 10;
      if ((badSamples >= 2 && detail < 2) || (goodSamples >= recoverySamples && detail > 0)) {
        detail = motionScaling && severe && contentMoving ? 2 : detail + (badSamples >= 2 ? 1 : -1);
        badSamples = goodSamples = 0;
      }
    }
    async function heartbeat() {
      if (closed) return;
      if (pc.connectionState === 'closed' || pc.connectionState === 'failed') { close(true); return; }
      try {
        var response = await call('GET', '/video-status');
        var values = (await response.text()).split(',').map(Number);
        if (closed) return;
        onTouchGrant(response.headers.get('X-Touch-Grant'));
        if (onDemoTime) onDemoTime(response.headers.get('X-Demo-Remaining'));
        target = values[0]; sent = values[1] >= 0 ? values[1] : null;
        try { await measureVideo(values[2] !== 0,values[4] === 1); } catch (_) { /* Statistics are optional on older browsers. */ }
        if (closed) return;
        if (firstTime != null && performance.now() - firstTime > 2000) rendered = 0;
        tick = setTimeout(heartbeat, 900);
      } catch (error) { close(true, error.status === 409); }
    }
    async function connect() {
      offeredLayout = JSON.stringify(displayHeaders());
      var startReply = await call('POST', '/video-offer');
      var session = await startReply.json();
      separateCursor = session.cursor === 'separate';
      motionScaling = session.motionScaling === true;
      deliveryControl = session.deliveryControl === true;
      decoderRecovery = session.decoderRecovery === true;
      id = session.id;
      target = Number(session.fps);
      if (closed) { call('POST', '/video-stop').catch(function () {}); return; }
      if (geometry && decoderRecovery) geometry.setDesktop(session.width,session.height);
      var offer;
      while (!closed) {
        var reply = await call('GET', '/video-offer');
        if (reply.status === 200) { offer = await reply.text(); break; }
        await new Promise(function (resolve) { setTimeout(resolve, 100); });
      }
      if (closed) return;
      pc = new RTCPeerConnection({iceServers: []});
      pc.ondatachannel = function (event) {
        var channel = event.channel;
        if (!closed && channel.label === 'cursor' && session.cursor === 'separate' && onCursor && !cursorChannel) {
          cursorChannel = channel;
          channel.onmessage = function (event) {
            if (!closed) { lastCursorAt = performance.now(); onCursor(event.data); }
          };
          channel.onclose = function () { cursorChannel = null; };
          return;
        }
        // The existing wire label is shared with keyboard-only viewers.
        if (closed || inputChannel || channel.label !== 'keyboard') { channel.close(); return; }
        inputChannel = channel;
        channel.onclose = closeInput;
        channel.onmessage = function (event) {
          var reply;
          try { reply = JSON.parse(event.data); } catch (_) { return; }
          var complete = pendingInputs.get(reply.id);
          if (complete) complete(reply);
        };
      };
      pc.ontrack = function (event) {
        movie.muted = true;
        movie.hidden = false;
        movie.style.opacity = '0';
        if ('jitterBufferTarget' in event.receiver) {
          try { event.receiver.jitterBufferTarget = 0; } catch (_) {}
        }
        movie.srcObject = event.streams[0] || new MediaStream([event.track]);
        movie.onloadeddata = visibleFrame;
        if (movie.requestVideoFrameCallback) frameCallback = movie.requestVideoFrameCallback(countFrame);
        movie.play().catch(function () { close(true); });
      };
      function connectionChanged() {
        var state = pc.connectionState || pc.iceConnectionState;
        clearTimeout(disconnectTimer);
        if (state === 'failed' || state === 'closed') close(true);
        if (state === 'disconnected') disconnectTimer = setTimeout(function () { close(true); }, 3000);
      }
      pc.onconnectionstatechange = pc.oniceconnectionstatechange = connectionChanged;
      await pc.setRemoteDescription({type: 'offer', sdp: offer});
      var transceiver = pc.getTransceivers()[0];
      if (transceiver && transceiver.setCodecPreferences && window.RTCRtpReceiver && RTCRtpReceiver.getCapabilities) {
        var first=retryCodec || (session.preferredCodec==='VP8' ? 'VP8' : 'H.264');
        var second=first==='VP8' ? 'H.264' : 'VP8';
        var offered=name=>new RegExp('^a=rtpmap:\\d+ '+mimeFor(name).slice(6)+'/','im').test(offer);
        var preferred=offered(first) ? codecPreferences(mimeFor(first)) : [];
        var fallback=offered(second) ? codecPreferences(mimeFor(second)) : [];
        if (preferred.length) {
          transceiver.setCodecPreferences(preferred);
          if (fallback.length && !retryCodec) alternateCodec=second;
        } else if (fallback.length) transceiver.setCodecPreferences(fallback);
      }
      var answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);
      for (var i = 0; i < 40 && !closed && pc.iceGatheringState !== 'complete'; i++) {
        await new Promise(function (resolve) { setTimeout(resolve, 50); });
      }
      if (closed) return;
      var sdp = pc.localDescription.sdp;
      var primary=/^m=video \d+ \S+ (\d+)/m.exec(sdp);
      var mapping=primary && new RegExp('^a=rtpmap:'+primary[1]+' ([^/]+)','im').exec(sdp);
      if (mapping) codec=mapping[1].toUpperCase().replace(/^H264$/,'H.264');
      await call('POST', '/video-answer', sdp);
      if (session.cursor === 'separate' && onCursor) pollMissingCursor();
      heartbeat();
    }
    watchdog = setTimeout(function () { close(true); }, 12000);
    var handle = {stop: function () { close(false); }, keyboard:function (grant, command, done) { input('keyboard', grant, command, done); },
      touch:function (grant, command, done) { input('touch', grant, command, done); },
      // Allow a high-refresh gesture to continue across a slow return trip. When
      // outgoing bytes accumulate, let controls.js merge movement until a reply arrives.
      touchWindow:function () { return inputChannel && inputChannel.bufferedAmount < 2048 ? 16 : 1; },
      inputReady:function () { return !!inputChannel && inputChannel.readyState === 'open'; }};
    connect().catch(function (error) { close(true, error.status === 409); });
    return handle;
  }
  window.GalaxyVideo = {start: start, refreshHz: function () { return refreshHz; }};
}());
