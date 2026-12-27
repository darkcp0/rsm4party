// WebRTC mesh for voice, camera and screen share. Signalling goes over the room socket;
// media flows peer to peer. No recording, no server-side media.
const ICE = { iceServers: [{ urls: 'stun:stun.l.google.com:19302' }] };

export class VoiceChat {
  constructor({ send, me, onTiles, onStatus }) {
    this.send = send;
    this.me = me;
    this.onTiles = onTiles || (() => {});
    this.onStatus = onStatus || (() => {});
    this.peers = new Map(); // userId -> {pc, stream, camSender, screenTrack}
    this.names = new Map();
    this.localStream = null;
    this.camStream = null;
    this.screenStream = null;
    this.active = false;
    this.muted = false;
    this.audioCtx = null;
    this.analysers = new Map();
    this.speakingTimer = null;
  }

  get isActive() {
    return this.active;
  }

  async join() {
    if (this.active) return;
    try {
      this.localStream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
        video: false,
      });
    } catch (err) {
      this.onStatus('Microphone unavailable: ' + (err?.message || 'permission denied'));
      throw err;
    }
    this.active = true;
    this.send({ t: 'voice', on: true });
    this.onStatus('Voice on — waiting for others');
    this._render();
  }

  leave() {
    this.send({ t: 'voice', on: false });
    for (const [id] of this.peers) this._closePeer(id);
    this._stopStream(this.localStream);
    this._stopStream(this.camStream);
    this._stopStream(this.screenStream);
    this.localStream = null;
    this.camStream = null;
    this.screenStream = null;
    this.active = false;
    this.muted = false;
    if (this.speakingTimer) clearInterval(this.speakingTimer);
    this.speakingTimer = null;
    this.onStatus('Voice off');
    this._render();
  }

  async toggleMute() {
    if (!this.localStream) return false;
    this.muted = !this.muted;
    for (const t of this.localStream.getAudioTracks()) t.enabled = !this.muted;
    this.onStatus(this.muted ? 'Microphone muted' : 'Microphone live');
    return this.muted;
  }

  async toggleCamera() {
    if (!this.active) return false;
    if (this.camStream) {
      for (const [, p] of this.peers) {
        if (p.camSender) {
          try {
            p.pc.removeTrack(p.camSender);
          } catch {}
          p.camSender = null;
        }
      }
      this._stopStream(this.camStream);
      this.camStream = null;
      for (const [id] of this.peers) await this._renegotiate(id);
      this.onStatus('Camera off');
      this._render();
      return false;
    }
    try {
      this.camStream = await navigator.mediaDevices.getUserMedia({ video: { width: 1280, height: 720 } });
    } catch (err) {
      this.onStatus('Camera unavailable: ' + (err?.message || 'permission denied'));
      throw err;
    }
    const track = this.camStream.getVideoTracks()[0];
    for (const [, p] of this.peers) {
      p.camSender = p.pc.addTrack(track, this.camStream);
    }
    for (const [id] of this.peers) await this._renegotiate(id);
    this.onStatus('Camera on');
    this._render();
    return true;
  }

  async shareScreen() {
    if (!this.active) return false;
    if (this.screenStream) {
      this._stopStream(this.screenStream);
      this.screenStream = null;
      const camTrack = this.camStream?.getVideoTracks()[0] || null;
      for (const [, p] of this.peers) {
        if (p.camSender && camTrack) await p.camSender.replaceTrack(camTrack).catch(() => {});
        else if (p.camSender) {
          try {
            p.pc.removeTrack(p.camSender);
          } catch {}
          p.camSender = null;
          await this._renegotiate([...this.peers.keys()].find((k) => this.peers.get(k) === p));
        }
      }
      this.onStatus('Screen share stopped');
      return false;
    }
    try {
      this.screenStream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false });
    } catch (err) {
      this.onStatus('Screen share cancelled');
      return false;
    }
    const track = this.screenStream.getVideoTracks()[0];
    track.addEventListener('ended', () => {
      if (this.screenStream) this.shareScreen().catch(() => {});
    });
    for (const [, p] of this.peers) {
      if (p.camSender) await p.camSender.replaceTrack(track).catch(() => {});
      else p.camSender = p.pc.addTrack(track, this.screenStream);
    }
    for (const [id, p] of this.peers) if (!p.camSender) await this._renegotiate(id);
    this.onStatus('Sharing your screen');
    this._render();
    return true;
  }

  // Someone else joined or left voice. The joining side always calls, so there is no glare.
  async handleVoice(userId, on, username) {
    if (username) this.names.set(userId, username);
    if (userId === this.me.id) return;
    if (!on) {
      this._closePeer(userId);
      this._render();
    }
  }

  // Roster of people already in voice when we join: we call each of them.
  async handleRoster(users) {
    if (!this.active) return;
    for (const id of users || []) {
      if (id === this.me.id) continue;
      await this._offer(id);
    }
  }

  async handleSignal(from, data, username) {
    if (username) this.names.set(from, username);
    if (!data || !data.type) return;
    if (data.type === 'offer') {
      if (!this.active) return;
      const p = this._ensurePeer(from);
      await p.pc.setRemoteDescription({ type: 'offer', sdp: data.sdp });
      const answer = await p.pc.createAnswer();
      await p.pc.setLocalDescription(answer);
      this.send({ t: 'rtc', to: from, data: { type: 'answer', sdp: answer.sdp } });
    } else if (data.type === 'answer') {
      const p = this.peers.get(from);
      if (p) await p.pc.setRemoteDescription({ type: 'answer', sdp: data.sdp }).catch(() => {});
    } else if (data.type === 'ice') {
      const p = this.peers.get(from) || this._ensurePeer(from);
      try {
        await p.pc.addIceCandidate(data.candidate);
      } catch {}
    }
  }

  _ensurePeer(userId) {
    let p = this.peers.get(userId);
    if (p) return p;
    const pc = new RTCPeerConnection(ICE);
    p = { pc, stream: new MediaStream(), camSender: null };
    this.peers.set(userId, p);
    if (this.localStream) for (const t of this.localStream.getTracks()) pc.addTrack(t, this.localStream);
    if (this.camStream) p.camSender = pc.addTrack(this.camStream.getVideoTracks()[0], this.camStream);

    pc.onicecandidate = (e) => {
      if (e.candidate) this.send({ t: 'rtc', to: userId, data: { type: 'ice', candidate: e.candidate } });
    };
    pc.ontrack = (e) => {
      p.stream.addTrack(e.track);
      this._render();
      this._watchAudio(userId, p.stream);
    };
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'failed') {
        this.onStatus('Connection to a participant failed — retrying');
        try {
          pc.restartIce();
        } catch {}
      }
      this._render();
    };
    return p;
  }

  async _offer(userId) {
    const p = this._ensurePeer(userId);
    const offer = await p.pc.createOffer();
    await p.pc.setLocalDescription(offer);
    this.send({ t: 'rtc', to: userId, data: { type: 'offer', sdp: offer.sdp } });
  }

  async _renegotiate(userId) {
    if (!userId) return;
    const p = this.peers.get(userId);
    if (!p) return;
    await this._offer(userId);
  }

  _closePeer(userId) {
    const p = this.peers.get(userId);
    if (!p) return;
    try {
      p.pc.close();
    } catch {}
    this.peers.delete(userId);
    this.analysers.delete(userId);
  }

  _stopStream(stream) {
    if (!stream) return;
    for (const t of stream.getTracks()) {
      try {
        t.stop();
      } catch {}
    }
  }

  _watchAudio(userId, stream) {
    if (!stream.getAudioTracks().length) return;
    try {
      this.audioCtx ||= new (window.AudioContext || window.webkitAudioContext)();
      const src = this.audioCtx.createMediaStreamSource(stream);
      const analyser = this.audioCtx.createAnalyser();
      analyser.fftSize = 512;
      src.connect(analyser);
      this.analysers.set(userId, analyser);
      if (!this.speakingTimer) {
        this.speakingTimer = setInterval(() => this._checkSpeaking(), 250);
      }
    } catch {}
  }

  _checkSpeaking() {
    const levels = new Map();
    for (const [id, an] of this.analysers) {
      const buf = new Uint8Array(an.frequencyBinCount);
      an.getByteFrequencyData(buf);
      let sum = 0;
      for (const v of buf) sum += v;
      levels.set(id, sum / buf.length);
    }
    this._levels = levels;
    for (const tile of document.querySelectorAll('.video-tile[data-user]')) {
      const lvl = levels.get(tile.dataset.user) || 0;
      tile.classList.toggle('speaking', lvl > 12);
    }
  }

  peerState(userId) {
    const p = this.peers.get(userId);
    return p ? p.pc.connectionState : 'none';
  }

  _render() {
    const tiles = [];
    for (const [userId, p] of this.peers) {
      tiles.push({ userId, username: this.names.get(userId) || 'Guest', stream: p.stream, state: p.pc.connectionState });
    }
    this.onTiles(tiles);
  }
}
