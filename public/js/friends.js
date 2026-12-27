import { api, el, loadMe, avatar, toast, debounce } from './api.js';
import { topbar, footer } from './shell.js';

topbar('friends');
footer();

const me = await loadMe();
if (!me) {
  location.replace(`/?mode=login&next=${encodeURIComponent('/friends.html')}`);
  throw new Error('redirect');
}

const input = document.getElementById('searchPeople');
const results = document.getElementById('searchResults');

function personRow(p, actions) {
  return el(
    'div',
    { class: 'list-row' },
    avatar(p, 'sm'),
    el('span', { class: p.online ? 'dot-online' : 'dot-offline', title: p.online ? 'Online' : 'Offline' }),
    el('div', { class: 'grow truncate' },
      el('div', { style: { fontWeight: 600 }, text: p.username }),
      el('div', { class: 'muted', style: { fontSize: '.76rem' }, text: p.bio || (p.online ? 'online' : 'offline') }),
    ),
    ...actions,
  );
}

input.addEventListener(
  'input',
  debounce(async () => {
    const q = input.value.trim();
    if (q.length < 2) {
      results.replaceChildren();
      return;
    }
    try {
      const d = await api(`/api/users/search?q=${encodeURIComponent(q)}`);
      if (!d.users.length) {
        results.replaceChildren(el('div', { class: 'empty' }, el('strong', { text: 'Nobody found' }), 'Usernames are 3–20 characters.'));
        return;
      }
      results.replaceChildren(
        ...d.users.map((u) => {
          const actions = [];
          if (u.friend) actions.push(el('span', { class: 'chip ok', text: 'Friends' }));
          else if (u.requested) actions.push(el('span', { class: 'chip', text: 'Requested' }));
          else if (u.incoming) actions.push(el('span', { class: 'chip warn', text: 'Wants to add you' }));
          else
            actions.push(
              el('button', {
                class: 'btn primary small',
                text: 'Add friend',
                onclick: async (e) => {
                  e.currentTarget.disabled = true;
                  try {
                    const r = await api('/api/friends/request', { method: 'POST', body: { username: u.username } });
                    toast(r.status === 'accepted' ? `You and ${u.username} are friends` : 'Request sent', 'ok');
                    e.currentTarget.textContent = r.status === 'accepted' ? 'Friends' : 'Requested';
                    loadAll();
                  } catch (err) {
                    toast(err.message, 'error');
                    e.currentTarget.disabled = false;
                  }
                },
              }),
            );
          return personRow(u, actions);
        }),
      );
    } catch (err) {
      toast(err.message, 'error');
    }
  }, 280),
);

async function loadAll() {
  try {
    const d = await api('/api/friends');
    document.getElementById('friendCount').textContent = `(${d.friends.length})`;

    document.getElementById('incoming').replaceChildren(
      ...(d.incoming.length
        ? d.incoming.map((p) =>
            personRow(p, [
              el('button', { class: 'btn primary small', text: 'Accept', onclick: () => respond(p.requestId, 'accept') }),
              el('button', { class: 'btn ghost small', text: 'Decline', onclick: () => respond(p.requestId, 'reject') }),
            ]),
          )
        : [el('div', { class: 'empty' }, el('strong', { text: 'No pending requests' }), 'When someone adds you, it appears here.')]),
    );

    document.getElementById('outgoing').replaceChildren(
      ...(d.outgoing.length
        ? d.outgoing.map((p) => personRow(p, [el('span', { class: 'chip', text: 'Waiting' })]))
        : [el('div', { class: 'muted', style: { fontSize: '.84rem' }, text: 'Nothing sent.' })]),
    );

    document.getElementById('friendsList').replaceChildren(
      ...(d.friends.length
        ? d.friends.map((p) =>
            personRow(p, [
              el('button', {
                class: 'btn ghost small',
                text: 'Remove',
                onclick: async () => {
                  await api(`/api/friends/${p.id}`, { method: 'DELETE' });
                  toast('Friend removed', '');
                  loadAll();
                },
              }),
            ]),
          )
        : [el('div', { class: 'empty' }, el('strong', { text: 'No friends yet' }), 'Search for someone by username above.')]),
    );
  } catch (err) {
    toast(err.message, 'error');
  }
}

async function respond(id, action) {
  try {
    await api('/api/friends/respond', { method: 'POST', body: { id, action } });
    toast(action === 'accept' ? 'Friend added' : 'Request declined', 'ok');
    loadAll();
  } catch (err) {
    toast(err.message, 'error');
  }
}

loadAll();
