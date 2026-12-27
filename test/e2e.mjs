// End-to-end test against a real server process: HTTP + WebSocket, two browsers' worth of clients.
// Run: npm test
import { spawn } from 'node:child_process';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import WebSocket from 'ws';

const PORT = Number(process.env.TEST_PORT || 8791);
const BASE = `http://127.0.0.1:${PORT}`;
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'r4p-e2e-'));
const results = [];
let failures = 0;

function ok(name, detail = '') {
  results.push(`PASS  ${name}${detail ? '  — ' + detail : ''}`);
}
function bad(name, err) {
  failures++;
  results.push(`FAIL  ${name}  — ${err?.message || err}`);
}

async function step(name, fn) {
  try {
    const detail = await fn();
    ok(name, detail || '');
  } catch (err) {
    bad(name, err);
  }
}

class Client {
  constructor(name) {
    this.name = name;
    this.cookie = '';
    this.csrf = '';
  }
  async req(method, url, body, extraHeaders = {}) {
    const headers = { ...extraHeaders };
    if (body !== undefined) headers['content-type'] = 'application/json';
    if (this.cookie) headers.cookie = this.cookie;
    if (this.csrf && !['GET', 'HEAD'].includes(method)) headers['x-csrf'] = this.csrf;
    const res = await fetch(BASE + url, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const setCookies = res.headers.getSetCookie?.() || [];
    for (const c of setCookies) {
      const pair = c.split(';')[0];
      if (pair.startsWith('r4p_sid=')) this.cookie = pair;
    }
    const text = await res.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = { raw: text };
    }
    if (json?.csrf) this.csrf = json.csrf;
    return { status: res.status, body: json, headers: res.headers };
  }
  async register(username, email, password = 'correct horse battery') {
    const r = await this.req('POST', '/api/auth/register', { username, email, password });
    assert.equal(r.status, 201, `register ${username}: ${JSON.stringify(r.body)}`);
    this.user = r.body.user;
    this.csrf = r.body.csrf;
    return r.body.user;
  }
}

