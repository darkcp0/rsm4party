import { api, el, loadMe, avatar, toast, fmtDuration, platformLabel, safeImageUrl } from './api.js';
import { topbar, footer } from './shell.js';
import { RoomPlayer } from './player.js';
import { Chat } from './chat.js';
import { VoiceChat } from './rtc.js';

const code = (new URLSearchParams(location.search).get('code') || '').toUpperCase();
topbar();
footer();

const me = await loadMe();
if (!me) {
  location.replace(`/?mode=login&next=${encodeURIComponent(location.pathname + location.search)}`);
  throw new Error('redirecting');
}

const S = {
  me: me.user,
  room: null,
  members: [],
  state: null,
  role: null,
  offset: 0,
  pings: [],
  ws: null,
  joined: false,
  mountedKey: '',
  counts: { requests: 0 },
  closed: false,
};

const gate = document.getElementById('gate');
const app = document.getElementById('app');
const playerShell = document.getElementById('playerShell');
const overlay = document.getElementById('playOverlay');
const overlayText = document.getElementById('overlayText');
const overlayBtn = document.getElementById('overlayBtn');
const syncChip = document.getElementById('syncChip');

function showGate(nodes) {
  app.classList.add('hide');
  gate.classList.remove('hide');
  gate.replaceChildren(...[].concat(nodes));
}

function toastErr(e) {
  toast(e?.message || 'Something went wrong', 'error');
}

// ---------------- clock ----------------

function serverNow() {
  return Date.now() + S.offset;
}

function send(obj) {
  if (S.ws && S.ws.readyState === 1) S.ws.send(JSON.stringify(obj));
}

function ping() {
  send({ t: 'ping', ts: Date.now() });
}

function onPong(m) {
  const rtt = Date.now() - m.ts;
  S.pings.push(m.serverTime - (m.ts + rtt / 2));
  if (S.pings.length > 5) S.pings.shift();
  const sorted = [...S.pings].sort((a, b) => a - b);
  S.offset = sorted[Math.floor(sorted.length / 2)];
}

// ---------------- player ----------------

const player = new RoomPlayer(playerShell, {
  onLocalChange: (change) => {
    if (!canControl()) return;
    send({ t: 'sync', action: change.action, position: change.position });
  },
  onBlocked: (message) => {
    showOverlay(message || 'Tap to join playback');
  },
  onReady: () => {
    if (S.state) player.applyState(S.state, serverNow());
  },
});

function canControl() {
  return S.role === 'host' || S.role === 'mod';
}

function showOverlay(text) {
  overlayText.textContent = text;
  overlay.classList.remove('hide');
}

function hideOverlay() {
  overlay.classList.add('hide');
}

overlayBtn.addEventListener('click', async () => {
  hideOverlay();
  player.setMuted(false);
  player.seek(player.currentTime);
  if (S.state?.playing) player.play();
});

// ---------------- chat ----------------

const chat = new Chat({
  send,
  me: S.me,
  getMembers: () => S.members,
  canModerate: () => canControl(),
});

// ---------------- voice ----------------

const voice = new VoiceChat({
  send,
  me: S.me,
  onStatus: (text) => {
    document.getElementById('voiceStatus').textContent = text;
  },
  onTiles: (tiles) => renderTiles(tiles),
});

function renderTiles(tiles) {
  try {
    renderTilesInner(tiles);
  } catch (err) {
    console.error('tile render failed', err);
  }
}

function renderTilesInner(tiles) {
  const host = document.getElementById('tiles');
  host.replaceChildren(
    ...tiles.map((t) => {
      const hasVideo = t.stream.getVideoTracks().length > 0;
      const audio = el('audio', { autoplay: '' });
      audio.srcObject = t.stream;
      try {
        const pr = audio.play();
        if (pr && pr.catch) pr.catch(() => {});
      } catch {}
      const label = el('span', { class: 'label', text: `${t.username}${t.state === 'connected' ? '' : ' · connecting'}` });
      if (!hasVideo) {
        audio.style.display = 'none';
        return el(
          'div',
          { class: 'video-tile audio-only', dataset: { user: t.userId } },
          avatar({ username: t.username }, 'lg'),
          label,
          audio,
        );
      }
      const video = el('video', { autoplay: '', playsinline: '' });
      video.srcObject = t.stream;
      try {
        const pr = video.play();
        if (pr && pr.catch) pr.catch(() => {});
      } catch {}
      return el('div', { class: 'video-tile', dataset: { user: t.userId } }, video, label, audio);
    }),
  );
}

