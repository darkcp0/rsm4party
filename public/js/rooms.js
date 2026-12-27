import { api, el, loadMe, avatar, toast, debounce, timeAgo, safeImageUrl, platformLabel } from './api.js';
import { topbar, footer } from './shell.js';

topbar('rooms');
footer();

let me = await loadMe();
const list = document.getElementById('roomList');
const emptyState = document.getElementById('emptyState');
const search = document.getElementById('search');
const category = document.getElementById('category');
const sort = document.getElementById('sort');

function skeletons(n = 6) {
  list.replaceChildren(...Array.from({ length: n }, () => el('div', { class: 'skeleton', style: { minHeight: '230px' } })));
}

function gradientFor(seed) {
  const palettes = [
    ['#2b0b5a', '#7b3fe4'],
    ['#2a0508', '#b3070f'],
    ['#061a2b', '#0b6f8a'],
    ['#1a0a2b', '#ff4d9d'],
    ['#04160f', '#0f7a4f'],
    ['#0a0a14', '#3a3f5c'],
  ];
  let h = 0;
  for (const ch of String(seed)) h = (h * 31 + ch.charCodeAt(0)) % 997;
  const [a, b] = palettes[h % palettes.length];
  return `linear-gradient(150deg, ${a}, ${b})`;
}

async function load() {
  skeletons();
  const qs = new URLSearchParams({ q: search.value.trim(), category: category.value, sort: sort.value });
  try {
    const data = await api(`/api/rooms?${qs}`);
    render(data.rooms);
  } catch (err) {
    list.replaceChildren();
    emptyState.classList.remove('hide');
    emptyState.textContent = err.message;
  }
}

function render(rooms) {
  if (!rooms.length) {
    list.replaceChildren();
    emptyState.classList.remove('hide');
    emptyState.replaceChildren(
      el('strong', { text: 'No rooms match that yet' }),
      el('div', { text: 'Create one and it appears here immediately, with a code you can share.' }),
    );
    return;
  }
  emptyState.classList.add('hide');
  list.replaceChildren(...rooms.map(card));
}

function card(r) {
  const thumb = el('div', { class: 'room-thumb', style: { background: gradientFor(r.name + r.code) } });
  const img = safeImageUrl(r.thumb);
  if (img) thumb.append(el('img', { src: img, alt: '', loading: 'lazy' }));
  thumb.append(
    el('span', { class: `badge chip ${r.locked ? 'violet' : 'ok'}`, text: r.locked ? 'Approval' : 'Public' }),
    el('span', { class: 'seats', text: `${r.participants}/${r.maxParticipants} in room` }),
  );

  const joinBtn = el('button', {
    class: r.joined ? 'btn' : 'btn primary small',
    text: r.joined ? 'Open room' : 'Join room',
    onclick: async (e) => {
      e.stopPropagation();
      if (!me) return goAuth();
      joinBtn.disabled = true;
      joinBtn.innerHTML = '<span class="spinner"></span>';
      try {
        const res = await api(`/api/rooms/${r.code}/join`, { method: 'POST' });
        if (res.status === 'pending') {
          toast('Request sent. The host has to approve you.', 'ok');
          joinBtn.disabled = false;
          joinBtn.textContent = 'Request sent';
          return;
        }
        location.href = `/room.html?code=${r.code}`;
      } catch (err) {
        toast(err.message, 'error');
        joinBtn.disabled = false;
        joinBtn.textContent = r.joined ? 'Open room' : 'Join room';
      }
    },
  });

  return el(
    'article',
    { class: 'room-card' },
    thumb,
    el(
      'div',
      { class: 'room-body' },
      el('div', { class: 'room-title truncate', text: r.name }),
      el('div', { class: 'room-meta' },
        el('span', { class: 'chip', text: platformLabel(r.kind) }),
        el('span', { text: `${r.participants} watching` }),
        el('span', { text: '·' }),
        el('span', { text: timeAgo(r.createdAt) }),
      ),
      el('div', { class: 'row', style: { gap: '7px', marginTop: '2px' } },
        avatar({ username: r.host }, 'sm'),
        el('span', { class: 'muted truncate', style: { fontSize: '.82rem' }, text: `Hosted by ${r.host}` }),
      ),
      joinBtn,
    ),
  );
}

function goAuth() {
  location.href = `/?mode=login&next=${encodeURIComponent('/rooms.html')}`;
}

search.addEventListener('input', debounce(load, 250));
category.addEventListener('change', load);
sort.addEventListener('change', load);

// ---------- create room ----------

const createModal = document.getElementById('createModal');
const codeModal = document.getElementById('codeModal');
const kind = document.getElementById('kind');
const source = document.getElementById('source');
const sourceLabel = document.getElementById('sourceLabel');
const sourceHelp = document.getElementById('sourceHelp');
const externalField = document.getElementById('externalField');
const externalPlatform = document.getElementById('externalPlatform');

