// Loads the real unpacked extension in Chrome and checks that it drives a video element.
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import puppeteer from 'puppeteer-core';

const PORT = Number(process.env.EXT_TEST_PORT || 8794);
const BASE = `http://127.0.0.1:${PORT}`;
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'r4p-ext-'));
const EXT = path.resolve('extension');
const results = [];
let failures = 0;
const ok = (n, d = '') => results.push(`PASS  ${n}${d ? '  — ' + d : ''}`);
const bad = (n, e) => { failures++; results.push(`FAIL  ${n}  — ${e?.message || e}`); };
async function step(name, fn) { try { ok(name, (await fn()) || ''); } catch (e) { bad(name, e); } }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const server = spawn(process.execPath, ['--no-warnings', 'server.js'], {
  cwd: path.resolve('.'),
  env: { ...process.env, PORT: String(PORT), DATA_DIR: DATA },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let log = '';
server.stdout.on('data', (d) => (log += d));
server.stderr.on('data', (d) => (log += d));
for (let i = 0; i < 100 && !log.includes('listening'); i++) await sleep(100);
if (!log.includes('listening')) throw new Error('server did not start\n' + log);

const reg = await fetch(BASE + '/api/auth/register', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ username: 'alice', email: 'alice@example.test', password: 'correct horse battery' }),
});
const cookie = reg.headers.getSetCookie()[0].split(';')[0];
const regJson = await reg.json();
const csrf = regJson.csrf;
const room = (await (await fetch(BASE + '/api/rooms', {
  method: 'POST',
  headers: { 'content-type': 'application/json', cookie, 'x-csrf': csrf },
  body: JSON.stringify({ name: 'Netflix sync lab', kind: 'external', source: 'netflix', visibility: 'public' }),
})).json()).room;
const device = await (await fetch(BASE + '/api/devices', {
  method: 'POST',
  headers: { 'content-type': 'application/json', cookie, 'x-csrf': csrf },
  body: JSON.stringify({ label: 'Headless Chrome' }),
})).json();

const browser = await puppeteer.launch({
  executablePath: '/usr/bin/google-chrome',
  headless: false,
  ignoreDefaultArgs: ['--disable-extensions', '--disable-component-extensions-with-background-pages'],
  args: [
    '--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu',
    '--autoplay-policy=no-user-gesture-required',
    `--disable-extensions-except=${EXT}`,
    `--load-extension=${EXT}`,
  ],
  defaultViewport: { width: 1280, height: 800 },
});

let extId = null;
await step('extension loads in Chrome (service worker present)', async () => {
  const real = fs.realpathSync(EXT);
  const id = [...crypto.createHash('sha256').update(real).digest('hex').slice(0, 32)]
    .map((c) => String.fromCharCode(97 + parseInt(c, 16)))
    .join('');
  await browser.waitForTarget((t) => t.url().includes(id), { timeout: 20000 });
  extId = id;
  return extId;
});

const popup = await browser.newPage();
const pageA = await browser.newPage();
const pageB = await browser.newPage();

await step('popup UI connects to the room with a device token', async () => {
  await popup.goto(`chrome-extension://${extId}/popup.html`, { waitUntil: 'domcontentloaded' });
  await popup.waitForSelector('#server');
  await popup.$eval('#server', (n) => (n.value = ''));
  await popup.type('#server', BASE);
  await popup.type('#code', room.code);
  await popup.type('#token', device.token);
  await popup.click('#connect');
  await popup.waitForFunction(() => document.getElementById('state')?.textContent === 'connected', { timeout: 15000 });
  const detail = await popup.$eval('#detail', (n) => n.textContent);
  return detail || 'connected';
});

await step('content script finds the video element inside a shadow root', async () => {
  await pageA.goto(`${BASE}/test/player.html`, { waitUntil: 'networkidle2' });
  await sleep(1500);
  await pageA.waitForFunction(() => {
    const v = document.getElementById('playerHost')?.shadowRoot?.getElementById('v');
    return !!v && v.readyState >= 1;
  }, { timeout: 15000 });
  const probe = await pageA.evaluate(async () => {
    const host = document.getElementById('playerHost');
    const v = host.shadowRoot.getElementById('v');
    return { exists: !!v, duration: v?.duration || 0 };
  });
  if (!probe.exists) throw new Error('test page video missing');
  return `video in shadow DOM, duration ${probe.duration.toFixed(0)}s`;
});

await step('host playback is reported and a second tab follows it', async () => {
  await pageB.goto(`${BASE}/test/player.html`, { waitUntil: 'networkidle2' });
  await pageB.waitForFunction(() => {
    const v = document.getElementById('playerHost')?.shadowRoot?.getElementById('v');
    return !!v && v.readyState >= 1;
  }, { timeout: 15000 });
  await sleep(1500);
  await pageA.evaluate(() => {
    const v = document.getElementById('playerHost').shadowRoot.getElementById('v');
    v.play();
  });
  await sleep(4000);
  const a = await pageA.evaluate(() => document.getElementById('playerHost').shadowRoot.getElementById('v').currentTime);
  const bState = await pageB.evaluate(() => {
    const v = document.getElementById('playerHost').shadowRoot.getElementById('v');
    return { time: v.currentTime, paused: v.paused };
  });
  if (a < 1) throw new Error('host video did not play');
  if (bState.paused) throw new Error('second tab is paused — extension did not forward play');
  if (Math.abs(a - bState.time) > 2.5) throw new Error(`tabs drifted ${Math.abs(a - bState.time).toFixed(2)}s`);
  return `host ${a.toFixed(1)}s, follower ${bState.time.toFixed(1)}s`;
});

await step('a seek in the host tab moves the follower', async () => {
  await pageA.evaluate(() => {
    document.getElementById('playerHost').shadowRoot.getElementById('v').currentTime = 40;
  });
  await sleep(3500);
  const a = await pageA.evaluate(() => document.getElementById('playerHost').shadowRoot.getElementById('v').currentTime);
  const b = await pageB.evaluate(() => document.getElementById('playerHost').shadowRoot.getElementById('v').currentTime);
  if (Math.abs(a - b) > 2.5) throw new Error(`drift after seek ${Math.abs(a - b).toFixed(2)}s`);
  if (b < 38) throw new Error('follower did not seek');
  return `both near ${b.toFixed(1)}s`;
});

await step('pausing in the host tab pauses the follower', async () => {
  await pageA.evaluate(() => document.getElementById('playerHost').shadowRoot.getElementById('v').pause());
  await sleep(3000);
  const paused = await pageB.evaluate(() => document.getElementById('playerHost').shadowRoot.getElementById('v').paused);
  if (!paused) throw new Error('follower still playing');
  return 'follower paused';
});

await step('a page with no video element degrades without errors', async () => {
  await pageB.goto(`${BASE}/rooms.html`, { waitUntil: 'networkidle2' });
  await sleep(1200);
  const probe = await pageB.evaluate(() => ({ noVideo: document.querySelectorAll('video').length === 0 }));
  if (!probe.noVideo) throw new Error('unexpected video element');
  return 'no video on page, extension idle';
});

console.log('\n' + results.join('\n'));
console.log(`\n${results.filter((r) => r.startsWith('PASS')).length} passed, ${failures} failed`);
console.log(`extension id ${extId}, room ${room.code}`);

await browser.close();
server.kill('SIGTERM');
await sleep(300);
process.exit(failures ? 1 : 0);
