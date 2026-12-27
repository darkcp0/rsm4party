import { state, api, el, avatar, toast } from './api.js';

let currentActive = '';

export function topbar(active = '') {
  const host = document.getElementById('topbar');
  if (!host) return;
  currentActive = active || currentActive;
  host.replaceChildren();
  const links = [
    ['/rooms.html', 'Discover', 'rooms'],
    ['/platforms.html', 'Platforms', 'platforms'],
    ['/friends.html', 'Friends', 'friends'],
    ['/profile.html', 'Profile', 'profile'],
  ];
  const nav = el('nav', { class: 'nav' });
  for (const [href, label, key] of links) {
    nav.append(el('a', { href, class: key === active ? 'active' : '', text: label }));
  }

  const right = el('div', { class: 'row' });
  if (state.me) {
    right.append(
      el('a', { href: '/rooms.html', class: 'btn primary small', text: '+ New room' }),
      el(
        'a',
        { href: '/profile.html', class: 'row', style: { gap: '8px', marginLeft: '4px' } },
        avatar(state.me, 'sm'),
        el('span', { class: 'muted', style: { fontSize: '.86rem' }, text: state.me.username }),
      ),
      el('button', {
        class: 'btn ghost small',
        text: 'Sign out',
        onclick: async () => {
          await api('/api/auth/logout', { method: 'POST' }).catch(() => {});
          location.href = '/';
        },
      }),
    );
  } else {
    right.append(
      el('a', { href: '/?mode=login', class: 'btn ghost small', text: 'Sign in' }),
      el('a', { href: '/?mode=register', class: 'btn primary small', text: 'Create account' }),
    );
  }

  host.className = 'topbar';
  host.append(
    el(
      'div',
      { class: 'wrap topbar-inner' },
      el('a', { href: '/', class: 'brand' }, el('span', { class: 'brand-mark', text: '▶' }), el('span', {}, 'RSM4', el('em', {}, 'PARTY'))),
      nav,
      el('div', { class: 'spacer' }),
      right,
    ),
  );
}

window.addEventListener('r4p:me', () => topbar(currentActive));

export function footer() {
  const host = document.getElementById('footer');
  if (!host) return;
  host.className = 'section';
  host.append(
    el(
      'div',
      { class: 'wrap row between wrap', style: { borderTop: '1px solid var(--line)', paddingTop: '18px', color: 'var(--muted)', fontSize: '.82rem' } },
      el('div', {}, 'RSM4PARTY — watch together, in sync.'),
      el('div', { class: 'row', style: { gap: '14px' } },
        el('a', { href: '/platforms.html', text: 'Platform support' }),
        el('a', { href: '/rooms.html', text: 'Public rooms' }),
        el('a', { href: '/extension/README.html', text: 'Browser extension' }),
      ),
    ),
  );
}

export function guard(me) {
  if (!me) return false;
  return true;
}

export { toast };