const PLACEHOLDERS = {
  youtube: ['https://www.youtube.com/watch?v=dQw4w9WgXcQ', 'Video link or ID', 'Paste a public YouTube link. Playback is synchronized for everyone in the room.'],
  vimeo: ['https://vimeo.com/76979871', 'Vimeo link or ID', 'Paste a public Vimeo link. Playback is synchronized.'],
  file: ['https://example.com/movie.mp4', 'Direct video file link', 'A direct link to an MP4, WebM or OGG file. Seeking works, so sync is exact.'],
  audio: ['https://example.com/track.mp3', 'Direct audio file link', 'A direct link to an MP3, M4A, OGG or WAV file.'],
};

async function fillExternalPlatforms() {
  let options = [
    ['netflix', 'Netflix'],
    ['disney', 'Disney+'],
    ['prime', 'Amazon Prime Video'],
    ['max', 'HBO Max / Max'],
    ['hulu', 'Hulu'],
    ['appletv', 'Apple TV+'],
    ['twitch', 'Twitch'],
    ['spotify', 'Spotify'],
    ['gdrive', 'Google Drive'],
  ];
  if (me) {
    try {
      const d = await api('/api/platforms');
      options = d.platforms.filter((p) => p.sync === 'manual').map((p) => [p.key, p.name]);
    } catch {}
  }
  externalPlatform.replaceChildren(...options.map(([v, l]) => el('option', { value: v, text: l })));
}

kind.addEventListener('change', () => {
  const k = kind.value;
  const isExternal = k === 'external';
  document.getElementById('sourceField').classList.toggle('hide', isExternal);
  externalField.classList.toggle('hide', !isExternal);
  if (!isExternal) {
    const [ph, label, help] = PLACEHOLDERS[k];
    source.placeholder = ph;
    sourceLabel.textContent = label;
    sourceHelp.textContent = help;
  }
});

document.getElementById('newRoomBtn').addEventListener('click', () => {
  if (!me) return goAuth();
  fillExternalPlatforms();
  createModal.classList.remove('hide');
  document.getElementById('roomName').focus();
});
document.getElementById('closeCreate').addEventListener('click', () => createModal.classList.add('hide'));
createModal.addEventListener('click', (e) => {
  if (e.target === createModal) createModal.classList.add('hide');
});

document.getElementById('demoBtn').addEventListener('click', () => {
  kind.value = 'file';
  kind.dispatchEvent(new Event('change'));
  source.value = location.origin + '/media/demo.mp4';
  document.getElementById('title').value = document.getElementById('title').value || 'RSM4PARTY demo clip';
  document.getElementById('roomName').value = document.getElementById('roomName').value || 'Demo room';
});

document.getElementById('createForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const err = document.getElementById('createError');
  const btn = document.getElementById('createBtn');
  err.textContent = '';
  const k = kind.value;
  const payload = {
    name: document.getElementById('roomName').value.trim(),
    kind: k,
    source: k === 'external' ? externalPlatform.value : source.value.trim(),
    title: document.getElementById('title').value.trim(),
    visibility: document.getElementById('visibility').value,
    category: document.getElementById('categoryInput').value,
  };
  if (k !== 'external' && !payload.source) {
    err.textContent = 'Add the link you want to watch.';
    return;
  }
  btn.disabled = true;
  btn.innerHTML = '<span class="spinner"></span>';
  try {
    const res = await api('/api/rooms', { method: 'POST', body: payload });
    location.href = `/room.html?code=${res.room.code}`;
  } catch (ex) {
    err.textContent = ex.message;
    btn.disabled = false;
    btn.textContent = 'Create room';
  }
});

// ---------- join by code ----------

document.getElementById('joinByCodeBtn').addEventListener('click', () => {
  if (!me) return goAuth();
  codeModal.classList.remove('hide');
  document.getElementById('codeInput').focus();
});
document.getElementById('closeCode').addEventListener('click', () => codeModal.classList.add('hide'));
codeModal.addEventListener('click', (e) => {
  if (e.target === codeModal) codeModal.classList.add('hide');
});
document.getElementById('codeForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const err = document.getElementById('codeError');
  const code = document.getElementById('codeInput').value.trim().toUpperCase();
  err.textContent = '';
  if (!code) return;
  try {
    const res = await api(`/api/rooms/${code}/join`, { method: 'POST' });
    if (res.status === 'pending') {
      err.style.color = 'var(--muted)';
      err.textContent = 'Request sent. The host has to approve you.';
      return;
    }
    location.href = `/room.html?code=${code}`;
  } catch (ex) {
    err.style.color = '';
    err.textContent = ex.message;
  }
});

load();
setInterval(() => {
  if (!document.hidden) load();
}, 20000);
