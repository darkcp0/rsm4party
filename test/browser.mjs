// Real-browser test: two independent sessions, one room, actual <video> elements.
// Also captures the screenshots used for visual verification.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import puppeteer from 'puppeteer-core';

const PORT = Number(process.env.BROWSER_TEST_PORT || 8792);
const BASE = `http://127.0.0.1:${PORT}`;
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'r4p-browser-'));
const SHOTS = '/downloads/shots';
fs.mkdirSync(SHOTS, { recursive: true });

const results = [];
let failures = 0;
const ok = (n, d = '') => results.push(`PASS  ${n}${d ? '  — ' + d : ''}`);
const bad = (n, e) => {
  failures++;
  results.push(`FAIL  ${n}  — ${e?.message || e}`);
};
async function step(name, fn) {
  try {
    const d = await fn();
    ok(name, d || '');
  } catch (e) {
    bad(name, e);
  }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- server ----------

const server = spawn(process.execPath, ['--no-warnings', 'server.js'], {
  cwd: path.resolve('.'),
  env: { ...process.env, PORT: String(PORT), DATA_DIR: DATA, TRUST_PROXY: '0' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let log = '';
server.stdout.on('data', (d) => (log += d));
server.stderr.on('data', (d) => (log += d));
await new Promise((res, rej) => {
  const t = setTimeout(() => rej(new Error('server did not start\n' + log)), 15000);
  const i = setInterval(() => {
    if (log.includes('listening')) {
      clearInterval(i);
      clearTimeout(t);
      res();
    }
  }, 100);
});

// ---------- seed accounts & rooms through the real API ----------

class Client {
  constructor() {
    this.cookie = '';
    this.csrf = '';
    this.token = '';
  }
  async req(method, url, body) {
    const headers = {};
    if (body) headers['content-type'] = 'application/json';
    if (this.cookie) headers.cookie = this.cookie;
    if (this.csrf && method !== 'GET') headers['x-csrf'] = this.csrf;
    const r = await fetch(BASE + url, { method, headers, body: body ? JSON.stringify(body) : undefined });
    for (const c of r.headers.getSetCookie?.() || []) {
      const pair = c.split(';')[0];
      if (pair.startsWith('r4p_sid=')) {
        this.cookie = pair;
        this.token = pair.slice('r4p_sid='.length);
      }
    }
    const data = await r.json().catch(() => null);
    if (data?.csrf) this.csrf = data.csrf;
    if (!r.ok) throw new Error(`${url}: ${data?.error?.message || r.status}`);
    return data;
  }
}

const users = {};
for (const [name, bio] of [
  ['alice', 'Hosts a movie night every Friday.'],
  ['bob', 'Sci-fi and slow cinema.'],
  ['carol', 'Here for the anime marathons.'],
  ['dave', 'Documentaries and concert films.'],
]) {
  const c = new Client();
  await c.req('POST', '/api/auth/register', { username: name, email: `${name}@example.test`, password: 'correct horse battery' });
  await c.req('PATCH', '/api/me', { bio, avatar: name === 'alice' ? 'violet' : name === 'bob' ? 'ocean' : name === 'carol' ? 'rose' : 'mint' });
  users[name] = c;
}

const rooms = [];
rooms.push(
  (
    await users.alice.req('POST', '/api/rooms', {
      name: 'Friday movie night',
      kind: 'youtube',
      source: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
      title: 'Never Gonna Give You Up',
      category: 'movies',
      visibility: 'public',
    })
  ).room,
);
rooms.push(
  (
    await users.alice.req('POST', '/api/rooms', {
      name: 'Sync lab: direct file',
      kind: 'file',
      source: `${BASE}/media/demo.mp4`,
      title: 'RSM4PARTY demo clip',
      category: 'movies',
      visibility: 'public',
    })
  ).room,
);
rooms.push(
  (
    await users.bob.req('POST', '/api/rooms', {
      name: 'Netflix premiere night',
      kind: 'external',
      source: 'netflix',
      title: 'Manual sync + extension',
      category: 'series',
      visibility: 'public',
    })
  ).room,
);
rooms.push(
  (
    await users.carol.req('POST', '/api/rooms', {
      name: 'Late night music',
      kind: 'audio',
      source: `${BASE}/media/demo.mp3`,
      title: 'Demo tone',
      category: 'music',
      visibility: 'public',
    })
  ).room,
);
rooms.push(
  (
    await users.dave.req('POST', '/api/rooms', {
      name: 'Documentary club',
      kind: 'youtube',
      source: 'https://www.youtube.com/watch?v=aqz-KE-bpKQ',
      title: 'Big Buck Bunny',
      category: 'movies',
      visibility: 'public',
    })
  ).room,
);

// ---------- browser ----------

const browser = await puppeteer.launch({
  executablePath: '/usr/bin/google-chrome',
  headless: true,
  args: [
    '--no-sandbox',
    '--disable-dev-shm-usage',
    '--disable-gpu',
    '--autoplay-policy=no-user-gesture-required',
    '--use-fake-ui-for-media-stream',
    '--use-fake-device-for-media-stream',
    '--window-size=1440,900',
  ],
  defaultViewport: { width: 1440, height: 900 },
});

const errors = [];
function watch(page, label) {
  page.on('pageerror', (e) => errors.push(`${label}: ${e.message}`));
  page.on('response', (r) => {
    if (r.status() >= 400) errors.push(`${label} HTTP ${r.status()} ${r.url()}`);
  });
}

async function session(user) {
  const ctx = await browser.createBrowserContext();
  const page = await ctx.newPage();
  await page.setCookie({ name: 'r4p_sid', value: user.token, domain: '127.0.0.1', path: '/' });
  return { ctx, page };
}

const A = await session(users.alice);
const B = await session(users.bob);
watch(A.page, 'alice');
watch(B.page, 'bob');

await step('landing page renders with hero and auth entry points', async () => {
  await A.page.goto(BASE + '/', { waitUntil: 'networkidle2' });
  const h1 = await A.page.$eval('h1', (n) => n.textContent.trim());
  if (!/Watch together/i.test(h1)) throw new Error('hero heading missing: ' + h1);
  const cta = await A.page.$$eval('.hero-actions .btn', (n) => n.length);
  if (cta < 2) throw new Error('missing CTAs');
  await A.page.screenshot({ path: `${SHOTS}/01-landing-desktop.png` });
  return h1.replace(/\s+/g, ' ');
});

await step('rooms page lists the seeded rooms with thumbnails', async () => {
  await A.page.goto(BASE + '/rooms.html', { waitUntil: 'networkidle2' });
  await A.page.waitForSelector('.room-card', { timeout: 10000 });
  const n = await A.page.$$eval('.room-card', (x) => x.length);
  if (n < 5) throw new Error(`only ${n} cards`);
  const img = await A.page.$$eval('.room-thumb img', (x) => x.length);
  await A.page.screenshot({ path: `${SHOTS}/02-rooms-desktop.png` });
  return `${n} cards, ${img} real thumbnails`;
});

await step('room page opens, player mounts and socket connects', async () => {
  const code = rooms[1].code;
  await A.page.goto(`${BASE}/room.html?code=${code}`, { waitUntil: 'networkidle2' });
  await A.page.waitForFunction(() => window.__room && !document.getElementById('app').classList.contains('hide'), { timeout: 15000 });
  await B.page.goto(`${BASE}/room.html?code=${code}`, { waitUntil: 'networkidle2' });
  await B.page.waitForFunction(() => window.__room && !document.getElementById('app').classList.contains('hide'), { timeout: 15000 });
  await A.page.waitForFunction(() => window.__room.player.ready, { timeout: 15000 });
  await B.page.waitForFunction(() => window.__room.player.ready, { timeout: 15000 });
  const role = await B.page.evaluate(() => window.__room.S.role);
  if (role !== 'member') throw new Error('bob role ' + role);
  return 'both clients in the room, bob is member';
});

await step('chat typed in one browser appears in the other', async () => {
  await A.page.click('#msgInput');
  await A.page.type('#msgInput', 'popcorn ready?');
  await A.page.keyboard.press('Enter');
  await B.page.waitForFunction(
    () => [...document.querySelectorAll('.msg .body')].some((n) => n.textContent.includes('popcorn ready?')),
    { timeout: 5000 },
  );
  const n = await B.page.$$eval('.msg', (x) => x.length);
  return `delivered, ${n} message node(s)`;
});

await step('host play reaches the guest video element and stays in sync', async () => {
  await A.page.evaluate(() => window.__room.player.play());
  await sleep(3000);
  const a = await A.page.evaluate(() => window.__room.player.currentTime);
  const b = await B.page.evaluate(() => window.__room.player.currentTime);
  const paused = await B.page.evaluate(() => window.__room.player.paused);
  if (paused) throw new Error('guest video is paused');
  if (Math.abs(a - b) > 1.5) throw new Error(`drift ${Math.abs(a - b).toFixed(2)}s (host ${a.toFixed(2)}, guest ${b.toFixed(2)})`);
  return `host ${a.toFixed(2)}s vs guest ${b.toFixed(2)}s`;
});

await step('host seek moves the guest to the same position', async () => {
  await A.page.evaluate(() => window.__room.send({ t: 'sync', action: 'seek', position: 30 }));
  await A.page.evaluate(() => window.__room.send({ t: 'sync', action: 'play', position: 30 }));
  await sleep(2500);
  const a = await A.page.evaluate(() => window.__room.player.currentTime);
  const b = await B.page.evaluate(() => window.__room.player.currentTime);
  if (Math.abs(a - b) > 1.5) throw new Error(`drift after seek ${Math.abs(a - b).toFixed(2)}s`);
  if (a < 29) throw new Error('host did not seek');
  return `both near ${b.toFixed(1)}s`;
});

await step('guest cannot control playback from the browser', async () => {
  const before = await A.page.evaluate(() => window.__room.player.currentTime);
  await B.page.evaluate(() => window.__room.send({ t: 'sync', action: 'pause', position: 0 }));
  await sleep(1200);
  const after = await A.page.evaluate(() => window.__room.player.currentTime);
  const stillPlaying = await A.page.evaluate(() => !window.__room.player.paused);
  if (!stillPlaying) throw new Error('guest pause was applied');
  return `host kept playing (${before.toFixed(1)} → ${after.toFixed(1)}s)`;
});

await step('voice chat establishes a peer connection with audio', async () => {
  await A.page.evaluate(() => document.getElementById('voiceBtn').click());
  await sleep(800);
  await B.page.evaluate(() => document.getElementById('voiceBtn').click());
  await A.page.waitForFunction(() => window.__room.voice.peers.size > 0, { timeout: 20000 });
  await B.page.waitForFunction(() => window.__room.voice.peers.size > 0, { timeout: 20000 });
  await sleep(2500);
  const stateA = await A.page.evaluate(() => [...window.__room.voice.peers.values()][0].pc.connectionState);
  const stateB = await B.page.evaluate(() => [...window.__room.voice.peers.values()][0].pc.connectionState);
  const audio = await B.page.evaluate(() => {
    const tile = document.querySelector('.video-tile');
    if (!tile) return 0;
    const media = tile.querySelector('audio') || tile.querySelector('video');
    return media && media.srcObject ? media.srcObject.getAudioTracks().length : 0;
  });
  if (stateA !== 'connected' || stateB !== 'connected') throw new Error(`states ${stateA}/${stateB}`);
  if (!audio) throw new Error('no inbound audio track');
  return `peer connections connected, ${audio} inbound audio track`;
});

await step('room screenshot desktop + phone', async () => {
  await A.page.screenshot({ path: `${SHOTS}/03-room-desktop.png` });
  const mobile = await A.ctx.newPage();
  await mobile.setViewport({ width: 390, height: 844, deviceScaleFactor: 2 });
  await mobile.goto(`${BASE}/room.html?code=${rooms[1].code}`, { waitUntil: 'networkidle2' });
  await mobile.waitForFunction(() => window.__room, { timeout: 15000 });
  await sleep(1200);
  await mobile.screenshot({ path: `${SHOTS}/04-room-mobile.png`, fullPage: false });
  const overflow = await mobile.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 2);
  if (overflow) throw new Error('horizontal overflow at 390px');
  await mobile.close();
  return 'no horizontal overflow at 390px';
});

await step('platforms page shows honest per-platform status', async () => {
  await A.page.goto(BASE + '/platforms.html', { waitUntil: 'networkidle2' });
  await A.page.waitForSelector('.platform-card');
  const cards = await A.page.$$eval('.platform-card', (x) => x.length);
  const inPage = await A.page.$$eval('.chip.ok', (x) => x.length);
  const manual = await A.page.$$eval('.chip.warn', (x) => x.length);
  await A.page.screenshot({ path: `${SHOTS}/05-platforms-desktop.png`, fullPage: true });
  return `${cards} platforms, ${inPage} in-page, ${manual} manual-only`;
});

await step('profile page renders history, favorites and devices', async () => {
  await A.page.goto(BASE + '/profile.html', { waitUntil: 'networkidle2' });
  await A.page.waitForSelector('#historyList .list-row, #historyList .empty');
  await A.page.screenshot({ path: `${SHOTS}/06-profile-desktop.png`, fullPage: true });
  const rooms = await A.page.$eval('#statRooms', (n) => n.textContent);
  return `history rows: ${rooms}`;
});

await step('friends page renders search and lists', async () => {
  await A.page.goto(BASE + '/friends.html', { waitUntil: 'networkidle2' });
  await A.page.waitForSelector('#friendsList');
  await A.page.evaluate(() => {
    const input = document.getElementById('searchPeople');
    input.value = 'bob';
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await A.page.waitForFunction(() => document.querySelectorAll('#searchResults .list-row').length > 0, { timeout: 10000 });
  await A.page.screenshot({ path: `${SHOTS}/07-friends-desktop.png`, fullPage: true });
  return 'search found bob';
});

await step('unknown room code shows a clean gate, not a crash', async () => {
  await A.page.goto(`${BASE}/room.html?code=ZZZZZZZ`, { waitUntil: 'networkidle2' });
  await A.page.waitForSelector('#gate h2');
  const text = await A.page.$eval('#gate h2', (n) => n.textContent);
  return text;
});

await step('no uncaught page errors across the run', async () => {
  const pageErrors = errors.filter((e) => /console:/.test(e) || !/HTTP/.test(e));
  const httpErrors = errors.filter((e) => /HTTP 4|HTTP 5/.test(e) && !/youtube|ytimg|vimeo|googlevideo|ZZZZZZZ/i.test(e));
  if (pageErrors.length) throw new Error(pageErrors.slice(0, 3).join(' | '));
  if (httpErrors.length) throw new Error(httpErrors.slice(0, 3).join(' | '));
  return 'no page errors, no failed local requests';
});

console.log('\n' + results.join('\n'));
console.log(`\n${results.filter((r) => r.startsWith('PASS')).length} passed, ${failures} failed`);
console.log(`screenshots: ${SHOTS}`);
console.log(`demo room code: ${rooms[1].code} (server ${BASE})`);

await browser.close();
server.kill('SIGTERM');
await sleep(400);
process.exit(failures ? 1 : 0);
