import { api, el, loadMe, avatar, toast, timeAgo } from './api.js';
import { topbar, footer } from './shell.js';

topbar('profile');
footer();

const me = await loadMe();
if (!me) {
  location.replace(`/?mode=login&next=${encodeURIComponent('/profile.html')}`);
  throw new Error('redirect');
}

const AVATARS = ['aurora', 'ember', 'violet', 'mint', 'gold', 'rose', 'ocean', 'slate'];
let chosenAvatar = me.user.avatar;

document.getElementById('username').textContent = me.user.username;
document.getElementById('email').textContent = me.user.email;
document.getElementById('bio').value = me.user.bio || '';
document.getElementById('bigAvatar').replaceChildren(avatar(me.user, 'lg'));

document.getElementById('avatarPicker').replaceChildren(
  ...AVATARS.map((key) =>
    el('button', {
      type: 'button',
      class: 'btn ghost small',
      style: { padding: '3px' },
      'aria-label': key,
      onclick: () => {
        chosenAvatar = key;
        document.getElementById('bigAvatar').replaceChildren(avatar({ username: me.user.username, avatar: key }, 'lg'));
        document.querySelectorAll('#avatarPicker .btn').forEach((b) => (b.style.outline = ''));
        document.querySelectorAll('#avatarPicker .btn').forEach((b) => {
          if (b.getAttribute('aria-label') === key) b.style.outline = '2px solid var(--red)';
        });
      },
    }, avatar({ username: me.user.username, avatar: key }, 'sm')),
  ),
);

document.getElementById('profileForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    const r = await api('/api/me', { method: 'PATCH', body: { bio: document.getElementById('bio').value, avatar: chosenAvatar } });
    me.user = r.user;
    document.getElementById('bigAvatar').replaceChildren(avatar(r.user, 'lg'));
    toast('Profile saved', 'ok');
  } catch (err) {
    toast(err.message, 'error');
  }
});

// ---------- favorites ----------

async function loadFavorites() {
  const d = await api('/api/favorites');
  document.getElementById('statFavs').textContent = d.favorites.length;
  const host = document.getElementById('favList');
  if (!d.favorites.length) {
    host.replaceChildren(el('div', { class: 'empty' }, el('strong', { text: 'No favorites yet' }), 'Add the films and series you keep coming back to.'));
    return;
  }
  host.replaceChildren(
    ...d.favorites.map((f) =>
      el('div', { class: 'list-row' },
        el('div', { class: 'grow' }, el('div', { text: f.title }), el('div', { class: 'muted', style: { fontSize: '.76rem' }, text: f.kind })),
        el('button', { class: 'btn link', text: 'Remove', onclick: async () => { await api(`/api/favorites/${encodeURIComponent(f.title)}`, { method: 'DELETE' }); loadFavorites(); } }),
      ),
    ),
  );
}

document.getElementById('favForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const title = document.getElementById('favTitle').value.trim();
  if (!title) return;
  await api('/api/favorites', { method: 'POST', body: { title, kind: document.getElementById('favKind').value } });
  document.getElementById('favTitle').value = '';
  loadFavorites();
});

// ---------- history ----------

async function loadHistory() {
  const d = await api('/api/history');
  document.getElementById('statRooms').textContent = d.history.length;
  const host = document.getElementById('historyList');
  if (!d.history.length) {
    host.replaceChildren(el('div', { class: 'empty' }, el('strong', { text: 'Nothing watched yet' }), 'Join a room and it shows up here.'));
    return;
  }
  host.replaceChildren(
    ...d.history.map((h) =>
      el('div', { class: 'list-row' },
        el('div', { class: 'grow truncate' }, el('div', { text: h.title || 'Untitled' }), el('div', { class: 'muted', style: { fontSize: '.76rem' }, text: `${h.kind} · ${timeAgo(h.joined_at)}` })),
        h.code ? el('a', { class: 'btn small ghost', href: `/room.html?code=${encodeURIComponent(h.code)}`, text: h.ended_at ? 'Ended' : 'Open' }) : null,
      ),
    ),
  );
}

// ---------- devices ----------

async function loadDevices() {
  const d = await api('/api/devices');
  const host = document.getElementById('deviceList');
  if (!d.devices.length) {
    host.replaceChildren(el('div', { class: 'empty' }, el('strong', { text: 'No devices yet' }), 'Create a token to connect the extension.'));
    return;
  }
  host.replaceChildren(
    ...d.devices.map((dev) =>
      el('div', { class: 'list-row' },
        el('div', { class: 'grow' }, el('div', { text: dev.label }), el('div', { class: 'muted', style: { fontSize: '.76rem' }, text: `created ${timeAgo(dev.created_at)}${dev.last_used ? ` · last used ${timeAgo(dev.last_used)}` : ' · never used'}` })),
        el('button', { class: 'btn link', text: 'Revoke', onclick: async () => { await api(`/api/devices/${dev.id}`, { method: 'DELETE' }); loadDevices(); } }),
      ),
    ),
  );
}

document.getElementById('deviceForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    const label = document.getElementById('deviceLabel').value.trim() || 'Browser extension';
    const d = await api('/api/devices', { method: 'POST', body: { label } });
    document.getElementById('tokenValue').value = d.token;
    document.getElementById('newToken').classList.remove('hide');
    document.getElementById('deviceLabel').value = '';
    toast('Token created — copy it now, it will not be shown again', 'ok');
    loadDevices();
  } catch (err) {
    toast(err.message, 'error');
  }
});

document.getElementById('copyToken').addEventListener('click', () => {
  navigator.clipboard?.writeText(document.getElementById('tokenValue').value).then(() => toast('Token copied', 'ok'));
});

// ---------- friends count ----------

async function loadFriends() {
  const d = await api('/api/friends');
  document.getElementById('statFriends').textContent = d.friends.length;
}

loadFavorites();
loadHistory();
loadDevices();
loadFriends();
