function displayAwake(movie, retry) {
  var sharing = false, generation = 0, sentinel = null, shown = true;
  function visible() { return sharing && shown && !document.hidden; }
  function stopMedia() { movie.pause(); movie.hidden = true; }
  function media(turn) {
    if (turn !== generation || !visible()) return;
    movie.hidden = false;
    movie.muted = true;
    var started = movie.play();
    if (started && started.catch) started.catch(function () {
      if (turn === generation && visible()) retry.hidden = false;
    });
  }
  function sync() {
    var turn = ++generation;
    retry.hidden = true;
    if (sentinel) { sentinel.release().catch(function () {}); sentinel = null; }
    stopMedia();
    if (!visible()) return;
    if (!navigator.wakeLock || !navigator.wakeLock.request) { media(turn); return; }
    navigator.wakeLock.request('screen').then(function (lock) {
      if (turn !== generation || !visible()) { lock.release().catch(function () {}); return; }
      sentinel = lock;
      lock.addEventListener('release', function () {
        if (sentinel === lock) { sentinel = null; media(turn); }
      });
    }).catch(function () { media(turn); });
  }
  retry.onclick = sync;
  document.addEventListener('visibilitychange', sync);
  window.addEventListener('pagehide', function () { shown = false; sync(); });
  window.addEventListener('pageshow', function () { shown = true; sync(); });
  return function (active) {
    if (sharing !== active) { sharing = active; sync(); }
  };
}

// Use the same centered rectangle as CSS object-fit for display, touch and cursor.
function displayGeometry(surface, movie, picture, button) {
  var fit = false, box = null, changed, desktopWidth=0, desktopHeight=0;
  function update() {
    var video = !movie.hidden && movie.videoWidth > 0;
    var anchored = video && desktopWidth>0 && desktopHeight>0;
    var w = video ? (anchored ? desktopWidth : movie.videoWidth) : picture.naturalWidth;
    var h = video ? (anchored ? desktopHeight : movie.videoHeight) : picture.naturalHeight;
    var width = surface.clientWidth, height = surface.clientHeight;
    box = null;
    if (w && h && width && height) {
      var sx = width / w, sy = height / h;
      button.hidden = Math.min(sx,sy) / Math.max(sx,sy) >= 0.99;
      var scale = fit ? Math.min(sx,sy) : Math.max(sx,sy);
      var dw = w * scale, dh = h * scale;
      var left=(width-dw)/2,top=(height-dh)/2;
      if (anchored) {
        var dpr=window.devicePixelRatio || 1;
        var snap=value=>Math.round(value*dpr)/dpr;
        dw=snap(left+dw)-snap(left);dh=snap(top+dh)-snap(top);
        left=snap(left);top=snap(top);
      }
      box = {left:left, top:top, width:dw, height:dh};
    } else button.hidden = true;
    // The encoder may round width and height independently at a lower scale.
    // Project every video frame into the same desktop rectangle as the input.
    if (movie.style) {
      movie.style.objectFit=anchored && box ? 'fill' : '';
      for (var key of ['left','top','width','height']) movie.style[key]=anchored && box ? box[key]+'px' : '';
    }
    if (changed) changed();
  }
  button.onclick = function () {
    fit = !fit;
    surface.dataset.fit = fit ? 'contain' : 'cover';
    button.textContent = fit ? 'Fill screen' : 'Show entire desktop';
    update();
  };
  movie.addEventListener('resize',update);
  movie.addEventListener('loadedmetadata',update);
  movie.addEventListener('emptied',update);
  picture.addEventListener('load',update);
  if (window.ResizeObserver) new ResizeObserver(update).observe(surface);
  else window.addEventListener('resize',update);
  update();
  return {bounds:function () { return box; }, onChange:function (fn) { changed=fn; },
    setDesktop:function (w,h) { desktopWidth=w;desktopHeight=h;update(); }};
}