// ---------------- boot ----------------

if (!code) {
  showGate(el('h2', { text: 'No room code' }), el('p', { text: 'Open an invite link or enter a code from the rooms page.' }), el('a', { class: 'btn primary', href: '/rooms.html', text: 'Browse rooms' }));
} else {
  await boot();
}

async function boot() {
  let data;
  try {
    data = await api(`/api/rooms/${code}`);
  } catch (err) {
    showGate(
      el('h2', { text: err.code === 'room_not_found' ? 'Room not found' : 'Could not open this room' }),
      el('p', { text: err.message }),
      el('a', { class: 'btn primary', href: '/rooms.html', text: 'Browse public rooms' }),
    );
    return;
  }

  if (data.room.ended) {
    showGate(el('h2', { text: 'This room has ended' }), el('p', { text: 'The host closed it. You can start a new one in a few seconds.' }), el('a', { class: 'btn primary', href: '/rooms.html', text: 'Find another room' }));
    return;
  }

  if (data.locked) {
    if (data.reason === 'private') {
      if (data.request === 'pending') {
        showWaiting();
        return;
      }
      showGate(
        el('h2', { text: 'This room is private' }),
        el('p', { text: `“${data.room.name}” is hosted by ${data.room.host}. Ask them to let you in — they will see your request instantly.` }),
        el('button', {
          class: 'btn primary',
          text: 'Request to join',
          onclick: async (e) => {
            e.currentTarget.disabled = true;
            try {
              await api(`/api/rooms/${code}/join`, { method: 'POST' });
              showWaiting();
            } catch (err) {
              toastErr(err);
              e.currentTarget.disabled = false;
            }
          },
        }),
        el('a', { class: 'btn ghost', href: '/rooms.html', text: 'Back to rooms' }),
      );
    } else {
      showGate(el('h2', { text: 'Cannot join' }), el('p', { text: 'This room is not accepting new people right now.' }));
    }
    return;
  }

  if (!data.room.myRole) {
    try {
      const res = await api(`/api/rooms/${code}/join`, { method: 'POST' });
      if (res.status === 'pending') {
        showWaiting();
        return;
      }
    } catch (err) {
      showGate(el('h2', { text: 'Could not join' }), el('p', { text: err.message }), el('a', { class: 'btn', href: '/rooms.html', text: 'Back to rooms' }));
      return;
    }
  }

  S.room = data.room;
  S.members = data.members;
  S.state = data.playback;
  S.role = data.room.myRole;
  S.joined = true;

  app.classList.remove('hide');
  gate.classList.add('hide');
  window.__room = { S, player, chat, voice, send, serverNow };
  renderChrome();
  renderMembers();
  renderRequests(data.requests || []);
  await mountPlayer();
  connect();

  setInterval(() => {
    ping();
    tick();
  }, 4000);
  setInterval(tick, 1000);
}

function showWaiting() {
  showGate(
    el('h2', { text: 'Waiting for the host' }),
    el('p', { text: 'Your request was sent. This page will open the room the moment you are approved.' }),
    el('div', { class: 'row', style: { gap: '10px' } }, el('span', { class: 'spinner' }), el('span', { class: 'muted', text: 'Checking…' })),
    el('a', { class: 'btn ghost', href: '/rooms.html', text: 'Back to rooms' }),
  );
  const timer = setInterval(async () => {
    try {
      const d = await api(`/api/rooms/${code}`);
      if (d.room.myRole) {
        clearInterval(timer);
        location.reload();
      }
      if (d.request === 'rejected') {
        clearInterval(timer);
        showGate(el('h2', { text: 'Request declined' }), el('p', { text: 'The host did not let you in. You can ask them directly or find another room.' }), el('a', { class: 'btn', href: '/rooms.html', text: 'Browse rooms' }));
      }
    } catch {}
  }, 3500);
}

// ---------------- chrome ----------------

function renderChrome() {
  document.getElementById('roomTitle').textContent = S.room.name;
  document.getElementById('kindChip').textContent = platformLabel(S.room.kind);
  document.getElementById('inviteCode').textContent = S.room.code;
  document.getElementById('inviteLink').value = `${location.origin}/room.html?code=${S.room.code}`;
  document.getElementById('controlChip').classList.toggle('hide', !canControl());
  document.getElementById('hostPanel').classList.toggle('hide', S.role !== 'host');
  document.getElementById('endBtn').classList.toggle('hide', S.role !== 'host');
  document.getElementById('lockBtn').classList.toggle('hide', S.role !== 'host');
  document.getElementById('lockBtn').textContent = S.room.locked ? 'Unlock room' : 'Lock room';
  document.getElementById('playBtn').disabled = !canControl() || S.room.kind === 'external';
  document.getElementById('seek').disabled = !canControl() || S.room.kind === 'external';
  document.getElementById('countdownBtn').classList.toggle('hide', S.room.kind !== 'external' || !canControl());
}

