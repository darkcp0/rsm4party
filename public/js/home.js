import { api, el, loadMe, toast, state } from './api.js';
import { topbar, footer } from './shell.js';
import { initTilt } from './tilt.js';

topbar();
footer();
initTilt();

const me = await loadMe();
const params = new URLSearchParams(location.search);
const mode = params.get('mode');
const next = params.get('next') || '/rooms.html';

if (me) {
  const cta = document.getElementById('ctaMain');
  cta.textContent = 'Create a room';
  cta.href = '/rooms.html';
  document.getElementById('heroNote').textContent = `Signed in as ${me.user.username}. Your rooms and friends are one click away.`;
} else if (mode) {
  openAuth(mode === 'register' ? 'register' : 'login');
}

const section = document.getElementById('authSection');
const tabLogin = document.getElementById('tabLogin');
const tabRegister = document.getElementById('tabRegister');
const loginForm = document.getElementById('loginForm');
const registerForm = document.getElementById('registerForm');

tabLogin.addEventListener('click', () => openAuth('login'));
tabRegister.addEventListener('click', () => openAuth('register'));

function openAuth(which) {
  if (me) return;
  section.hidden = false;
  const login = which === 'login';
  tabLogin.classList.toggle('active', login);
  tabRegister.classList.toggle('active', !login);
  loginForm.hidden = !login;
  registerForm.hidden = login;
  section.scrollIntoView({ behavior: 'smooth', block: 'center' });
  (login ? document.getElementById('loginId') : document.getElementById('regUser')).focus({ preventScroll: true });
}

document.querySelectorAll('a[href="/rooms.html"]').forEach((a) => {
  if (me) return;
  a.addEventListener('click', (e) => {
    e.preventDefault();
    openAuth('login');
  });
});

loginForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const err = document.getElementById('loginError');
  const btn = document.getElementById('loginBtn');
  err.textContent = '';
  btn.disabled = true;
  btn.innerHTML = '<span class="spinner"></span>';
  try {
    const r = await api('/api/auth/login', {
      method: 'POST',
      body: {
        login: document.getElementById('loginId').value.trim(),
        password: document.getElementById('loginPw').value,
      },
    });
    state.me = r.user;
    state.csrf = r.csrf;
    location.href = next;
  } catch (ex) {
    err.textContent = ex.message;
    btn.disabled = false;
    btn.textContent = 'Sign in';
  }
});

registerForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const err = document.getElementById('registerError');
  const btn = document.getElementById('registerBtn');
  err.textContent = '';
  btn.disabled = true;
  btn.innerHTML = '<span class="spinner"></span>';
  try {
    const r = await api('/api/auth/register', {
      method: 'POST',
      body: {
        username: document.getElementById('regUser').value.trim(),
        email: document.getElementById('regEmail').value.trim(),
        password: document.getElementById('regPw').value,
      },
    });
    state.me = r.user;
    state.csrf = r.csrf;
    location.href = next;
  } catch (ex) {
    err.textContent = ex.message;
    btn.disabled = false;
    btn.textContent = 'Create account';
  }
});