// One pointer for both transports. Only a point reported on the shared desktop is visible.
function displayCursor(geometry, element) {
  var visibleStamp = 0, stamp = -1, remote = null, local = null, settle;
  function draw() {
    var point = local || remote;
    if (!point) { element.hidden = true; return; }
    var box = geometry.bounds();
    if (!box) { element.hidden = true; return; }
    element.style.transform = 'translate3d(' + (box.left + box.width * point.x) + 'px,' + (box.top + box.height * point.y) + 'px,0)';
    element.hidden = false;
  }
  function receive(packet) {
    if (typeof packet !== 'string') return;
    var fields = packet.split(',').map(Number);
    if (fields.length !== 3 || !fields.every(Number.isSafeInteger) || fields[0] <= stamp) return;
    var x = fields[1], y = fields[2];
    if (!(x === -1 && y === -1) && (x < 0 || x > 65535 || y < 0 || y > 65535)) return;
    var changed = !remote || remote.x !== x / 65535 || remote.y !== y / 65535;
    if (changed) visibleStamp = local || x < 0 ? 0 : fields[0];
    stamp = fields[0];
    remote = x < 0 ? null : {x:x / 65535, y:y / 65535};
    if (remote && local && Math.abs(remote.x - local.x) < 0.002 && Math.abs(remote.y - local.y) < 0.002) {
      clearTimeout(settle); local = null;
    }
    draw();
  }
  function preview(point) {
    if (stamp < 0) return;
    visibleStamp = 0; local = point; draw();
    clearTimeout(settle);
    settle = setTimeout(function () { local = null; draw(); }, 140);
  }
  function reset() {
    clearTimeout(settle); local = remote = null; stamp = -1; visibleStamp = 0; draw();
  }
  geometry.onChange(draw);
  return {visibleStamp:function () { return remote && !local ? visibleStamp : 0; }, receive:receive, preview:preview, reset:reset, active:function () { return stamp >= 0; }};
}

