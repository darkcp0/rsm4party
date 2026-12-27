import { api, el, loadMe, toast } from './api.js';
import { topbar, footer } from './shell.js';

topbar('platforms');
footer();

const me = await loadMe();
if (!me) {
  location.replace(`/?mode=login&next=${encodeURIComponent('/platforms.html')}`);
  throw new Error('redirect');
}

const EXTENSION_SITES = new Set(['netflix', 'disney']);
const grid = document.getElementById('platformGrid');

function chipFor(p) {
  if (p.sync === 'in-page') return el('span', { class: 'chip ok', text: 'In-page sync' });
  if (EXTENSION_SITES.has(p.key)) return el('span', { class: 'chip violet', text: 'Extension + manual' });
  return el('span', { class: 'chip warn', text: 'Manual start only' });
}

function actionsFor(p) {
  const actions = el('div', { class: 'row wrap', style: { gap: '8px' } });
  if (p.sync === 'in-page') {
    actions.append(el('a', { class: 'btn primary small', href: '/rooms.html', text: 'Use in a room' }));
  } else {
    actions.append(el('a', { class: 'btn small', href: '/rooms.html', text: 'Start a countdown room' }));
    if (EXTENSION_SITES.has(p.key)) actions.append(el('a', { class: 'btn violet small', href: '/extension.html', text: 'Set up the extension' }));
  }
  return actions;
}

function card(p) {
  return el(
    'article',
    { class: 'platform-card' },
    el(
      'div',
      { class: 'platform-head' },
      el('div', { class: `picon ${p.key}`, text: p.name.slice(0, 2) }),
      el('div', { style: { minWidth: 0 } },
        el('div', { style: { fontWeight: 700 }, text: p.name }),
        el('div', { class: 'muted', style: { fontSize: '.8rem' }, text: p.blurb }),
      ),
    ),
    el('div', { class: 'row wrap', style: { gap: '6px' } },
      chipFor(p),
      p.connect === 'not-required' ? el('span', { class: 'chip', text: 'No account link needed' }) : el('span', { class: 'chip', text: 'No account link possible' }),
    ),
    el('p', { style: { fontSize: '.86rem', margin: 0 }, text: p.detail }),
    actionsFor(p),
  );
}

try {
  const data = await api('/api/platforms');
  grid.replaceChildren(...data.platforms.map(card));
} catch (err) {
  grid.replaceChildren(el('div', { class: 'empty' }, el('strong', { text: 'Could not load platforms' }), err.message));
}

// Honest "connect" behaviour: only offered where a connection would actually do something.
document.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-connect]');
  if (!btn) return;
  toast('This deployment has no OAuth application registered, so no account can be connected here.', 'error');
});
