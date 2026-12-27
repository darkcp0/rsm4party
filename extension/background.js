// Holds the room socket so it survives page reloads, and relays between the room and the page.
const DEFAULTS = { server: 'http://localhost:8787', code: '', token: '' };
let cfg = { ...DEFAULTS };
let ws = null;
let retry = 0;
let retryTimer = null;
let status = { state: 'idle', role: null, room: null, error: '', site: '' };

function badge(text, color) {
  try {
    chrome.action.setBadgeText({ text });
    if (color) chrome.action.setBadgeBackgroundColor({ color });
  } catch {}
}

function setStatus(patch) {
  status = { ...status, ...patch };
  badge(status.state === 'connected' ? 'ON' : status.state === 'error' ? '!' : '', status.state === 'connected' ? '#1f9d55' : '#b91c1c');
}

async function loadConfig() {
  cfg = { ...DEFAULTS, ...(await chrome.storage.local.get(DEFAULTS)) };
}

function saveConfig(patch) {
  cfg = { ...cfg, ...patch };
  return chrome.storage.local.set(patch);
}

async function forward(msg) {
  const tabs = await chrome.tabs.query({});
  for (const t of tabs) {
    if (!t.id) continue;
    try {
      chrome.tabs.sendMessage(t.id, msg, () => void chrome.runtime.lastError);
    } catch {}
  }
}

function wsUrl() {
  const base = String(cfg.server || '').replace(/\/+$/, '');
  const proto = base.startsWith('https://') ? 'wss://' : 'ws://';
  return `${base.replace(/^https?:\/\//, proto)}/ws/room/${String(cfg.code).toUpperCase()}?dt=${encodeURIComponent(cfg.token)}`;
}

function disconnect() {
  if (retryTimer) clearTimeout(retryTimer);
  retryTimer = null;
  if (ws) {
    try {
      ws.onclose = null;
      ws.close();
    } catch {}
  }
  ws = null;
}

function scheduleReconnect() {
  if (retryTimer) return;
  const wait = Math.min(15000, 1000 * Math.pow(1.6, retry++));
  retryTimer = setTimeout(() => {
    retryTimer = null;
    connect();
  }, wait);
}

function connect() {
  disconnect();
  if (!cfg.code || !cfg.token || !cfg.server) {
    setStatus({ state: 'idle', error: '' });
    return;
  }
  setStatus({ state: 'connecting', error: '' });
  let socket;
  try {
    socket = new WebSocket(wsUrl());
  } catch (err) {
    setStatus({ state: 'error', error: String(err.message || err) });
    return;
  }
  ws = socket;
  socket.onopen = () => {
    retry = 0;
    setStatus({ state: 'connected', error: '' });
  };
  socket.onmessage = (ev) => {
    let m;
    try {
      m = JSON.parse(ev.data);
    } catch {
      return;
    }
    handle(m);
  };
  socket.onerror = () => setStatus({ state: 'error', error: 'Could not reach the room. Check the server URL, code and token.' });
  socket.onclose = (ev) => {
    if (ws !== socket) return;
    ws = null;
    if (ev.code === 4003 || ev.code === 4004) {
      setStatus({ state: 'closed', error: ev.code === 4003 ? 'You were removed from the room.' : 'The room has ended.' });
      return;
    }
    setStatus({ state: 'disconnected' });
    scheduleReconnect();
  };
}

function handle(m) {
  switch (m.t) {
    case 'ready':
      setStatus({ state: 'connected', role: m.me.role, room: m.room, error: '' });
      applyState(m.state, m.serverTime);
      break;
    case 'sync':
      applyState(m.state, m.serverTime);
      break;
    case 'room':
      setStatus({ room: { ...(status.room || {}), ...m.room } });
      break;
    case 'error':
      setStatus({ error: m.message });
      break;
    case 'kicked':
      setStatus({ state: 'closed', error: m.reason || 'Removed from the room.' });
      break;
    case 'ended':
      setStatus({ state: 'closed', error: m.reason || 'The room ended.' });
      break;
  }
}

function applyState(state, serverTime) {
  if (!state || state.kind === 'external') return;
  const elapsed = state.playing ? Math.max(0, (serverTime - state.updatedAt) / 1000) * (state.rate || 1) : 0;
  const time = Math.max(0, (state.position || 0) + elapsed);
  forward({ type: 'command', action: state.playing ? 'play' : 'pause', time });
}

chrome.runtime.onMessage.addListener((msg, _sender, respond) => {
  if (!msg) return;
  if (msg.type === 'state') {
    if (ws && ws.readyState === 1) {
      ws.send(JSON.stringify({ t: 'sync', action: 'report', position: msg.time, playing: msg.playing }));
    }
    setStatus({ site: msg.site || status.site });
    respond?.({ ok: true });
  } else if (msg.type === 'status') {
    setStatus({ site: msg.site || status.site });
    if (msg.status === 'blocked') setStatus({ error: 'The page blocked autoplay. Click play once in the tab.' });
    respond?.({ ok: true });
  } else if (msg.type === 'get-status') {
    respond?.({ ...status, config: { server: cfg.server, code: cfg.code, hasToken: !!cfg.token } });
  } else if (msg.type === 'connect') {
    saveConfig({ server: msg.server, code: msg.code, token: msg.token }).then(() => {
      retry = 0;
      connect();
      respond?.({ ok: true });
    });
    return true;
  } else if (msg.type === 'disconnect') {
    disconnect();
    setStatus({ state: 'idle', role: null, room: null });
    respond?.({ ok: true });
  }
});

chrome.runtime.onInstalled.addListener(async () => {
  await loadConfig();
  connect();
});

chrome.runtime.onStartup.addListener(async () => {
  await loadConfig();
  connect();
});

loadConfig().then(connect);