function displayTouch(surface, getToken, hint, onGrant, notify, supports, onTargetChange, inputChannel, cursor, geometry) {
  var grant = '', sequence = Date.now() * 1000, queue = [], pointer = null;
  var inFlight = 0, generation = 0, channel = null;
  var motionTail = null;
  var contact = surface.querySelector('#contact');
  var hold, dragHeartbeat, rightClick = false;
  function enable(value) {
    value = window.PointerEvent ? (value || '') : '';
    if (value === grant) return;
    clearPointer();
    resetDelivery();
    rightClick = false;
    grant = value;
    surface.classList.toggle('interactive', !!grant);
    hint.textContent = grant ? 'Hold and release to right-click. Hold and drag to move.' : 'Enable touch control on your computer.';
    onGrant(grant);
  }
  function resetDelivery() {
    generation++;
    inFlight = 0; channel = null; queue = []; motionTail = null;
  }
  function postHTTP(command, done) {
    var req = new XMLHttpRequest();
    req.open('POST', '/touch');
    req.setRequestHeader('Authorization', 'Bearer ' + getToken());
    req.setRequestHeader('X-Touch-Grant', grant);
    req.setRequestHeader('Content-Type', 'application/json');
    req.timeout = 1800;
    req.onloadend = function () { done(req); };
    req.send(JSON.stringify(command));
  }
  function pump() {
    if (!grant || !queue.length) return;
    // Ordered WebRTC messages can be sent before the preceding reply arrives.
    // Drain one transport before switching so a late move can't overtake a release.
    if (!inFlight) channel = inputChannel();
    while (queue.length && inFlight < (channel ? channel.touchWindow() : 1)) {
      send(queue.shift());
    }
  }
  function send(command) {
    var turn = generation;
    command.sequence = ++sequence;
    inFlight++;
    function complete(reply) {
      if (turn !== generation) return;
      inFlight--;
      if (reply.status !== 204) {
        clearPointer();
        resetDelivery();
        if (reply.status === 403) enable('');
        if (command.action !== 'cancel') {
          var message = reply.status === 409 && reply.responseText || 'Command not confirmed. Check the connection and touch permission.';
          onTargetChange('failed', message); notify(message);
          if (grant) enqueue('cancel', {x:0,y:0});
        }
        return;
      }
      if (command.action === 'tap' || command.action === 'keyboardShortcut') onTargetChange(command.action);
      pump();
    }
    if (channel) channel.touch(grant, command, complete); else postHTTP(command, complete);
  }
  function enqueue(action, p, dx, dy, beginScroll) {
    if (!grant) return;
    if (cursor && ['point','tap','down','move','up','rightClick'].indexOf(action) !== -1) cursor.preview(p);
    var last = queue[queue.length - 1];
    if (!beginScroll && last && last === motionTail && last.action === action && (action === 'move' || action === 'scroll')) {
      last.x = p.x; last.y = p.y;
      if (action === 'scroll') {
        last.dx = Math.max(-2, Math.min(2, last.dx + dx));
        last.dy = Math.max(-2, Math.min(2, last.dy + dy));
      }
    } else {
      motionTail = {action: action, x: p.x, y: p.y, dx: dx, dy: dy};
      if (beginScroll) motionTail.beginScroll=true;
      queue.push(motionTail);
    }
    pump();
  }
  function position(event, clamp) {
    var box = geometry.bounds(), rect = surface.getBoundingClientRect();
    if (!box) return null;
    var x = (event.clientX - rect.left - box.left) / box.width;
    var y = (event.clientY - rect.top - box.top) / box.height;
    if (!clamp && (x < 0 || x > 1 || y < 0 || y > 1)) return null;
    return {x: Math.max(0, Math.min(1, x)), y: Math.max(0, Math.min(1, y))};
  }
  function clearPointer() {
    clearTimeout(hold); clearInterval(dragHeartbeat);
    surface.removeEventListener('pointerrawupdate', pointerMoved);
    motionTail = null;
    contact.hidden = true;
    var id = pointer && pointer.id;
    pointer = null;
    if (id != null && surface.hasPointerCapture(id)) surface.releasePointerCapture(id);
  }
  function cancel() {
    if (pointer && pointer.mode === 'drag') enqueue('cancel', pointer.last);
    clearPointer();
  }
  function startDrag() {
    pointer.mode = 'drag';
    if ('onpointerrawupdate' in window) surface.addEventListener('pointerrawupdate', pointerMoved, {passive:true});
    enqueue('down', pointer.start);
    dragHeartbeat = setInterval(function () { if (pointer) enqueue('move', pointer.last); }, 900);
  }
  function markContact(e) {
    contact.style.transform = 'translate3d(' + e.clientX + 'px,' + e.clientY + 'px,0)';
  }
  surface.addEventListener('pointerdown', function (e) {
    if (!grant || pointer || !e.isPrimary || e.button !== 0) return;
    var p = position(e, false);
    if (!p) return;
    e.preventDefault();
    surface.setPointerCapture(e.pointerId);
    pointer = {id: e.pointerId, lastMoveAt: e.timeStamp, start: p, last: p, px: e.clientX, py: e.clientY, mode: 'tap'};
    if (e.pointerType === 'touch' || e.pointerType === 'pen') {
      markContact(e);
      contact.hidden = false;
    }
    if (rightClick) {
      rightClick = false;
      notify('');
      pointer.mode = 'consumed';
      enqueue('rightClick', p);
      return;
    }
    // Position the real cursor on contact. Only a completed tap can click.
    if (!contact.hidden && supports('point') && (inputChannel() || (cursor && cursor.active()))) enqueue('point', p);
    hold = setTimeout(function () {
      if (!pointer || pointer.mode !== 'tap') return;
      if (supports('rightClick')) pointer.mode = 'held';
      else startDrag();
    }, 420);
  });
  function move(e) {
    if (pointer.mode === 'consumed' || e.timeStamp < pointer.lastMoveAt) return;
    pointer.lastMoveAt = e.timeStamp;
    if (!contact.hidden) markContact(e);
    var p = position(e, true);
    if (!p) { cancel(); return; }
    if (pointer.mode === 'tap' || pointer.mode === 'held') {
      if (Math.hypot(e.clientX - pointer.px, e.clientY - pointer.py) < 7) return;
      clearTimeout(hold);
      if (pointer.mode === 'held') {
        startDrag();
      } else {
        pointer.mode = 'scroll';
        pointer.beginScroll = true;
        var across=Math.abs(e.clientX-pointer.px), down=Math.abs(e.clientY-pointer.py);
        if (down>=2*across) pointer.axis='vertical';
        else if (across>=2*down) pointer.axis='horizontal';
      }
    }
    var dx = p.x - pointer.last.x, dy = p.y - pointer.last.y;
    if (pointer.axis==='vertical') dx=0;
    if (pointer.axis==='horizontal') dy=0;
    if (dx || dy) {
      if (pointer.mode === 'drag') enqueue('move', p);
      else {
        enqueue('scroll', pointer.start, dx, dy, pointer.beginScroll);
        pointer.beginScroll=false;
      }
    }
    pointer.last = p;
  }
  function pointerMoved(e) {
    if (pointer && e.pointerId === pointer.id) move(e);
  }
  surface.addEventListener('pointermove', pointerMoved);
  surface.addEventListener('pointerup', function (e) {
    if (!pointer || e.pointerId !== pointer.id) return;
    move(e);
    if (!pointer) return;
    if (pointer.mode === 'tap') enqueue('tap', pointer.start);
    if (pointer.mode === 'held') enqueue('rightClick', pointer.start);
    if (pointer.mode === 'drag') enqueue('up', pointer.last);
    clearPointer();
  });
  ['pointercancel','lostpointercapture'].forEach(function (name) {
    surface.addEventListener(name, function (e) { if (pointer && e.pointerId === pointer.id) cancel(); });
  });
  surface.addEventListener('contextmenu', function (e) { if (grant) e.preventDefault(); });
  document.addEventListener('visibilitychange', function () { if (document.hidden) cancel(); });
  window.addEventListener('pagehide', cancel);
  window.addEventListener('resize', cancel);
  return {enable: enable, cancel: cancel,
    armRight: function (active) { rightClick = !!grant && active; },
    key: function (shortcut) {
      if (grant) { queue.push({action:'keyboardShortcut', shortcut:shortcut, x:0.5, y:0.5}); pump(); }
    },
    shortcut: function (name) { enqueue(name, {x: 0.5, y: 0.5}); }};
}