async function mountPlayer() {
  const key = `${S.room.kind}|${S.room.source}`;
  if (key === S.mountedKey) return;
  S.mountedKey = key;
  await player.mount(S.room.kind, S.room.source);
  if (S.room.kind === 'external') {
    document.getElementById('externalPanel')?.classList.remove('hide');
  }
  if (S.state) player.applyState(S.state, serverNow());
}

// ---------------- socket ----------------

function connect() {
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  const ws = new WebSocket(`${proto}://${location.host}/ws/room/${S.room.code}`);
  S.ws = ws;
  ws.addEventListener('open', () => {
    S.retries = 0;
    ping();
    syncChip.textContent = 'connected';
    syncChip.className = 'chip ok';
  });
  ws.addEventListener('message', (ev) => {
    let m;
    try {
      m = JSON.parse(ev.data);
    } catch {
      return;
    }
    handle(m);
  });
  ws.addEventListener('close', (ev) => {
    if (S.closed) return;
    if (ev.code === 4003 || ev.code === 4004) return;
    syncChip.textContent = 'reconnecting';
    syncChip.className = 'chip warn';
    setTimeout(connect, Math.min(8000, 800 * ++S.retries || 800));
  });
}

function handle(m) {
  switch (m.t) {
    case 'ready': {
      S.role = m.me.role;
      S.members = m.members;
      S.state = m.state;
      S.offset = m.serverTime - Date.now();
      chat.setMessages(m.messages);
      renderChrome();
      renderMembers();
      if (m.state) player.applyState(m.state, serverNow());
      for (const id of m.voiceUsers || []) if (id !== S.me.id) voice.handleVoice(id, true);
      break;
    }
    case 'chat':
      chat.add(m.message);
      break;
    case 'chat:ack':
      chat.ack(m.cid, m.message);
      break;
    case 'chat:delete':
      chat.markDeleted(m.id);
      break;
    case 'react':
      chat.applyReaction(m);
      break;
    case 'typing':
      chat.setTyping(m.userId, m.username, m.on);
      break;
    case 'read':
      chat.setRead(m.userId, m.ts);
      break;
    case 'members':
      S.members = m.members;
      renderMembers();
      chat.updateSeen();
      break;
    case 'presence': {
      const mem = S.members.find((x) => x.id === m.userId);
      if (mem) mem.online = m.online;
      renderMembers();
      break;
    }
    case 'sync':
      S.state = m.state;
      player.applyState(m.state, serverNow());
      updateCountdown();
      updateSyncChip();
      break;
    case 'room':
      Object.assign(S.room, m.room);
      renderChrome();
      mountPlayer();
      break;
    case 'request':
      toast(`${m.request.username} wants to join`, 'ok');
      refreshRequests();
      break;
    case 'approved':
      toast('You are in', 'ok');
      location.reload();
      break;
    case 'rejected':
      S.closed = true;
      showGate(el('h2', { text: 'Request declined' }), el('a', { class: 'btn', href: '/rooms.html', text: 'Browse rooms' }));
      break;
    case 'kicked':
      S.closed = true;
      showGate(el('h2', { text: 'You were removed' }), el('p', { text: m.reason || 'The host removed you from this room.' }), el('a', { class: 'btn', href: '/rooms.html', text: 'Browse rooms' }));
      break;
    case 'ended':
      S.closed = true;
      showGate(el('h2', { text: 'Room ended' }), el('p', { text: m.reason || 'The host closed this room.' }), el('a', { class: 'btn primary', href: '/rooms.html', text: 'Find another room' }));
      break;
    case 'voiceUsers':
      voice.handleRoster(m.users);
      break;
    case 'voice':
      voice.handleVoice(m.userId, m.on, m.username);
      if (m.on) toast(`${m.username} joined voice`, '');
      break;
    case 'rtc':
      voice.handleSignal(m.from, m.data, m.fromName);
      break;
    case 'pong':
      onPong(m);
      break;
    case 'error':
      toast(m.message, 'error');
      break;
  }
}

// ---------------- ticking UI ----------------

