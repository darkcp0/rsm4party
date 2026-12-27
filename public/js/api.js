// Shared client helpers: API access, CSRF, DOM building, toasts.
export const state = { me: null, csrf: '' };

export async function api(path, { method = 'GET', body } = {}) {
  const headers = {};
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (state.csrf && method !== 'GET') headers['x-csrf'] = state.csrf;
  const res = await fetch(path, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    credentials: 'same-origin',
  });
  let data = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }
  if (!res.ok) {
    const err = new Error(data?.error?.message || `Request failed (${res.status})`);
    err.status = res.status;
    err.code = data?.error?.code;
    throw err;
  }
  return data;
}

export async function loadMe() {
  try {
    const d = await api('/api/me');
    state.me = d.user;
    state.csrf = d.csrf;
    window.dispatchEvent(new Event('r4p:me'));
    return d;
  } catch {
    state.me = null;
    state.csrf = '';
    window.dispatchEvent(new Event('r4p:me'));
    return null;
  }
}

export async function requireAuth() {
  const me = await loadMe();
  if (!me) {
    const next = encodeURIComponent(location.pathname + location.search);
    location.replace(`/?next=${next}`);
    return null;
  }
  return me;
}

export function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') node.className = v;
    else if (k === 'text') node.textContent = v;
    else if (k === 'dataset') Object.assign(node.dataset, v);
    else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2), v);
    else if (k === 'style' && typeof v === 'object') Object.assign(node.style, v);
    else if (k === 'value') node.value = v;
    else if (k === 'checked' || k === 'disabled' || k === 'selected' || k === 'hidden') node[k] = !!v;
    else node.setAttribute(k, v);
  }
  for (const child of children.flat()) {
    if (child === null || child === undefined || child === false) continue;
    node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return node;
}

export function avatar(user, size = '') {
  const cls = `avatar ${size} ${user?.avatar && /^[a-z]+$/.test(user.avatar) ? user.avatar : ''}`.trim();
  const node = el('div', { class: cls, title: user?.username || '' });
  if (user?.avatar && /^https:\/\//.test(user.avatar)) {
    node.append(el('img', { src: user.avatar, alt: '', loading: 'lazy' }));
  } else {
    node.textContent = (user?.username || '?').slice(0, 1);
  }
  return node;
}

let toastHost = null;
export function toast(message, kind = '') {
  if (!toastHost) {
    toastHost = el('div', { class: 'toasts' });
    document.body.append(toastHost);
  }
  const node = el('div', { class: `toast ${kind}`, text: message });
  toastHost.append(node);
  setTimeout(() => {
    node.style.opacity = '0';
    node.style.transform = 'translateY(6px)';
    node.style.transition = 'all .25s ease';
    setTimeout(() => node.remove(), 260);
  }, 4200);
}

export function timeAgo(ts) {
  const s = Math.max(1, Math.floor((Date.now() - ts) / 1000));
  if (s < 60) return `${s}s ago`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  const d = Math.floor(h / 24);
  if (d < 7) return `${d}d ago`;
  return new Date(ts).toLocaleDateString();
}

export function clock(ts) {
  return new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

export function fmtDuration(sec) {
  sec = Math.max(0, Math.floor(Number(sec) || 0));
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`;
}

export function platformLabel(kind) {
  return (
    {
      youtube: 'YouTube',
      vimeo: 'Vimeo',
      file: 'Video file',
      audio: 'Audio',
      external: 'Manual sync',
    }[kind] || kind
  );
}

export function safeImageUrl(url) {
  return typeof url === 'string' && /^https?:\/\//.test(url) ? url : '';
}

export function debounce(fn, ms) {
  let t;
  return (...args) => {
    clearTimeout(t);
    t = setTimeout(() => fn(...args), ms);
  };
}
