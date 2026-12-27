const $ = (id) => document.getElementById(id);
let lastConfig = { server: '', code: '', hasToken: false };

function paint(status) {
  const dot = $('dot');
  const state = status.state || 'idle';
  dot.className = 'dot' + (state === 'connected' ? ' on' : state === 'error' || state === 'closed' ? ' err' : state === 'connecting' || state === 'disconnected' ? ' warn' : '');
  $('state').textContent = state;
  const bits = [];
  if (status.role) bits.push(`role: ${status.role}`);
  if (status.room?.name) bits.push(`room: ${status.room.name}`);
  if (status.room?.code) bits.push(`code: ${status.room.code}`);
  if (status.site) bits.push(`page: ${status.site}`);
  if (status.error) bits.push(status.error);
  $('detail').textContent = bits.join(' · ');
  lastConfig = status.config || lastConfig;
  if (document.activeElement !== $('server')) $('server').value = lastConfig.server || '';
  if (document.activeElement !== $('code')) $('code').value = lastConfig.code || '';
  $('token').placeholder = lastConfig.hasToken ? 'saved — paste a new one to replace' : 'dt_… (from your profile page)';
}

function refresh() {
  chrome.runtime.sendMessage({ type: 'get-status' }, (s) => {
    if (s) paint(s);
  });
}

$('connect').addEventListener('click', () => {
  const server = $('server').value.trim() || 'http://localhost:8787';
  const code = $('code').value.trim().toUpperCase();
  const token = $('token').value.trim();
  if (!code) {
    $('detail').textContent = 'Enter the room code first.';
    return;
  }
  chrome.runtime.sendMessage({ type: 'connect', server, code, token }, () => {
    $('token').value = '';
    refresh();
  });
});

$('disconnect').addEventListener('click', () => {
  chrome.runtime.sendMessage({ type: 'disconnect' }, refresh);
});

$('openProfile').addEventListener('click', (e) => {
  e.preventDefault();
  const base = ($('server').value.trim() || 'http://localhost:8787').replace(/\/+$/, '');
  chrome.tabs.create({ url: base + '/profile.html' });
});

refresh();
setInterval(refresh, 1500);