function tick() {
  if (!S.room) return;
  const cur = player.currentTime || 0;
  const dur = player.duration || 0;
  document.getElementById('curTime').textContent = fmtDuration(cur);
  document.getElementById('durTime').textContent = fmtDuration(dur);
  const seek = document.getElementById('seek');
  if (document.activeElement !== seek) seek.value = dur ? String(Math.round((cur / dur) * 1000)) : '0';
  document.getElementById('playBtn').textContent = player.paused ? '▶' : '❚❚';
  updateSyncChip();
}

function updateSyncChip() {
  if (!S.state || S.room?.kind === 'external') {
    syncChip.textContent = S.room?.kind === 'external' ? 'manual sync' : 'connecting';
    syncChip.className = 'chip warn';
    return;
  }
  const elapsed = S.state.playing ? Math.max(0, (serverNow() - S.state.updatedAt) / 1000) : 0;
  const target = S.state.position + elapsed;
  const drift = Math.abs((player.currentTime || 0) - target);
  if (!player.ready) {
    syncChip.textContent = 'loading player';
    syncChip.className = 'chip';
  } else if (drift < 1.5) {
    syncChip.textContent = 'in sync';
    syncChip.className = 'chip ok';
  } else {
    syncChip.textContent = `drift ${drift.toFixed(1)}s`;
    syncChip.className = 'chip warn';
  }
}

function updateCountdown() {
  if (S.room?.kind !== 'external') return;
  const num = document.getElementById('countdownNum');
  if (!num) return;
  const start = S.state?.manualStartAt || 0;
  if (!start) {
    num.textContent = '—';
    return;
  }
  const left = Math.ceil((start - serverNow()) / 1000);
  num.textContent = left > 0 ? String(left) : 'PLAY';
}

// ---------------- controls ----------------

document.getElementById('playBtn').addEventListener('click', () => {
  if (!canControl()) return;
  const cur = player.currentTime;
  if (player.paused) send({ t: 'sync', action: 'play', position: cur });
  else send({ t: 'sync', action: 'pause', position: cur });
});

document.getElementById('seek').addEventListener('input', (e) => {
  if (!canControl()) return;
  const dur = player.duration || 0;
  if (!dur) return;
  const target = (Number(e.target.value) / 1000) * dur;
  document.getElementById('curTime').textContent = fmtDuration(target);
});

let lastSeek = 0;
document.getElementById('seek').addEventListener('change', (e) => {
  if (!canControl()) return;
  const dur = player.duration || 0;
  if (!dur) return;
  const now = Date.now();
  if (now - lastSeek < 250) return;
  lastSeek = now;
  send({ t: 'sync', action: 'seek', position: (Number(e.target.value) / 1000) * dur });
});

document.getElementById('countdownBtn').addEventListener('click', () => {
  send({ t: 'sync', action: 'countdown', delay: 10 });
});

document.getElementById('leaveBtn').addEventListener('click', async () => {
  S.closed = true;
  try {
    await api(`/api/rooms/${code}/leave`, { method: 'POST' });
  } catch {}
  location.href = '/rooms.html';
});

// ---------------- tabs ----------------

document.querySelectorAll('.tab').forEach((tab) => {
  tab.addEventListener('click', () => {
    document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t === tab));
    const which = tab.dataset.panel;
    for (const id of ['chatPanel', 'peoplePanel', 'invitePanel']) {
      document.getElementById(id).classList.toggle('hide', id !== `${which}Panel`);
    }
    document.getElementById('composer').classList.toggle('hide', which !== 'chat');
  });
});

// ---------------- people ----------------

function renderMembers() {
  const host = document.getElementById('membersList');
  const sorted = [...S.members].sort((a, b) => Number(b.online) - Number(a.online) || a.username.localeCompare(b.username));
  host.replaceChildren(
    ...sorted.map((m) =>
      el(
        'div',
        { class: 'member-row' },
        avatar(m, 'sm'),
        el('span', { class: m.online ? 'dot-online' : 'dot-offline' }),
        el('div', { class: 'grow' },
          el('div', { class: 'name truncate', text: m.username }),
          el('div', { class: 'role', text: `${m.role}${m.extension ? ' · extension' : ''}` }),
        ),
        S.role === 'host' && m.role !== 'host'
          ? el('button', {
              class: 'btn link',
              text: m.role === 'mod' ? 'Unmod' : 'Make mod',
              onclick: () => api(`/api/rooms/${code}/role`, { method: 'POST', body: { userId: m.id, role: m.role === 'mod' ? 'member' : 'mod' } }).catch(toastErr),
            })
          : null,
        canControl() && m.role !== 'host' && m.id !== S.me.id
          ? el('button', {
              class: 'btn link',
              text: 'Remove',
              onclick: () => api(`/api/rooms/${code}/kick`, { method: 'POST', body: { userId: m.id } }).catch(toastErr),
            })
          : null,
      ),
    ),
  );
  document.getElementById('peopleCount').textContent = `(${S.members.length})`;
}