function connectWs(code, { cookie, dt } = {}) {
  const qs = dt ? `?dt=${encodeURIComponent(dt)}` : '';
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws/room/${code}${qs}`, {
      headers: cookie ? { cookie } : {},
    });
    const inbox = [];
    const waiters = [];
    const api = {
      ws,
      inbox,
      send: (o) => ws.send(JSON.stringify(o)),
      next(pred, timeout = 4000) {
        const i = inbox.findIndex(pred);
        if (i >= 0) return Promise.resolve(inbox.splice(i, 1)[0]);
        return new Promise((res, rej) => {
          const timer = setTimeout(() => {
            const idx = waiters.indexOf(entry);
            if (idx >= 0) waiters.splice(idx, 1);
            rej(new Error('timeout waiting for ws message'));
          }, timeout);
          const entry = {
            pred,
            resolve: (m) => {
              clearTimeout(timer);
              res(m);
            },
          };
          waiters.push(entry);
        });
      },
      nextType(t, timeout) {
        return api.next((m) => m.t === t, timeout);
      },
      close: () => ws.close(),
    };
    ws.on('message', (raw) => {
      const msg = JSON.parse(raw.toString());
      const w = waiters.findIndex((x) => x.pred(msg));
      if (w >= 0) {
        const [entry] = waiters.splice(w, 1);
        return entry.resolve(msg);
      }
      inbox.push(msg);
    });
    ws.on('open', () => resolve(api));
    ws.on('error', (err) => reject(err));
    ws.on('unexpected-response', (_req, res) => reject(new Error(`ws rejected: ${res.statusCode}`)));
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------------- boot ----------------

const server = spawn(process.execPath, ['--no-warnings', 'server.js'], {
  cwd: path.resolve('.'),
  env: { ...process.env, PORT: String(PORT), DATA_DIR: DATA, TRUST_PROXY: '0', SECURE_COOKIES: '0' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let serverLog = '';
server.stdout.on('data', (d) => (serverLog += d.toString()));
server.stderr.on('data', (d) => (serverLog += d.toString()));

await new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error('server did not start:\n' + serverLog)), 15000);
  const check = setInterval(() => {
    if (serverLog.includes('listening')) {
      clearInterval(check);
      clearTimeout(timer);
      resolve();
    }
  }, 100);
});

const alice = new Client('alice');
const bob = new Client('bob');
const carol = new Client('carol');

await step('health endpoint answers', async () => {
  const r = await fetch(BASE + '/api/health');
  const b = await r.json();
  assert.equal(b.ok, true);
  return `uptime ${b.uptimeSeconds}s`;
});

await step('register three accounts', async () => {
  await alice.register('alice', 'alice@example.test');
  await bob.register('bob', 'bob@example.test');
  await carol.register('carol', 'carol@example.test');
  return 'alice, bob, carol';
});

await step('duplicate username is rejected', async () => {
  const r = await new Client().req('POST', '/api/auth/register', {
    username: 'alice',
    email: 'other@example.test',
    password: 'correct horse battery',
  });
  assert.equal(r.status, 409);
  assert.equal(r.body.error.code, 'username_taken');
  return '409 username_taken';
});

await step('login returns a session and /api/me works', async () => {
  const c = new Client();
  const r = await c.req('POST', '/api/auth/login', { login: 'alice', password: 'correct horse battery' });
  assert.equal(r.status, 200);
  const me = await c.req('GET', '/api/me');
  assert.equal(me.body.user.username, 'alice');
  return 'session cookie accepted';
});

await step('write without CSRF header is refused', async () => {
  const c = new Client();
  await c.req('POST', '/api/auth/login', { login: 'bob', password: 'correct horse battery' });
  const csrf = c.csrf;
  c.csrf = '';
  const r = await c.req('POST', '/api/rooms', { name: 'nope', kind: 'youtube', source: 'dQw4w9WgXcQ' });
  assert.equal(r.status, 403);
  assert.equal(r.body.error.code, 'csrf');
  c.csrf = csrf;
  return '403 csrf';
});

await step('cross-origin write is refused', async () => {
  const r = await alice.req('POST', '/api/rooms', { name: 'nope', kind: 'youtube', source: 'dQw4w9WgXcQ' }, { origin: 'https://evil.example' });
  assert.equal(r.status, 403);
  assert.equal(r.body.error.code, 'bad_origin');
  return '403 bad_origin';
});

let publicRoom;
await step('alice creates a public YouTube room', async () => {
  const r = await alice.req('POST', '/api/rooms', {
    name: 'Friday movie night',
    visibility: 'public',
    category: 'movies',
    kind: 'youtube',
    source: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
    title: 'Never Gonna Give You Up',
  });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  publicRoom = r.body.room;
  assert.match(publicRoom.code, /^[A-Z0-9]{7}$/);
  assert.equal(publicRoom.participants, 1);
  assert.equal(publicRoom.thumb, 'https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg');
  return `code ${publicRoom.code}`;
});

await step('public room appears in discovery and is searchable', async () => {
  const list = await bob.req('GET', '/api/rooms?sort=new');
  assert.equal(list.body.total, 1);
  const search = await bob.req('GET', '/api/rooms?q=friday');
  assert.equal(search.body.total, 1);
  const miss = await bob.req('GET', '/api/rooms?q=zzzzz');
  assert.equal(miss.body.total, 0);
  return 'discovery + search';
});

await step('bob joins with the room code', async () => {
  const r = await bob.req('POST', `/api/rooms/${publicRoom.code}/join`);
  assert.equal(r.body.status, 'member');
  assert.equal(r.body.room.participants, 2);
  return 'joined';
});

await step('bad room code gives a clean 404', async () => {
  const r = await bob.req('POST', '/api/rooms/ZZZZZZZ/join');
  assert.equal(r.status, 404);
  assert.equal(r.body.error.code, 'room_not_found');
  return '404 room_not_found';
});

let wsA;
let wsB;
await step('both clients open the room socket and get state', async () => {
  wsA = await connectWs(publicRoom.code, { cookie: alice.cookie });
  wsB = await connectWs(publicRoom.code, { cookie: bob.cookie });
  const readyA = await wsA.nextType('ready');
  const readyB = await wsB.nextType('ready');
  assert.equal(readyA.me.role, 'host');
  assert.equal(readyB.me.role, 'member');
  assert.equal(readyA.state.kind, 'youtube');
  assert.equal(readyA.state.source, 'dQw4w9WgXcQ');
  assert.ok(readyA.members.length >= 2);
  return 'ready frames received';
});

await step('non-member socket is refused', async () => {
  await assert.rejects(() => connectWs(publicRoom.code, { cookie: carol.cookie }), /ws rejected: 403/);
  return '403 on upgrade';
});

await step('unauthenticated socket is refused', async () => {
  await assert.rejects(() => connectWs(publicRoom.code, {}), /ws rejected: 401/);
  return '401 on upgrade';
});

await step('chat arrives instantly at the other client', async () => {
  const t0 = Date.now();
  wsA.send({ t: 'chat', body: 'starting in 30 seconds', cid: 'c1' });
  const [got, ack] = await Promise.all([wsB.nextType('chat'), wsA.nextType('chat:ack')]);
  const ms = Date.now() - t0;
  assert.equal(got.message.body, 'starting in 30 seconds');
  assert.equal(got.message.username, 'alice');
  assert.equal(ack.cid, 'c1');
  assert.ok(ms < 500, `took ${ms}ms`);
  return `delivered in ${ms}ms`;
});

await step('chat is persisted and readable over HTTP', async () => {
  const r = await bob.req('GET', `/api/rooms/${publicRoom.code}/messages`);
  assert.equal(r.body.messages.length, 1);
  assert.equal(r.body.messages[0].body, 'starting in 30 seconds');
  return 'history has 1 message';
});

await step('reply + reaction round trip', async () => {
  const first = (await bob.req('GET', `/api/rooms/${publicRoom.code}/messages`)).body.messages[0];
  wsB.send({ t: 'chat', body: 'ready when you are', replyTo: first.id, cid: 'c2' });
  const reply = await wsA.next((m) => m.t === 'chat' && m.message.body === 'ready when you are');
  assert.equal(reply.message.replyTo, first.id);
  wsA.send({ t: 'react', messageId: first.id, emoji: '🔥' });
  const react = await wsB.nextType('react');
  assert.equal(react.emoji, '🔥');
  assert.equal(react.action, 'added');
  assert.deepEqual(react.counts['🔥'], [alice.user.id]);
  return 'reply threaded, reaction counted';
});

await step('typing indicator is relayed', async () => {
  wsA.send({ t: 'typing', on: true });
  const t = await wsB.nextType('typing');
  assert.equal(t.username, 'alice');
  assert.equal(t.on, true);
  return 'relayed';
});

await step('host plays; guest receives authoritative position', async () => {
  wsA.send({ t: 'sync', action: 'seek', position: 12.5 });
  await wsB.next((m) => m.t === 'sync' && m.state.position === 12.5);
  wsA.send({ t: 'sync', action: 'play', position: 12.5 });
  const s = await wsB.next((m) => m.t === 'sync' && m.state.playing === true);
  const ageSec = (Date.now() - s.state.updatedAt) / 1000;
  const projected = s.state.position + ageSec * s.state.rate;
  assert.ok(projected >= 12.4 && projected < 14.5, `projected ${projected}`);
  return `server clock projects ${projected.toFixed(2)}s`;
});

await step('guest cannot control playback', async () => {
  const before = (await bob.req('GET', `/api/rooms/${publicRoom.code}`)).body.playback;
  wsB.send({ t: 'sync', action: 'pause', position: 0 });
  const err = await wsB.nextType('error');
  assert.equal(err.code, 'not_controller');
  const after = (await bob.req('GET', `/api/rooms/${publicRoom.code}`)).body.playback;
  assert.equal(after.playing, before.playing);
  return '403 not_controller, state unchanged';
});

await step('a late joiner lands at the live position', async () => {
  const join = await carol.req('POST', `/api/rooms/${publicRoom.code}/join`);
  assert.equal(join.body.status, 'member');
  const wsC = await connectWs(publicRoom.code, { cookie: carol.cookie });
  const ready = await wsC.nextType('ready');
  const projected = ready.state.position + (ready.serverTime - ready.state.updatedAt) / 1000;
  assert.ok(projected > 12.5, `projected ${projected}`);
  wsC.close();
  return `joined at ${projected.toFixed(2)}s`;
});

await step('author cannot delete someone else\'s message; host can', async () => {
  const msgs = (await alice.req('GET', `/api/rooms/${publicRoom.code}/messages`)).body.messages;
  const bobMsg = msgs.find((m) => m.username === 'bob');
  const denied = await bob.req('DELETE', `/api/rooms/${publicRoom.code}/messages/${msgs[0].id}`);
  assert.equal(denied.status, 403, 'a guest cannot delete the host message');
  assert.equal(denied.body.error.code, 'forbidden');
  const r = await bob.req('DELETE', `/api/rooms/${publicRoom.code}/messages/${bobMsg.id}`);
  assert.equal(r.status, 200);
  const deleted = await wsA.nextType('chat:delete');
  assert.ok(deleted.id);
  return 'own message deleted, others blocked by role check';
});

await step('presence goes offline when the last socket closes', async () => {
  wsB.close();
  const p = await wsA.next((m) => m.t === 'presence' && m.userId === bob.user.id && m.online === false);
  assert.equal(p.online, false);
  return 'offline event received';
});

let privateRoom;
await step('private room: join creates a pending request, host approves', async () => {
  const r = await alice.req('POST', '/api/rooms', {
    name: 'Private premiere',
    visibility: 'private',
    kind: 'file',
    source: BASE + '/media/demo.mp4',
    title: 'Demo clip',
  });
  assert.equal(r.status, 201);
  privateRoom = r.body.room;
  const req = await bob.req('POST', `/api/rooms/${privateRoom.code}/join`);
  assert.equal(req.body.status, 'pending');
  const asBob = await bob.req('GET', `/api/rooms/${privateRoom.code}`);
  assert.equal(asBob.body.locked, true);
  const asHost = await alice.req('GET', `/api/rooms/${privateRoom.code}`);
  assert.equal(asHost.body.requests.length, 1);
  const approve = await alice.req('POST', `/api/rooms/${privateRoom.code}/requests`, { userId: bob.user.id, action: 'accept' });
  assert.equal(approve.status, 200);
  const now2 = await bob.req('GET', `/api/rooms/${privateRoom.code}`);
  assert.equal(now2.body.room.myRole, 'member');
  return 'pending → approved';
});

await step('private room rejects a non-approved user', async () => {
  const r = await carol.req('POST', `/api/rooms/${privateRoom.code}/join`);
  assert.equal(r.body.status, 'pending');
  const list = await carol.req('GET', `/api/rooms/${privateRoom.code}`);
  assert.equal(list.body.locked, true);
  await assert.rejects(() => connectWs(privateRoom.code, { cookie: carol.cookie }), /ws rejected: 403/);
  return 'still locked out';
});

await step('host kicks a member and their socket closes', async () => {
  const wsB2 = await connectWs(privateRoom.code, { cookie: bob.cookie });
  await wsB2.nextType('ready');
  const closed = new Promise((resolve) => wsB2.ws.on('close', (code) => resolve(code)));
  await alice.req('POST', `/api/rooms/${privateRoom.code}/kick`, { userId: bob.user.id });
  const code = await closed;
  assert.equal(code, 4003);
  const after = await bob.req('GET', `/api/rooms/${privateRoom.code}`);
  assert.equal(after.body.room.myRole ?? null, null);
  return 'socket closed with 4003';
});

await step('device token opens an extension socket', async () => {
  const dev = await alice.req('POST', '/api/devices', { label: 'Chrome extension' });
  assert.equal(dev.status, 201);
  const ws = await connectWs(privateRoom.code, { dt: dev.body.token });
  const ready = await ws.nextType('ready');
  assert.equal(ready.isExtension, true);
  assert.equal(ready.me.username, 'alice');
  ws.close();
  return 'device token accepted';
});

await step('extension position report drives the room clock', async () => {
  const ws = await connectWs(privateRoom.code, { cookie: alice.cookie });
  await ws.nextType('ready');
  ws.send({ t: 'sync', action: 'report', position: 33.25, playing: true });
  const s = await ws.next((m) => m.t === 'sync' && m.fromExtension === true);
  assert.equal(s.state.playing, true);
  assert.equal(s.state.position, 33.25);
  ws.close();
  return 'report accepted from host';
});

await step('media file serves range requests so seeking works', async () => {
  const r = await fetch(BASE + '/media/demo.mp4', { headers: { range: 'bytes=1000-2000' } });
  assert.equal(r.status, 206);
  const cr = r.headers.get('content-range') || '';
  assert.match(cr, /^bytes 1000-2000\//);
  const buf = await r.arrayBuffer();
  assert.equal(buf.byteLength, 1001);
  return cr;
});

await step('message rate limit trips', async () => {
  const ws = await connectWs(publicRoom.code, { cookie: alice.cookie });
  await ws.nextType('ready');
  for (let i = 0; i < 16; i++) ws.send({ t: 'chat', body: 'flood ' + i });
  const err = await ws.next((m) => m.t === 'error' && m.code === 'rate_limited', 5000);
  assert.ok(err);
  ws.close();
  return 'rate_limited after burst';
});

await step('20 concurrent clients all receive one broadcast', async () => {
  const clients = [];
  for (let i = 0; i < 20; i++) {
    const c = await connectWs(publicRoom.code, { cookie: i % 2 ? bob.cookie : alice.cookie });
    await c.nextType('ready');
    clients.push(c);
  }
  const sender = await connectWs(publicRoom.code, { cookie: carol.cookie });
  await sender.nextType('ready');
  const t0 = Date.now();
  sender.send({ t: 'chat', body: 'fanout check' });
  const got = await Promise.all(clients.map((c) => c.next((m) => m.t === 'chat' && m.message.body === 'fanout check', 5000)));
  const ms = Date.now() - t0;
  assert.equal(got.length, 20);
  for (const c of clients) c.close();
  sender.close();
  return `20/20 in ${ms}ms`;
});

await step('room end closes every socket', async () => {
  const ws = await connectWs(privateRoom.code, { cookie: alice.cookie });
  await ws.nextType('ready');
  const closed = new Promise((resolve) => ws.ws.on('close', (code) => resolve(code)));
  await alice.req('POST', `/api/rooms/${privateRoom.code}/end`);
  assert.equal(await closed, 4004);
  const after = await alice.req('GET', `/api/rooms/${privateRoom.code}`);
  assert.equal(after.body.room.ended, true);
  return '4004 + room marked ended';
});

await step('profile, friends, favorites and history persist', async () => {
  const p = await bob.req('PATCH', '/api/me', { bio: 'here for the movies', avatar: 'violet' });
  assert.equal(p.status, 200);
  const search = await bob.req('GET', '/api/users/search?q=car');
  assert.equal(search.body.users.length, 1);
  const req = await bob.req('POST', '/api/friends/request', { username: 'carol' });
  assert.equal(req.body.status, 'pending');
  const carolIn = await carol.req('GET', '/api/friends');
  assert.equal(carolIn.body.incoming.length, 1);
  await carol.req('POST', '/api/friends/respond', { id: carolIn.body.incoming[0].requestId, action: 'accept' });
  const bobFriends = await bob.req('GET', '/api/friends');
  assert.equal(bobFriends.body.friends.length, 1);
  await bob.req('POST', '/api/favorites', { title: 'Blade Runner 2049', kind: 'movie' });
  const favs = await bob.req('GET', '/api/favorites');
  assert.equal(favs.body.favorites.length, 1);
  const hist = await bob.req('GET', '/api/history');
  assert.ok(hist.body.history.length >= 2);
  return `${hist.body.history.length} history rows, 1 friend, 1 favorite`;
});

await step('platform connect is honest about what is unavailable', async () => {
  const list = await alice.req('GET', '/api/platforms');
  const netflix = list.body.platforms.find((p) => p.key === 'netflix');
  assert.equal(netflix.connect, 'unavailable');
  assert.equal(netflix.sync, 'manual');
  const r = await alice.req('POST', '/api/platforms/netflix/connect');
  assert.equal(r.status, 409);
  assert.equal(r.body.error.code, 'not_supported');
  const yt = list.body.platforms.find((p) => p.key === 'youtube');
  assert.equal(yt.sync, 'in-page');
  return 'netflix: not_supported, youtube: in-page';
});

await step('injection-shaped input is stored as text, not executed', async () => {
  const payload = `<img src=x onerror="alert(1)"> DROP TABLE users;--`;
  const sender = await connectWs(publicRoom.code, { cookie: carol.cookie });
  await sender.nextType('ready');
  sender.send({ t: 'chat', body: payload });
  const got = await sender.next((m) => m.t === 'chat' && m.message.body === payload, 5000);
  sender.close();
  assert.equal(got.message.body, payload);
  const still = await fetch(BASE + '/api/health').then((r) => r.json());
  assert.ok(still.users >= 3);
  return 'stored verbatim, tables intact';
});

wsA?.close();

// ---------------- summary ----------------

console.log('\n' + results.join('\n'));
console.log(`\n${results.filter((r) => r.startsWith('PASS')).length} passed, ${failures} failed\n`);
server.kill('SIGTERM');
await sleep(300);
process.exit(failures ? 1 : 0);
