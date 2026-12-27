// Playback adapters. Each one talks to the platform's own supported API:
// YouTube IFrame Player API, Vimeo player postMessage API, or a plain media element.

function loadYouTubeApi() {
  if (window.YT && window.YT.Player) return Promise.resolve();
  if (!window.__ytApiPromise) {
    window.__ytApiPromise = new Promise((resolve) => {
      const prev = window.onYouTubeIframeAPIReady;
      window.onYouTubeIframeAPIReady = () => {
        if (typeof prev === 'function') prev();
        resolve();
      };
      const tag = document.createElement('script');
      tag.src = 'https://www.youtube.com/iframe_api';
      document.head.append(tag);
    });
  }
  return window.__ytApiPromise;
}

export class RoomPlayer {
  constructor(shell, { onLocalChange, onBlocked, onReady } = {}) {
    this.shell = shell;
    this.onLocalChange = onLocalChange || (() => {});
    this.onBlocked = onBlocked || (() => {});
    this.onReady = onReady || (() => {});
    this.kind = null;
    this.source = null;
    this.applying = false;
    this.yt = null;
    this.vimeo = null;
    this.media = null;
    this.lastProbe = { t: 0, wall: 0 };
    this._messageHandler = (e) => this._onMessage(e);
    window.addEventListener('message', this._messageHandler);
    this._probeTimer = null;
  }

  async mount(kind, source) {
    this.destroy();
    this.kind = kind;
    this.source = source;
    this.shell.replaceChildren();
    if (kind === 'youtube') return this._mountYouTube(source);
    if (kind === 'vimeo') return this._mountVimeo(source);
    if (kind === 'file' || kind === 'audio') return this._mountMedia(kind, source);
    return this._mountExternal(source);
  }

  destroy() {
    if (this._probeTimer) clearInterval(this._probeTimer);
    this._probeTimer = null;
    if (this.yt && this.yt.destroy) {
      try {
        this.yt.destroy();
      } catch {}
    }
    this.yt = null;
    if (this.media) {
      try {
        this.media.pause();
        this.media.removeAttribute('src');
        this.media.load();
      } catch {}
    }
    this.media = null;
    this.vimeo = null;
    this.ready = false;
    this.shell.replaceChildren();
  }

  // ---------- YouTube ----------

  async _mountYouTube(id) {
    const host = document.createElement('div');
    host.id = 'ytHost';
    host.style.width = '100%';
    host.style.height = '100%';
    this.shell.append(host);
    await loadYouTubeApi();
    await new Promise((resolve) => {
      this.yt = new window.YT.Player(host, {
        videoId: id,
        width: '100%',
        height: '100%',
        playerVars: { autoplay: 0, controls: 1, modestbranding: 1, rel: 0, playsinline: 1, origin: location.origin },
        events: {
          onReady: () => {
            this.ready = true;
            this.onReady();
            resolve();
          },
          onStateChange: (e) => {
            if (this.applying) return;
            const S = window.YT.PlayerState;
            if (e.data === S.PLAYING) this.onLocalChange({ action: 'play', position: this.currentTime });
            else if (e.data === S.PAUSED) this.onLocalChange({ action: 'pause', position: this.currentTime });
            else if (e.data === S.ENDED) this.onLocalChange({ action: 'pause', position: 0 });
          },
          onError: () => this.onBlocked('YouTube could not play this video. It may be private, age-restricted or blocked from embedding.'),
        },
      });
    });
    this._startProbe();
  }

  // ---------- Vimeo ----------

  _mountVimeo(id) {
    const iframe = document.createElement('iframe');
    const pid = 'vimeo' + Math.random().toString(36).slice(2);
    iframe.id = pid;
    iframe.src = `https://player.vimeo.com/video/${id}?api=1&player_id=${pid}&autoplay=0&title=0&byline=0`;
    iframe.allow = 'autoplay; fullscreen; picture-in-picture';
    iframe.setAttribute('allowfullscreen', '');
    this.shell.append(iframe);
    this.vimeo = { iframe, pid, ready: false, time: 0, duration: 0, playing: false, last: performance.now() };
    this.ready = true;
    this.onReady();
    this._startProbe();
  }

  _vimeoSend(method, value) {
    if (!this.vimeo) return;
    const payload = { method };
    if (value !== undefined) payload.value = value;
    try {
      this.vimeo.iframe.contentWindow.postMessage(JSON.stringify(payload), 'https://player.vimeo.com');
    } catch {}
  }

