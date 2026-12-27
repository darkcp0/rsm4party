// Runs inside the streaming page, in the user's own signed-in session.
// Finds the HTML5 <video> element, reports its state, and applies the room's commands.
// It never touches DRM, never reads media bytes, and never sees credentials.
(() => {
  if (window.__r4pInjected) return;
  window.__r4pInjected = true;

  const SITE = location.hostname;
  let video = null;
  let target = null; // { playing, time, at } in local clock terms
  let lastSent = 0;
  let pausedByRoom = false;

  function collectVideos(root, out) {
    try {
      for (const v of root.querySelectorAll('video')) out.push(v);
      for (const el of root.querySelectorAll('*')) {
        if (el.shadowRoot) collectVideos(el.shadowRoot, out);
      }
    } catch {
      /* ignore inaccessible subtrees */
    }
    return out;
  }

  function score(v) {
    const r = v.getBoundingClientRect();
    const area = Math.max(0, r.width) * Math.max(0, r.height);
    return area + (v.duration > 0 ? 50000 : 0) + (v.currentSrc ? 20000 : 0) + (v.paused ? 0 : 10000);
  }

  function pick() {
    const vids = collectVideos(document, []).filter((v) => v.isConnected);
    if (!vids.length) return null;
    vids.sort((a, b) => score(b) - score(a));
    return vids[0];
  }

  function send(payload) {
    try {
      chrome.runtime.sendMessage(payload, () => void chrome.runtime.lastError);
    } catch {
      /* service worker asleep */
    }
  }

  function report(force = false) {
    if (!video) return;
    const now = Date.now();
    if (!force && now - lastSent < 900) return;
    lastSent = now;
    send({
      type: 'state',
      site: SITE,
      playing: !video.paused && !video.ended,
      time: video.currentTime || 0,
      duration: Number.isFinite(video.duration) ? video.duration : 0,
      rate: video.playbackRate || 1,
    });
  }

  function attach(v) {
    if (!v || v === video) return;
    if (video) {
      for (const ev of EVENTS) video.removeEventListener(ev, onEvent);
    }
    video = v;
    for (const ev of EVENTS) v.addEventListener(ev, onEvent, { passive: true });
    send({ type: 'status', status: 'attached', site: SITE, duration: Number.isFinite(v.duration) ? v.duration : 0 });
    report(true);
  }

  const EVENTS = ['play', 'pause', 'seeked', 'ratechange', 'ended', 'loadedmetadata'];
  function onEvent() {
    if (onEvent.muted) return;
    report(true);
  }

  // ---------- commands from the room ----------

  function applyCommand(cmd) {
    if (!video) {
      const v = pick();
      if (!v) return;
      attach(v);
    }
    if (!cmd || !cmd.action) return;
    if (cmd.action === 'seek') {
      const t = Number(cmd.time) || 0;
      if (Math.abs(video.currentTime - t) > 0.6) {
        onEvent.muted = true;
        try {
          video.currentTime = t;
        } catch {}
        setTimeout(() => (onEvent.muted = false), 400);
      }
      target = { playing: !video.paused, time: t, at: Date.now() };
      return;
    }
    if (cmd.action === 'play') {
      const t = Number(cmd.time) || 0;
      target = { playing: true, time: t, at: Date.now() };
      if (Math.abs(video.currentTime - t) > 1.2) {
        onEvent.muted = true;
        try {
          video.currentTime = t;
        } catch {}
        setTimeout(() => (onEvent.muted = false), 400);
      }
      if (video.paused) {
        pausedByRoom = false;
        video.play().catch(() => {
          // Autoplay policy: the page needs one user gesture. Tell the popup.
          send({ type: 'status', status: 'blocked', site: SITE });
        });
      }
      return;
    }
    if (cmd.action === 'pause') {
      const t = Number(cmd.time) || 0;
      target = { playing: false, time: t, at: Date.now() };
      if (!video.paused) {
        pausedByRoom = true;
        video.pause();
      }
    }
  }

  chrome.runtime.onMessage.addListener((msg, _sender, respond) => {
    if (!msg) return;
    if (msg.type === 'command') {
      applyCommand(msg);
      respond?.({ ok: true, hasVideo: !!video });
    } else if (msg.type === 'probe') {
      respond?.({ ok: true, hasVideo: !!video, site: SITE, time: video?.currentTime || 0, playing: video ? !video.paused : false });
    }
  });

  // ---------- drift correction ----------

  setInterval(() => {
    if (!video || !video.isConnected) {
      const v = pick();
      if (v) attach(v);
      return;
    }
    if (!target) return;
    if (target.playing) {
      const expected = target.time + (Date.now() - target.at) / 1000;
      const drift = video.currentTime - expected;
      if (Math.abs(drift) > 1.0) {
        onEvent.muted = true;
        try {
          video.currentTime = expected;
        } catch {}
        setTimeout(() => (onEvent.muted = false), 400);
      }
      if (video.paused && !pausedByRoom) video.play().catch(() => {});
    } else if (!video.paused) {
      video.pause();
    }
  }, 1000);

  setInterval(() => report(), 2000);

  const first = pick();
  if (first) attach(first);
  send({ type: 'status', status: first ? 'attached' : 'waiting', site: SITE });
})();
