import crypto from 'node:crypto';
import { one, q, run, roomView } from './db.js';
import { PLATFORMS, PLATFORM_BY_KEY, ROOM_CATEGORIES } from './platforms.js';
import {
  hashPassword,
  verifyPassword,
  createSession,
  destroySession,
  cookieHeader,
  clearCookieHeader,
  sessionFromRequest,
} from './auth.js';
import {
  now,
  id,
  roomCode,
  json,
  readJson,
  RateLimiter,
  USERNAME_RE,
  EMAIL_RE,
  clean,
  clamp,
  sha256,
} from './util.js';

class ApiError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}
const fail = (status, code, message) => {
  throw new ApiError(status, code, message);
};

const AVATARS = ['aurora', 'ember', 'violet', 'mint', 'gold', 'rose', 'ocean', 'slate'];
const CATEGORIES = new Set(ROOM_CATEGORIES);

function clientIp(req, cfg) {
  if (cfg.trustProxy) {
    const xff = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
    if (xff) return xff;
  }
  return req.socket.remoteAddress || 'unknown';
}

function secureFor(req, cfg) {
  if (cfg.secureCookies) return true;
  const xf = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim();
  return xf === 'https' || !!req.socket.encrypted;
}

function expectedOrigin(req, cfg) {
  return `${secureFor(req, cfg) ? 'https' : 'http'}://${req.headers.host || ''}`;
}

function parseSource(kind, raw) {
  const src = clean(raw, 800);
  if (kind === 'youtube') {
    const m = src.match(/(?:youtu\.be\/|[?&]v=|embed\/|shorts\/|live\/)([A-Za-z0-9_-]{11})/);
    const vid = m ? m[1] : /^[A-Za-z0-9_-]{11}$/.test(src) ? src : '';
    if (!vid) fail(400, 'bad_source', 'That is not a valid YouTube link or 11-character video ID.');
    return { source: vid, thumb: `https://i.ytimg.com/vi/${vid}/hqdefault.jpg` };
  }
  if (kind === 'vimeo') {
    const m = src.match(/(\d{5,12})/);
    if (!m) fail(400, 'bad_source', 'That is not a valid Vimeo link or numeric video ID.');
    return { source: m[1], thumb: '' };
  }
  if (kind === 'file' || kind === 'audio') {
    let u;
    try {
      u = new URL(src);
    } catch {
      fail(400, 'bad_source', 'Paste a full https:// link to the media file.');
    }
    if (!/^https?:$/.test(u.protocol)) fail(400, 'bad_source', 'Only http(s) media links are supported.');
    return { source: u.toString(), thumb: '' };
  }
  if (kind === 'external') {
    const p = PLATFORM_BY_KEY[src];
    if (!p || p.sync !== 'manual') fail(400, 'bad_source', 'Choose one of the listed services for a manual-sync room.');
    return { source: p.key, thumb: '' };
  }
  fail(400, 'bad_kind', 'Unknown room type.');
}

