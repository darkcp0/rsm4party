// Exercises extension/content.js byte-for-byte against a real <video> in a shadow root,
// with a mocked chrome.runtime bridge. Chrome here will not load unpacked extensions,
// so this is the closest honest check of the content script outside a real browser profile.
import { spawn } from 'node:child_process';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import puppeteer from 'puppeteer-core';

const PORT = 8795, BASE = `http://127.0.0.1:${PORT}`;
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'r4p-cs-'));
const results = []; let failures = 0;
const ok = (n, d = '') => results.push(`PASS  ${n}${d ? '  — ' + d : ''}`);
const bad = (n, e) => { failures++; results.push(`FAIL  ${n}  — ${e?.message || e}`); };
const step = async (n, fn) => { try { ok(n, (await fn()) || ''); } catch (e) { bad(n, e); } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const server = spawn(process.execPath, ['--no-warnings', 'server.js'], { env: { ...process.env, PORT: String(PORT), DATA_DIR: DATA }, stdio: ['ignore', 'pipe', 'pipe'] });
let log = ''; server.stdout.on('data', (d) => (log += d)); server.stderr.on('data', (d) => (log += d));
for (let i = 0; i < 100 && !log.includes('listening'); i++) await sleep(100);

const browser = await puppeteer.launch({
  executablePath: '/usr/bin/google-chrome', headless: true,
  args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu', '--autoplay-policy=no-user-gesture-required'],
  defaultViewport: { width: 1280, height: 800 },
});
const page = await browser.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
await page.evaluateOnNewDocument(() => {
  window.__r4p = { sent: [], listeners: [] };
  window.chrome = {
    runtime: {
      sendMessage: (m, cb) => { window.__r4p.sent.push(m); if (cb) cb({ ok: true }); },
      onMessage: { addListener: (fn) => window.__r4p.listeners.push(fn) },
    },
  };
});
await page.goto(`${BASE}/test/player.html`, { waitUntil: 'networkidle2' });
await page.waitForFunction(() => {
  const v = document.getElementById('playerHost')?.shadowRoot?.getElementById('v');
  return v && v.readyState >= 1;
}, { timeout: 15000 });
const src = fs.readFileSync('extension/content.js', 'utf8');
await page.addScriptTag({ content: src });

await step('content script attaches to the video inside the shadow root', async () => {
  await page.waitForFunction(() => window.__r4p.sent.some((m) => m.type === 'status' && m.status === 'attached'), { timeout: 10000 });
  const m = await page.evaluate(() => window.__r4p.sent.find((x) => x.type === 'status'));
  return `status=${m.status} site=${m.site}`;
});

await step('it reports real playback state to the room bridge', async () => {
  await page.evaluate(() => document.getElementById('playerHost').shadowRoot.getElementById('v').play());
  await page.waitForFunction(() => window.__r4p.sent.some((m) => m.type === 'state' && m.playing && m.time > 0.3), { timeout: 10000 });
  const m = await page.evaluate(() => [...window.__r4p.sent].reverse().find((x) => x.type === 'state'));
  return `playing=${m.playing} time=${m.time.toFixed(2)}s`;
});

await step('a room "play at 25s" command moves the video and keeps it playing', async () => {
  await page.evaluate(() => window.__r4p.listeners[0]({ type: 'command', action: 'play', time: 25 }, null, () => {}));
  await sleep(2200);
  const s = await page.evaluate(() => {
    const v = document.getElementById('playerHost').shadowRoot.getElementById('v');
    return { t: v.currentTime, paused: v.paused };
  });
  if (s.paused) throw new Error('video paused after play command');
  if (s.t < 24 || s.t > 29) throw new Error(`position ${s.t.toFixed(2)} not near 25-27`);
  return `position ${s.t.toFixed(2)}s, playing`;
});

await step('a "pause" command pauses the video', async () => {
  await page.evaluate(() => window.__r4p.listeners[0]({ type: 'command', action: 'pause', time: 27 }, null, () => {}));
  await sleep(800);
  const paused = await page.evaluate(() => document.getElementById('playerHost').shadowRoot.getElementById('v').paused);
  if (!paused) throw new Error('still playing');
  return 'paused';
});

await step('drift is corrected toward the room clock', async () => {
  await page.evaluate(() => {
    const v = document.getElementById('playerHost').shadowRoot.getElementById('v');
    v.currentTime = 5;
    window.__r4p.listeners[0]({ type: 'command', action: 'play', time: 30 }, null, () => {});
  });
  await sleep(2600);
  const t = await page.evaluate(() => document.getElementById('playerHost').shadowRoot.getElementById('v').currentTime);
  if (Math.abs(t - 32.6) > 3) throw new Error(`position ${t.toFixed(2)}, expected ~32`);
  return `corrected to ${t.toFixed(2)}s`;
});

await step('no page errors from the content script', async () => {
  if (errors.length) throw new Error(errors[0]);
  return 'clean';
});

console.log('\n' + results.join('\n'));
console.log(`\n${results.filter((r) => r.startsWith('PASS')).length} passed, ${failures} failed`);
await browser.close();
server.kill('SIGTERM');
process.exit(failures ? 1 : 0);