  _onMessage(e) {
    if (!this.vimeo || !/^https:\/\/player\.vimeo\.com$/.test(e.origin)) return;
    let data;
    try {
      data = typeof e.data === 'string' ? JSON.parse(e.data) : e.data;
    } catch {
      return;
    }
    if (!data || !data.event) return;
    const v = this.vimeo;
    switch (data.event) {
      case 'ready':
        v.ready = true;
        this._vimeoSend('getDuration');
        break;
      case 'play':
        v.playing = true;
        if (!this.applying) this.onLocalChange({ action: 'play', position: this.currentTime });
        break;
      case 'pause':
        v.playing = false;
        if (!this.applying) this.onLocalChange({ action: 'pause', position: this.currentTime });
        break;
      case 'seek':
        if (typeof data.seconds === 'number') v.time = data.seconds;
        if (!this.applying) this.onLocalChange({ action: 'seek', position: data.seconds });
        break;
      case 'timeupdate':
        if (typeof data.seconds === 'number') v.time = data.seconds;
        if (typeof data.duration === 'number') v.duration = data.duration;
        v.last = performance.now();
        break;
      case 'durationchange':
        if (typeof data.duration === 'number') v.duration = data.duration;
        break;
    }
  }

  // ---------- plain media ----------

  _mountMedia(kind, src) {
    const shell = this.shell;
    if (kind === 'audio') shell.classList.add('audio-mode');
    else shell.classList.remove('audio-mode');

    if (kind === 'audio') {
      const art = document.createElement('div');
      art.className = 'audio-art';
      art.innerHTML = '';
      const eq = document.createElement('div');
      eq.className = 'equalizer';
      for (let i = 0; i < 5; i++) eq.append(document.createElement('i'));
      const label = document.createElement('div');
      label.className = 'muted';
      label.textContent = 'Music room — audio plays for everyone in sync';
      art.append(eq, label);
      shell.append(art);
    }

    const media = document.createElement(kind === 'audio' ? 'audio' : 'video');
    media.controls = true;
    media.playsInline = true;
    media.preload = 'auto';
    media.src = src;
    if (kind === 'video' || kind === 'file') media.style.width = '100%';
    if (kind === 'audio') media.style.width = '90%';
    shell.append(media);
    this.media = media;

    const fire = (action) => {
      if (this.applying) return;
      this.onLocalChange({ action, position: media.currentTime });
    };
    media.addEventListener('play', () => fire('play'));
    media.addEventListener('pause', () => fire('pause'));
    media.addEventListener('seeked', () => fire('seek'));
    media.addEventListener('loadedmetadata', () => {
      this.ready = true;
      this.onReady();
    });
    media.addEventListener('error', () =>
      this.onBlocked('That media link did not load. It may block hotlinking or not be a direct file link.'),
    );
    this.ready = true;
    this.onReady();
  }

  _mountExternal(service) {
    this.shell.classList.remove('audio-mode');
    const panel = document.createElement('div');
    panel.className = 'countdown-panel';
    panel.id = 'externalPanel';
    panel.innerHTML = '';
    const title = document.createElement('div');
    title.className = 'muted';
    title.textContent = 'Manual sync room';
    const num = document.createElement('div');
    num.className = 'countdown-num';
    num.id = 'countdownNum';
    num.textContent = '—';
    const hint = document.createElement('p');
    hint.style.maxWidth = '44ch';
    hint.textContent =
      'This service cannot be controlled by a website. Press play in your own app when the countdown hits zero, or use the RSM4PARTY browser extension for automatic sync on Netflix and Disney+.';
    const open = document.createElement('a');
    open.className = 'btn';
    open.target = '_blank';
    open.rel = 'noopener noreferrer';
    open.textContent = 'Open the service';
    const urls = {
      netflix: 'https://www.netflix.com/',
      disney: 'https://www.disneyplus.com/',
      prime: 'https://www.primevideo.com/',
      max: 'https://www.max.com/',
      hulu: 'https://www.hulu.com/',
      appletv: 'https://tv.apple.com/',
      twitch: 'https://www.twitch.tv/',
      spotify: 'https://open.spotify.com/',
      gdrive: 'https://drive.google.com/',
    };
    open.href = urls[service] || 'https://www.google.com/';
    panel.append(title, num, hint, open);
    this.shell.append(panel);
    this.ready = true;
    this.onReady();
  }