async function refreshRequests() {
  if (!canControl()) return;
  try {
    const d = await api(`/api/rooms/${code}`);
    renderRequests(d.requests || []);
  } catch {}
}

function renderRequests(requests) {
  const host = document.getElementById('requestsBlock');
  if (!requests.length) {
    host.replaceChildren();
    return;
  }
  host.replaceChildren(
    el('h3', { style: { fontSize: '.85rem', textTransform: 'uppercase', letterSpacing: '.06em', color: 'var(--muted)' }, text: `Join requests (${requests.length})` }),
    ...requests.map((r) =>
      el(
        'div',
        { class: 'list-row' },
        avatar(r, 'sm'),
        el('div', { class: 'grow truncate', text: r.username }),
        el('button', { class: 'btn primary small', text: 'Approve', onclick: () => api(`/api/rooms/${code}/requests`, { method: 'POST', body: { userId: r.userId, action: 'accept' } }).then(refreshRequests).catch(toastErr) }),
        el('button', { class: 'btn ghost small', text: 'Reject', onclick: () => api(`/api/rooms/${code}/requests`, { method: 'POST', body: { userId: r.userId, action: 'reject' } }).then(refreshRequests).catch(toastErr) }),
      ),
    ),
  );
}

document.getElementById('lockBtn').addEventListener('click', async () => {
  try {
    const res = await api(`/api/rooms/${code}/lock`, { method: 'POST', body: { locked: !S.room.locked } });
    S.room.locked = res.locked;
    renderChrome();
    toast(res.locked ? 'Room locked — new people need your approval' : 'Room unlocked', 'ok');
  } catch (err) {
    toastErr(err);
  }
});

document.getElementById('endBtn').addEventListener('click', async () => {
  if (!confirm('End the room for everyone?')) return;
  try {
    await api(`/api/rooms/${code}/end`, { method: 'POST' });
    S.closed = true;
    location.href = '/rooms.html';
  } catch (err) {
    toastErr(err);
  }
});

// ---------------- invite ----------------

function copy(text, label) {
  navigator.clipboard?.writeText(text).then(
    () => toast(`${label} copied`, 'ok'),
    () => toast('Copy failed — select it manually', 'error'),
  );
}
document.getElementById('copyCode').addEventListener('click', () => copy(S.room.code, 'Code'));
document.getElementById('copyLink').addEventListener('click', () => copy(document.getElementById('inviteLink').value, 'Invite link'));

// ---------------- host: change source ----------------

document.getElementById('sourceForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const kind = document.getElementById('sourceKind').value;
  const value = document.getElementById('sourceValue').value.trim();
  if (!value) return;
  try {
    await api(`/api/rooms/${code}/source`, { method: 'POST', body: { kind, source: value } });
    toast('Room source updated', 'ok');
  } catch (err) {
    toastErr(err);
  }
});

// ---------------- voice controls ----------------

const voiceBtn = document.getElementById('voiceBtn');
const muteBtn = document.getElementById('muteBtn');
const camBtn = document.getElementById('camBtn');
const screenBtn = document.getElementById('screenBtn');

voiceBtn.addEventListener('click', async () => {
  if (voice.isActive) {
    voice.leave();
    voiceBtn.textContent = 'Join voice';
    muteBtn.disabled = true;
    camBtn.disabled = true;
    screenBtn.disabled = true;
    return;
  }
  try {
    await voice.join();
    voiceBtn.textContent = 'Leave voice';
    muteBtn.disabled = false;
    camBtn.disabled = false;
    screenBtn.disabled = false;
  } catch (err) {
    toastErr(err);
  }
});

muteBtn.addEventListener('click', async () => {
  const muted = await voice.toggleMute();
  muteBtn.textContent = muted ? 'Unmute' : 'Mute';
});

camBtn.addEventListener('click', async () => {
  try {
    const on = await voice.toggleCamera();
    camBtn.textContent = on ? 'Camera off' : 'Camera on';
  } catch (err) {
    toastErr(err);
  }
});

screenBtn.addEventListener('click', async () => {
  try {
    const on = await voice.shareScreen();
    screenBtn.textContent = on ? 'Stop sharing' : 'Share screen';
  } catch (err) {
    toastErr(err);
  }
});