export function createApi({ db, hub, cfg }) {
  const rl = {
    auth: new RateLimiter(20, 15 * 60_000),
    register: new RateLimiter(8, 60 * 60_000),
    create: new RateLimiter(20, 60 * 60_000),
    write: new RateLimiter(120, 60_000),
    search: new RateLimiter(120, 60_000),
  };

  const routes = [];
  const route = (method, pattern, fn) => {
    routes.push({ method, parts: pattern.split('/').filter(Boolean), fn });
  };

  function match(method, pathname) {
    const parts = pathname.split('/').filter(Boolean);
    outer: for (const r of routes) {
      if (r.method !== method || r.parts.length !== parts.length) continue;
      const params = {};
      for (let i = 0; i < parts.length; i++) {
        const pat = r.parts[i];
        if (pat.startsWith(':')) params[pat.slice(1)] = decodeURIComponent(parts[i]);
        else if (pat !== parts[i]) continue outer;
      }
      return { route: r, params };
    }
    return null;
  }

  const requireUser = (ctx) => {
    if (!ctx.user) fail(401, 'auth_required', 'Sign in to continue.');
    return ctx.user;
  };

  function loadRoom(code) {
    const room = one(db, 'SELECT * FROM rooms WHERE code = ?', String(code || '').toUpperCase());
    if (!room) fail(404, 'room_not_found', 'No room with that code.');
    return room;
  }

  function membership(roomId, userId) {
    return one(db, 'SELECT * FROM members WHERE room_id = ? AND user_id = ?', roomId, userId);
  }

  function memberCount(roomId) {
    return one(db, 'SELECT COUNT(*) AS n FROM members WHERE room_id = ?', roomId).n;
  }

  function requireMember(room, user) {
    const m = membership(room.id, user.id);
    if (!m) fail(403, 'not_member', 'Join this room first.');
    return m;
  }

  function requireHostOrMod(room, user) {
    const m = requireMember(room, user);
    if (m.role !== 'host' && m.role !== 'mod') fail(403, 'forbidden', 'Only the host can do that.');
    return m;
  }

  function recordHistory(userId, room) {
    run(
      db,
      'INSERT INTO history (id, user_id, room_id, title, kind, source, joined_at) VALUES (?,?,?,?,?,?,?)',
      id('h_'),
      userId,
      room.id,
      room.title || room.name,
      room.kind,
      room.source,
      now(),
    );
    run(
      db,
      'DELETE FROM history WHERE user_id = ? AND id NOT IN (SELECT id FROM history WHERE user_id = ? ORDER BY joined_at DESC LIMIT 60)',
      userId,
      userId,
    );
  }

  function joinOrRequest(room, user) {
    if (room.ended_at) fail(410, 'room_ended', 'This room has ended.');
    const existing = membership(room.id, user.id);
    if (existing) return { status: 'member', role: existing.role };

    const count = memberCount(room.id);
    if (count >= room.max_participants) fail(409, 'room_full', 'This room is full.');

    if (room.host_id === user.id) {
      run(db, "INSERT INTO members (room_id, user_id, role, joined_at) VALUES (?,?, 'host', ?)", room.id, user.id, now());
      recordHistory(user.id, room);
      return { status: 'member', role: 'host' };
    }

    if (room.visibility === 'public' && !room.locked) {
      run(db, "INSERT INTO members (room_id, user_id, role, joined_at) VALUES (?,?, 'member', ?)", room.id, user.id, now());
      recordHistory(user.id, room);
      hub.broadcast(room.id, { t: 'members', members: hub.membersSnapshot(room.id) });
      return { status: 'member', role: 'member' };
    }

    const prior = one(db, 'SELECT * FROM join_requests WHERE room_id = ? AND user_id = ?', room.id, user.id);
    if (prior) {
      run(db, "UPDATE join_requests SET status = 'pending', created_at = ? WHERE id = ?", now(), prior.id);
    } else {
      run(
        db,
        "INSERT INTO join_requests (id, room_id, user_id, status, created_at) VALUES (?,?,?, 'pending', ?)",
        id('jr_'),
        room.id,
        user.id,
        now(),
      );
    }
    hub.broadcast(room.id, {
      t: 'request',
      request: { userId: user.id, username: user.username, avatar: user.avatar, createdAt: now() },
    });
    return { status: 'pending' };
  }

  // ---------------- auth ----------------

  route('POST', '/api/auth/register', async (ctx) => {
    if (!rl.register.take(ctx.ip)) fail(429, 'rate_limited', 'Too many accounts created from here. Try again later.');
    const username = clean(ctx.body.username, 20);
    const email = clean(ctx.body.email, 120).toLowerCase();
    const password = String(ctx.body.password || '');
    if (!USERNAME_RE.test(username)) fail(400, 'bad_username', 'Username must be 3-20 letters, numbers or underscores.');
    if (!EMAIL_RE.test(email)) fail(400, 'bad_email', 'Enter a valid email address.');
    if (password.length < 8) fail(400, 'bad_password', 'Password must be at least 8 characters.');
    if (password.length > 200) fail(400, 'bad_password', 'Password is too long.');
    if (one(db, 'SELECT id FROM users WHERE username = ?', username)) fail(409, 'username_taken', 'That username is taken.');
    if (one(db, 'SELECT id FROM users WHERE email = ?', email)) fail(409, 'email_taken', 'An account with that email already exists.');

    const userId = id('u_');
    run(
      db,
      'INSERT INTO users (id, username, email, pw_hash, avatar, created_at, last_seen) VALUES (?,?,?,?,?,?,?)',
      userId,
      username,
      email,
      await hashPassword(password),
      AVATARS[Math.floor(Math.random() * AVATARS.length)],
      now(),
      now(),
    );
    const { token, csrf } = createSession(db, userId, ctx.req.headers['user-agent']);
    const user = one(db, 'SELECT id, username, email, avatar, bio FROM users WHERE id = ?', userId);
    return {
      status: 201,
      body: { user, csrf },
      headers: { 'set-cookie': cookieHeader(token, { secure: secureFor(ctx.req, cfg) }) },
    };
  });

  route('POST', '/api/auth/login', async (ctx) => {
    const login = clean(ctx.body.login, 120).toLowerCase();
    if (!rl.auth.take(ctx.ip + '|' + login)) fail(429, 'rate_limited', 'Too many attempts. Wait 15 minutes.');
    const row = one(db, 'SELECT * FROM users WHERE lower(username) = ? OR lower(email) = ?', login, login);
    const ok = row ? await verifyPassword(String(ctx.body.password || ''), row.pw_hash) : false;
    if (!ok) fail(401, 'bad_credentials', 'Wrong username or password.');
    const { token, csrf } = createSession(db, row.id, ctx.req.headers['user-agent']);
    return {
      body: {
        user: { id: row.id, username: row.username, email: row.email, avatar: row.avatar, bio: row.bio },
        csrf,
      },
      headers: { 'set-cookie': cookieHeader(token, { secure: secureFor(ctx.req, cfg) }) },
    };
  });

  route('POST', '/api/auth/logout', async (ctx) => {
    destroySession(db, ctx.session?.token);
    return { body: { ok: true }, headers: { 'set-cookie': clearCookieHeader({ secure: secureFor(ctx.req, cfg) }) } };
  });

  route('GET', '/api/me', async (ctx) => {
    const user = requireUser(ctx);
    const pending = one(
      db,
      "SELECT COUNT(*) AS n FROM friendships WHERE addressee = ? AND status = 'pending'",
      user.id,
    ).n;
    return { body: { user, csrf: ctx.session.csrf, pendingFriendRequests: pending } };
  });

  route('PATCH', '/api/me', async (ctx) => {
    const user = requireUser(ctx);
    const bio = clean(ctx.body.bio ?? '', 280);
    let avatar = clean(ctx.body.avatar ?? '', 200);
    if (avatar && !AVATARS.includes(avatar) && !/^https:\/\/[^\s]+$/.test(avatar)) {
      fail(400, 'bad_avatar', 'Choose one of the preset avatars or paste an https image link.');
    }
    if (!avatar) avatar = user.avatar;
    run(db, 'UPDATE users SET bio = ?, avatar = ? WHERE id = ?', bio, avatar, user.id);
    const updated = one(db, 'SELECT id, username, email, avatar, bio FROM users WHERE id = ?', user.id);
    return { body: { user: updated } };
  });

  // ---------------- device tokens (browser extension) ----------------

  route('GET', '/api/devices', async (ctx) => {
    const user = requireUser(ctx);
    const rows = q(
      db,
      'SELECT id, label, created_at, last_used FROM device_tokens WHERE user_id = ? ORDER BY created_at DESC',
      user.id,
    );
    return { body: { devices: rows } };
  });

  route('POST', '/api/devices', async (ctx) => {
    const user = requireUser(ctx);
    const label = clean(ctx.body.label, 60) || 'Browser extension';
    const count = one(db, 'SELECT COUNT(*) AS n FROM device_tokens WHERE user_id = ?', user.id).n;
    if (count >= 10) fail(409, 'too_many_devices', 'Revoke an old device first (limit 10).');
    const token = 'dt_' + crypto.randomBytes(24).toString('base64url');
    run(
      db,
      'INSERT INTO device_tokens (id, user_id, token_hash, label, created_at, last_used) VALUES (?,?,?,?,?,0)',
      id('dev_'),
      user.id,
      sha256(token),
      label,
      now(),
    );
    return { status: 201, body: { token, label } };
  });

  route('DELETE', '/api/devices/:deviceId', async (ctx) => {
    const user = requireUser(ctx);
    run(db, 'DELETE FROM device_tokens WHERE id = ? AND user_id = ?', ctx.params.deviceId, user.id);
    return { body: { ok: true } };
  });

  // ---------------- people & friends ----------------

  route('GET', '/api/users/search', async (ctx) => {
    const user = requireUser(ctx);
    if (!rl.search.take(user.id)) fail(429, 'rate_limited', 'Slow down a moment.');
    const term = clean(ctx.url.searchParams.get('q'), 40);
    if (term.length < 2) return { body: { users: [] } };
    const rows = q(
      db,
      'SELECT id, username, avatar, bio, last_seen FROM users WHERE username LIKE ? AND id != ? ORDER BY username LIMIT 12',
      `%${term}%`,
      user.id,
    );
    const users = rows.map((r) => {
      const f = one(
        db,
        'SELECT * FROM friendships WHERE (requester = ? AND addressee = ?) OR (requester = ? AND addressee = ?)',
        user.id,
        r.id,
        r.id,
        user.id,
      );
      return {
        id: r.id,
        username: r.username,
        avatar: r.avatar,
        bio: r.bio,
        online: hub.isOnline(r.id),
        friend: f?.status === 'accepted',
        requested: f?.status === 'pending' && f.requester === user.id,
        incoming: f?.status === 'pending' && f.addressee === user.id,
      };
    });
    return { body: { users } };
  });

  route('GET', '/api/friends', async (ctx) => {
    const user = requireUser(ctx);
    const rows = q(
      db,
      `SELECT f.id AS fid, f.status, f.requester, f.addressee, u.id, u.username, u.avatar, u.bio
         FROM friendships f
         JOIN users u ON u.id = CASE WHEN f.requester = ? THEN f.addressee ELSE f.requester END
        WHERE (f.requester = ? OR f.addressee = ?)`,
      user.id,
      user.id,
      user.id,
    );
    const friends = [];
    const incoming = [];
    const outgoing = [];
    for (const r of rows) {
      const base = { id: r.id, username: r.username, avatar: r.avatar, bio: r.bio, online: hub.isOnline(r.id) };
      if (r.status === 'accepted') friends.push(base);
      else if (r.addressee === user.id) incoming.push({ ...base, requestId: r.fid });
      else outgoing.push({ ...base, requestId: r.fid });
    }
    friends.sort((a, b) => Number(b.online) - Number(a.online) || a.username.localeCompare(b.username));
    return { body: { friends, incoming, outgoing } };
  });

  route('POST', '/api/friends/request', async (ctx) => {
    const user = requireUser(ctx);
    if (!rl.write.take(user.id)) fail(429, 'rate_limited', 'Slow down a moment.');
    const username = clean(ctx.body.username, 20);
    const target = one(db, 'SELECT id, username FROM users WHERE username = ?', username);
    if (!target) fail(404, 'no_such_user', 'No user with that username.');
    if (target.id === user.id) fail(400, 'self', 'That is you.');
    const existing = one(
      db,
      'SELECT * FROM friendships WHERE (requester = ? AND addressee = ?) OR (requester = ? AND addressee = ?)',
      user.id,
      target.id,
      target.id,
      user.id,
    );
    if (existing?.status === 'accepted') fail(409, 'already_friends', 'You are already friends.');
    if (existing?.status === 'pending' && existing.requester === user.id) fail(409, 'already_requested', 'Request already sent.');
    if (existing?.status === 'pending' && existing.addressee === user.id) {
      run(db, "UPDATE friendships SET status = 'accepted' WHERE id = ?", existing.id);
      return { body: { status: 'accepted' } };
    }
    run(
      db,
      "INSERT INTO friendships (id, requester, addressee, status, created_at) VALUES (?,?,?, 'pending', ?)",
      id('fr_'),
      user.id,
      target.id,
      now(),
    );
    return { status: 201, body: { status: 'pending' } };
  });

  route('POST', '/api/friends/respond', async (ctx) => {
    const user = requireUser(ctx);
    const requestId = clean(ctx.body.id, 60);
    const action = ctx.body.action === 'accept' ? 'accepted' : 'rejected';
    const row = one(db, 'SELECT * FROM friendships WHERE id = ? AND addressee = ?', requestId, user.id);
    if (!row) fail(404, 'no_request', 'That request is gone.');
    if (action === 'rejected') run(db, 'DELETE FROM friendships WHERE id = ?', requestId);
    else run(db, "UPDATE friendships SET status = 'accepted' WHERE id = ?", requestId);
    return { body: { ok: true, status: action } };
  });

  route('DELETE', '/api/friends/:friendId', async (ctx) => {
    const user = requireUser(ctx);
    run(
      db,
      'DELETE FROM friendships WHERE (requester = ? AND addressee = ?) OR (requester = ? AND addressee = ?)',
      user.id,
      ctx.params.friendId,
      ctx.params.friendId,
      user.id,
    );
    return { body: { ok: true } };
  });

  // ---------------- rooms ----------------

  route('POST', '/api/rooms', async (ctx) => {
    const user = requireUser(ctx);
    if (!rl.create.take(user.id)) fail(429, 'rate_limited', 'You have created a lot of rooms. Try again later.');
    const name = clean(ctx.body.name, 60);
    if (name.length < 3) fail(400, 'bad_name', 'Give the room a name of at least 3 characters.');
    const visibility = ctx.body.visibility === 'private' ? 'private' : 'public';
    const category = CATEGORIES.has(ctx.body.category) ? ctx.body.category : 'movies';
    const kind = ['youtube', 'vimeo', 'file', 'audio', 'external'].includes(ctx.body.kind) ? ctx.body.kind : 'youtube';
    const parsed = parseSource(kind, ctx.body.source);
    const title = clean(ctx.body.title, 120) || name;
    const roomId = id('r_');
    let code = roomCode();
    while (one(db, 'SELECT id FROM rooms WHERE code = ?', code)) code = roomCode();
    const max = clamp(ctx.body.maxParticipants ?? 25, 2, 100);

    run(
      db,
      `INSERT INTO rooms (id, code, name, host_id, visibility, category, kind, source, title, thumb, max_participants, created_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
      roomId,
      code,
      name,
      user.id,
      visibility,
      category,
      kind,
      parsed.source,
      title,
      parsed.thumb,
      max,
      now(),
    );
    run(db, "INSERT INTO members (room_id, user_id, role, joined_at) VALUES (?,?, 'host', ?)", roomId, user.id, now());
    run(
      db,
      'INSERT INTO playback (room_id, kind, source, playing, position, rate, updated_at, updated_by) VALUES (?,?,?,0,0,1,?,?)',
      roomId,
      kind,
      parsed.source,
      now(),
      user.id,
    );
    recordHistory(user.id, one(db, 'SELECT * FROM rooms WHERE id = ?', roomId));
    const room = one(db, 'SELECT * FROM rooms WHERE id = ?', roomId);
    return { status: 201, body: { room: roomView(db, room, user.id) } };
  });

  route('GET', '/api/rooms', async (ctx) => {
    const term = clean(ctx.url.searchParams.get('q'), 60);
    const category = clean(ctx.url.searchParams.get('category'), 20);
    const sort = clean(ctx.url.searchParams.get('sort'), 20) || 'trending';
    const since = now() - 60 * 60_000;
    const rows = q(
      db,
      `SELECT r.*,
              (SELECT COUNT(*) FROM members m WHERE m.room_id = r.id) AS participants,
              (SELECT COUNT(*) FROM messages msg WHERE msg.room_id = r.id AND msg.created_at > ?) AS recent
         FROM rooms r
        WHERE r.visibility = 'public' AND r.ended_at IS NULL`,
      since,
    );
    const viewerId = ctx.user?.id || null;
    let rooms = rows.map((r) => {
      const host = one(db, 'SELECT username FROM users WHERE id = ?', r.host_id);
      return {
        id: r.id,
        code: r.code,
        name: r.name,
        host: host?.username || 'unknown',
        category: r.category,
        kind: r.kind,
        source: r.source,
        title: r.title,
        thumb: r.thumb,
        participants: r.participants,
        recent: r.recent,
        maxParticipants: r.max_participants,
        locked: !!r.locked,
        createdAt: r.created_at,
        seats: Math.max(0, r.max_participants - r.participants),
        joined: viewerId ? !!membership(r.id, viewerId) : false,
      };
    });
    if (term) {
      const t = term.toLowerCase();
      rooms = rooms.filter(
        (r) =>
          r.name.toLowerCase().includes(t) ||
          r.title.toLowerCase().includes(t) ||
          r.host.toLowerCase().includes(t) ||
          r.code.toLowerCase() === t,
      );
    }
    if (category && category !== 'all') rooms = rooms.filter((r) => r.category === category);
    const sorters = {
      trending: (a, b) => b.participants * 2 + b.recent - (a.participants * 2 + a.recent),
      active: (a, b) => b.recent - a.recent || b.participants - a.participants,
      new: (a, b) => b.createdAt - a.createdAt,
      seats: (a, b) => b.seats - a.seats,
    };
    rooms.sort(sorters[sort] || sorters.trending);
    return { body: { rooms: rooms.slice(0, 60), total: rooms.length } };
  });

  route('GET', '/api/rooms/:code', async (ctx) => {
    const user = ctx.user;
    const room = loadRoom(ctx.params.code);
    const view = roomView(db, room, user?.id);
    if (room.visibility === 'private' && !view.myRole) {
      return {
        body: {
          room: { code: room.code, name: room.name, host: view.host, visibility: 'private', participants: view.participants },
          locked: true,
          reason: 'private',
        },
      };
    }
    const members = q(
      db,
      `SELECT u.id, u.username, u.avatar, m.role, m.joined_at, m.last_read
         FROM members m JOIN users u ON u.id = m.user_id WHERE m.room_id = ? ORDER BY m.joined_at`,
      room.id,
    ).map((m) => ({ ...m, online: hub.isOnline(m.id) }));
    const playback = hub.playbackState(room.id);
    const request = user
      ? one(db, 'SELECT status FROM join_requests WHERE room_id = ? AND user_id = ?', room.id, user.id)
      : null;
    const requests = view.myRole === 'host' || view.myRole === 'mod'
      ? q(
          db,
          `SELECT j.id, j.created_at, u.id AS userId, u.username, u.avatar
             FROM join_requests j JOIN users u ON u.id = j.user_id
            WHERE j.room_id = ? AND j.status = 'pending' ORDER BY j.created_at`,
          room.id,
        )
      : [];
    return { body: { room: view, members, playback, request: request?.status || null, requests } };
  });

  route('POST', '/api/rooms/:code/join', async (ctx) => {
    const user = requireUser(ctx);
    const room = loadRoom(ctx.params.code);
    const result = joinOrRequest(room, user);
    return { body: { ...result, room: roomView(db, room, user.id) } };
  });

  route('POST', '/api/rooms/:code/leave', async (ctx) => {
    const user = requireUser(ctx);
    const room = loadRoom(ctx.params.code);
    const m = membership(room.id, user.id);
    if (!m) return { body: { ok: true } };
    if (m.role === 'host') fail(400, 'host_cannot_leave', 'The host cannot leave. End the room instead.');
    run(db, 'DELETE FROM members WHERE room_id = ? AND user_id = ?', room.id, user.id);
    hub.broadcast(room.id, { t: 'members', members: hub.membersSnapshot(room.id) });
    return { body: { ok: true } };
  });

  route('POST', '/api/rooms/:code/end', async (ctx) => {
    const user = requireUser(ctx);
    const room = loadRoom(ctx.params.code);
    if (room.host_id !== user.id) fail(403, 'forbidden', 'Only the host can end the room.');
    run(db, 'UPDATE rooms SET ended_at = ? WHERE id = ?', now(), room.id);
    hub.endRoom(room.id, 'The host ended this room.');
    return { body: { ok: true } };
  });

  route('POST', '/api/rooms/:code/requests', async (ctx) => {
    const user = requireUser(ctx);
    const room = loadRoom(ctx.params.code);
    requireHostOrMod(room, user);
    const targetId = clean(ctx.body.userId, 60);
    const accept = ctx.body.action === 'accept';
    const row = one(db, "SELECT * FROM join_requests WHERE room_id = ? AND user_id = ? AND status = 'pending'", room.id, targetId);
    if (!row) fail(404, 'no_request', 'That request is gone.');
    if (accept) {
      if (memberCount(room.id) >= room.max_participants) fail(409, 'room_full', 'This room is full.');
      run(db, "UPDATE join_requests SET status = 'approved' WHERE id = ?", row.id);
      run(db, "INSERT OR IGNORE INTO members (room_id, user_id, role, joined_at) VALUES (?,?, 'member', ?)", room.id, targetId, now());
      const targetRoom = one(db, 'SELECT * FROM rooms WHERE id = ?', room.id);
      recordHistory(targetId, targetRoom);
      hub.broadcast(room.id, { t: 'members', members: hub.membersSnapshot(room.id) });
      hub.notifyUser(room.id, targetId, { t: 'approved', code: room.code });
    } else {
      run(db, "UPDATE join_requests SET status = 'rejected' WHERE id = ?", row.id);
      hub.notifyUser(room.id, targetId, { t: 'rejected', code: room.code });
    }
    return { body: { ok: true } };
  });

  route('POST', '/api/rooms/:code/kick', async (ctx) => {
    const user = requireUser(ctx);
    const room = loadRoom(ctx.params.code);
    requireHostOrMod(room, user);
    const targetId = clean(ctx.body.userId, 60);
    if (targetId === room.host_id) fail(400, 'cannot_kick_host', 'You cannot remove the host.');
    const target = membership(room.id, targetId);
    if (!target) fail(404, 'not_member', 'That person is not in the room.');
    if (target.role === 'mod' && room.host_id !== user.id) fail(403, 'forbidden', 'Only the host can remove a moderator.');
    run(db, 'DELETE FROM members WHERE room_id = ? AND user_id = ?', room.id, targetId);
    hub.kick(room.id, targetId, 'You were removed from the room by the host.');
    return { body: { ok: true } };
  });

  route('POST', '/api/rooms/:code/role', async (ctx) => {
    const user = requireUser(ctx);
    const room = loadRoom(ctx.params.code);
    if (room.host_id !== user.id) fail(403, 'forbidden', 'Only the host can change roles.');
    const targetId = clean(ctx.body.userId, 60);
    const role = ctx.body.role === 'mod' ? 'mod' : 'member';
    if (targetId === room.host_id) fail(400, 'host_role', 'The host role is fixed.');
    if (!membership(room.id, targetId)) fail(404, 'not_member', 'That person is not in the room.');
    run(db, 'UPDATE members SET role = ? WHERE room_id = ? AND user_id = ?', role, room.id, targetId);
    hub.broadcast(room.id, { t: 'members', members: hub.membersSnapshot(room.id) });
    return { body: { ok: true } };
  });

  route('POST', '/api/rooms/:code/lock', async (ctx) => {
    const user = requireUser(ctx);
    const room = loadRoom(ctx.params.code);
    if (room.host_id !== user.id) fail(403, 'forbidden', 'Only the host can lock the room.');
    const locked = ctx.body.locked ? 1 : 0;
    run(db, 'UPDATE rooms SET locked = ? WHERE id = ?', locked, room.id);
    hub.broadcast(room.id, { t: 'room', room: { locked: !!locked } });
    return { body: { locked: !!locked } };
  });

  route('POST', '/api/rooms/:code/source', async (ctx) => {
    const user = requireUser(ctx);
    const room = loadRoom(ctx.params.code);
    requireHostOrMod(room, user);
    const kind = ['youtube', 'vimeo', 'file', 'audio', 'external'].includes(ctx.body.kind) ? ctx.body.kind : room.kind;
    const parsed = parseSource(kind, ctx.body.source);
    const title = clean(ctx.body.title, 120) || room.title;
    run(db, 'UPDATE rooms SET kind = ?, source = ?, title = ?, thumb = ? WHERE id = ?', kind, parsed.source, title, parsed.thumb, room.id);
    hub.setSource(room.id, { kind, source: parsed.source, title, thumb: parsed.thumb }, user.id);
    return { body: { ok: true } };
  });

  route('GET', '/api/rooms/:code/messages', async (ctx) => {
    const user = requireUser(ctx);
    const room = loadRoom(ctx.params.code);
    requireMember(room, user);
    const before = Number(ctx.url.searchParams.get('before') || 0) || now() + 1;
    const rows = q(
      db,
      `SELECT m.id, m.user_id, m.body, m.reply_to, m.created_at, m.deleted, u.username, u.avatar
         FROM messages m JOIN users u ON u.id = m.user_id
        WHERE m.room_id = ? AND m.created_at < ? ORDER BY m.created_at DESC LIMIT 60`,
      room.id,
      before,
    ).reverse();
    const messages = rows.map((r) => ({
      id: r.id,
      userId: r.user_id,
      username: r.username,
      avatar: r.avatar,
      body: r.deleted ? '' : r.body,
      replyTo: r.reply_to,
      createdAt: r.created_at,
      deleted: !!r.deleted,
      reactions: hub.reactionsFor(r.id),
    }));
    return { body: { messages, hasMore: rows.length === 60 } };
  });

  route('POST', '/api/rooms/:code/messages', async (ctx) => {
    const user = requireUser(ctx);
    const room = loadRoom(ctx.params.code);
    requireMember(room, user);
    const message = hub.postMessage(room.id, user, { body: ctx.body.body, replyTo: ctx.body.replyTo });
    return { status: 201, body: { message } };
  });

  route('DELETE', '/api/rooms/:code/messages/:messageId', async (ctx) => {
    const user = requireUser(ctx);
    const room = loadRoom(ctx.params.code);
    requireMember(room, user);
    hub.deleteMessage(room.id, user, ctx.params.messageId);
    return { body: { ok: true } };
  });

  route('POST', '/api/rooms/:code/reactions', async (ctx) => {
    const user = requireUser(ctx);
    const room = loadRoom(ctx.params.code);
    requireMember(room, user);
    const result = hub.react(room.id, user, clean(ctx.body.messageId, 60), clean(ctx.body.emoji, 8));
    return { body: result };
  });

  route('GET', '/api/rooms/:code/invite', async (ctx) => {
    const user = requireUser(ctx);
    const room = loadRoom(ctx.params.code);
    requireMember(room, user);
    const base = expectedOrigin(ctx.req, cfg);
    return { body: { code: room.code, link: `${base}/room.html?code=${room.code}` } };
  });

  // ---------------- history & favorites ----------------

  route('GET', '/api/history', async (ctx) => {
    const user = requireUser(ctx);
    const rows = q(
      db,
      `SELECT h.room_id, h.title, h.kind, h.source, h.joined_at, r.code, r.ended_at
         FROM history h LEFT JOIN rooms r ON r.id = h.room_id
        WHERE h.user_id = ? ORDER BY h.joined_at DESC LIMIT 30`,
      user.id,
    );
    return { body: { history: rows } };
  });

  route('GET', '/api/favorites', async (ctx) => {
    const user = requireUser(ctx);
    const rows = q(db, 'SELECT title, kind, source, created_at FROM favorites WHERE user_id = ? ORDER BY created_at DESC', user.id);
    return { body: { favorites: rows } };
  });

  route('POST', '/api/favorites', async (ctx) => {
    const user = requireUser(ctx);
    const title = clean(ctx.body.title, 120);
    if (!title) fail(400, 'bad_title', 'A title is required.');
    const kind = ['movie', 'series', 'music', 'other'].includes(ctx.body.kind) ? ctx.body.kind : 'movie';
    run(
      db,
      'INSERT OR REPLACE INTO favorites (user_id, title, kind, source, created_at) VALUES (?,?,?,?,?)',
      user.id,
      title,
      kind,
      clean(ctx.body.source, 300),
      now(),
    );
    return { status: 201, body: { ok: true } };
  });

  route('DELETE', '/api/favorites/:title', async (ctx) => {
    const user = requireUser(ctx);
    run(db, 'DELETE FROM favorites WHERE user_id = ? AND title = ?', user.id, ctx.params.title);
    return { body: { ok: true } };
  });

  // ---------------- platforms ----------------

  route('GET', '/api/platforms', async (ctx) => {
    const user = requireUser(ctx);
    const links = q(db, 'SELECT platform, method, detail, connected_at FROM platform_links WHERE user_id = ?', user.id);
    const byKey = Object.fromEntries(links.map((l) => [l.platform, l]));
    return {
      body: {
        platforms: PLATFORMS.map((p) => ({
          ...p,
          linked: !!byKey[p.key],
          linkDetail: byKey[p.key]?.detail || '',
          connectedAt: byKey[p.key]?.connected_at || null,
        })),
      },
    };
  });

  route('POST', '/api/platforms/:key/connect', async (ctx) => {
    requireUser(ctx);
    const p = PLATFORM_BY_KEY[ctx.params.key];
    if (!p) fail(404, 'no_platform', 'Unknown platform.');
    if (p.connect === 'unavailable') {
      fail(
        409,
        'not_supported',
        `${p.name} cannot be connected from this deployment. ${p.detail}`,
      );
    }
    fail(
      409,
      'nothing_to_connect',
      `${p.name} needs no account connection. Paste a link when you create a room and playback syncs automatically.`,
    );
  });

  route('POST', '/api/platforms/:key/disconnect', async (ctx) => {
    const user = requireUser(ctx);
    run(db, 'DELETE FROM platform_links WHERE user_id = ? AND platform = ?', user.id, ctx.params.key);
    return { body: { ok: true } };
  });

  // ---------------- misc ----------------

  route('GET', '/api/health', async () => ({
    body: {
      ok: true,
      uptimeSeconds: Math.round(process.uptime()),
      users: one(db, 'SELECT COUNT(*) AS n FROM users').n,
      rooms: one(db, 'SELECT COUNT(*) AS n FROM rooms').n,
      liveRooms: hub.activeRoomCount(),
      wsClients: hub.clientCount(),
    },
  }));

  route('GET', '/api/config', async () => ({
    body: {
      demoMedia: '/media/demo.mp4',
      categories: ROOM_CATEGORIES,
      secure: !!cfg.secureCookies,
      extension: cfg.extensionInfo || null,
    },
  }));

  // ---------------- dispatcher ----------------

  return async function handleApi(req, res, url) {
    const ctx = {
      req,
      res,
      url,
      params: {},
      body: {},
      user: null,
      session: null,
      ip: clientIp(req, cfg),
    };
    try {
      ctx.session = sessionFromRequest(db, req);
      ctx.user = ctx.session?.user || null;

      const mutating = !['GET', 'HEAD', 'OPTIONS'].includes(req.method);
      if (mutating) {
        const origin = req.headers.origin;
        if (origin && origin !== expectedOrigin(req, cfg)) {
          fail(403, 'bad_origin', 'Request blocked: cross-origin writes are not allowed.');
        }
        if (ctx.session) {
          const sent = req.headers['x-csrf'];
          if (!sent || sent !== ctx.session.csrf) {
            fail(403, 'csrf', 'Your session token expired. Reload the page and try again.');
          }
        }
      }

      const found = match(req.method, url.pathname);
      if (!found) fail(404, 'not_found', 'No such endpoint.');
      ctx.params = found.params;
      if (mutating) ctx.body = await readJson(req);

      const out = (await found.route.fn(ctx)) || {};
      if (res.writableEnded) return;
      json(res, out.status || 200, out.body ?? { ok: true }, out.headers || {});
    } catch (err) {
      if (res.writableEnded) return;
      const status = err.status || 500;
      if (status >= 500) console.error('[api]', err);
      json(res, status, {
        error: { code: err.code || 'server_error', message: status >= 500 ? 'Something went wrong on our side.' : err.message },
      });
    }
  };
}