  // ---------- state ----------

  get currentTime() {
    if (this.kind === 'youtube' && this.yt && this.yt.getCurrentTime) {
      try {
        return this.yt.getCurrentTime() || 0;
      } catch {
        return 0;
      }
    }
    if (this.kind === 'vimeo' && this.vimeo) {
      if (this.vimeo.playing) return this.vimeo.time + (performance.now() - this.vimeo.last) / 1000;
      return this.vimeo.time;
    }
    if (this.media) return this.media.currentTime || 0;
    return 0;
  }

  get duration() {
    if (this.kind === 'youtube' && this.yt && this.yt.getDuration) {
      try {
        return this.yt.getDuration() || 0;
      } catch {
        return 0;
      }
    }
    if (this.kind === 'vimeo' && this.vimeo) return this.vimeo.duration || 0;
    if (this.media) return this.media.duration || 0;
    return 0;
  }

  get paused() {
    if (this.kind === 'youtube' && this.yt && this.yt.getPlayerState) {
      try {
        return this.yt.getPlayerState() !== 1;
      } catch {
        return true;
      }
    }
    if (this.kind === 'vimeo' && this.vimeo) return !this.vimeo.playing;
    if (this.media) return this.media.paused;
    return true;
  }

  _applyingDo(fn) {
    this.applying = true;
    try {
      fn();
    } finally {
      setTimeout(() => {
        this.applying = false;
      }, 350);
    }
  }

  play() {
    if (this.kind === 'youtube' && this.yt) this._applyingDo(() => this.yt.playVideo());
    else if (this.kind === 'vimeo') this._applyingDo(() => this._vimeoSend('play'));
    else if (this.media) {
      const p = this.media.play();
      if (p && p.catch) p.catch(() => this.onBlocked('Your browser blocked autoplay. Press play once to join.'));
    }
  }

  pause() {
    if (this.kind === 'youtube' && this.yt) this._applyingDo(() => this.yt.pauseVideo());
    else if (this.kind === 'vimeo') this._applyingDo(() => this._vimeoSend('pause'));
    else if (this.media) this.media.pause();
  }

  seek(t) {
    const target = Math.max(0, Number(t) || 0);
    if (this.kind === 'youtube' && this.yt) this._applyingDo(() => this.yt.seekTo(target, true));
    else if (this.kind === 'vimeo') {
      this._applyingDo(() => this._vimeoSend('setCurrentTime', target));
      this.vimeo.time = target;
      this.vimeo.last = performance.now();
    } else if (this.media) {
      this._applyingDo(() => {
        this.media.currentTime = target;
      });
    }
  }

  setMuted(muted) {
    if (this.kind === 'youtube' && this.yt) {
      if (muted) this.yt.mute();
      else this.yt.unMute();
    } else if (this.kind === 'vimeo') this._vimeoSend('setMuted', !!muted);
    else if (this.media) this.media.muted = !!muted;
  }

  applyState(state, serverNowMs) {
    if (!this.ready || this.kind === 'external') return;
    const elapsed = state.playing ? Math.max(0, (serverNowMs - state.updatedAt) / 1000) * (state.rate || 1) : 0;
    const target = Math.max(0, (state.position || 0) + elapsed);
    const drift = this.currentTime - target;
    const tolerance = this.kind === 'youtube' ? 1.2 : 0.8;
    if (Math.abs(drift) > tolerance) this.seek(target);
    if (state.playing && this.paused) this.play();
    else if (!state.playing && !this.paused) this.pause();
  }

  // Hosts can seek with the platform's own controls; catch jumps and report them.
  _startProbe() {
    if (this._probeTimer) clearInterval(this._probeTimer);
    this.lastProbe = { t: this.currentTime, wall: performance.now() };
    this._probeTimer = setInterval(() => {
      if (!this.ready) return;
      const now = performance.now();
      const cur = this.currentTime;
      const dt = (now - this.lastProbe.wall) / 1000;
      const expected = this.lastProbe.t + (this.paused ? 0 : dt);
      if (Math.abs(cur - expected) > 2.5 && !this.applying) {
        this.onLocalChange({ action: 'seek', position: cur });
      }
      this.lastProbe = { t: cur, wall: now };
    }, 1000);
  }
}
