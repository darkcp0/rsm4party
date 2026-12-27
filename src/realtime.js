import { WebSocketServer } from 'ws';
import { one, q, run } from './db.js';
import { now, id, clean, clamp, sha256, RateLimiter } from './util.js';
import { sessionFromRequest } from './auth.js';

class HubError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const MAX_BODY = 1000;
const TICK_MS = 4000;

export function createHub({ db, cfg }) {
  const roomClients = new Map(); // roomId -> Set<client>
  const userClients = new Map(); // userId -> Set<client>
  const states = new Map(); // roomId -> playback state
  const voiceUsers = new Map(); // roomId -> Set<userId>
  const chatLimiter = new RateLimiter(12, 10_000);
  const syncLimiter = new RateLimiter(8, 2_000);
  const reportLimiter = new RateLimiter(2, 1_000);
  let wss = null;
  let ticker = null;

  // ---------- state ----------

  function stateOf(roomId) {
    if (states.has(roomId)) return states.get(roomId);
    const row = one(db, 'SELECT * FROM playback WHERE room_id = ?', roomId);
    const room = one(db, 'SELECT * FROM rooms WHERE id = ?', roomId);
    const st = {
      kind: row?.kind || room?.kind || 'youtube',
      source: row?.source || room?.source || '',
      playing: !!row?.playing,
      position: Number(row?.position || 0),
      rate: Number(row?.rate || 1),
      updated_at: Number(row?.updated_at || now()),
      updated_by: row?.updated_by || null,
      manual_start_at: Number(row?.manual_start_at || 0),
    };
    states.set(roomId, st);
    return st;
  }

  function persist(roomId, st) {
    run(
      db,
      `INSERT INTO playback (room_id, kind, source, playing, position, rate, updated_at, updated_by, manual_start_at)
       VALUES (?,?,?,?,?,?,?,?,?)
       ON CONFLICT(room_id) DO UPDATE SET
         kind = excluded.kind, source = excluded.source, playing = excluded.playing,
         position = excluded.position, rate = excluded.rate, updated_at = excluded.updated_at,
         updated_by = excluded.updated_by, manual_start_at = excluded.manual_start_at`,
      roomId,
      st.kind,
      st.source,
      st.playing ? 1 : 0,
      st.position,
      st.rate,
      st.updated_at,
      st.updated_by,
      st.manual_start_at,
    );
  }

  function publicState(st) {
    return {
      kind: st.kind,
      source: st.source,
      playing: st.playing,
      position: Math.round(st.position * 1000) / 1000,
      rate: st.rate,
      updatedAt: st.updated_at,
      updatedBy: st.updated_by,
      manualStartAt: st.manual_start_at,
    };
  }

  // ---------- clients ----------

  function send(client, payload) {
    if (client.ws.readyState === 1) {
      try {
        client.ws.send(JSON.stringify(payload));
      } catch {
        /* socket went away */
      }
    }
  }

  function broadcast(roomId, payload, except) {
    const set = roomClients.get(roomId);
    if (!set) return;
    for (const c of set) if (c !== except) send(c, payload);
  }

  function isOnline(userId) {
    const set = userClients.get(userId);
    return !!set && set.size > 0;
  }

  function clientCount() {
    let n = 0;
    for (const set of roomClients.values()) n += set.size;
    return n;
  }

  function activeRoomCount() {
    return roomClients.size;
  }

  function membersSnapshot(roomId) {
    const rows = q(
      db,
      `SELECT u.id, u.username, u.avatar, m.role, m.joined_at, m.last_read
         FROM members m JOIN users u ON u.id = m.user_id WHERE m.room_id = ? ORDER BY m.joined_at`,
      roomId,
    );
    const set = roomClients.get(roomId);
    const withExtension = new Set();
    if (set) for (const c of set) if (c.isExtension) withExtension.add(c.userId);
    return rows.map((r) => ({
      id: r.id,
      username: r.username,
      avatar: r.avatar,
      role: r.role,
      joinedAt: r.joined_at,
      lastRead: r.last_read,
      online: isOnline(r.id),
      extension: withExtension.has(r.id),
    }));
  }

  function roleOf(roomId, userId) {
    return one(db, 'SELECT role FROM members WHERE room_id = ? AND user_id = ?', roomId, userId)?.role || null;
  }

  // ---------- chat ----------

  function postMessage(roomId, user, { body, replyTo }) {
    const text = clean(body, MAX_BODY);
    if (!text) throw new HubError(400, 'empty_message', 'Write something first.');
    if (!chatLimiter.take(user.id)) throw new HubError(429, 'rate_limited', 'You are sending messages too fast.');
    const reply = replyTo ? one(db, 'SELECT id FROM messages WHERE id = ? AND room_id = ?', replyTo, roomId) : null;
    const msg = {
      id: id('m_'),
      roomId,
      userId: user.id,
      username: user.username,
      avatar: user.avatar,
      body: text,
      replyTo: reply ? reply.id : null,
      createdAt: now(),
      deleted: false,
      reactions: {},
    };
    run(
      db,
      'INSERT INTO messages (id, room_id, user_id, body, reply_to, created_at) VALUES (?,?,?,?,?,?)',
      msg.id,
      roomId,
      user.id,
      msg.body,
      msg.replyTo,
      msg.createdAt,
    );
    broadcast(roomId, { t: 'chat', message: msg });
    return msg;
  }

  function deleteMessage(roomId, user, messageId) {
    const row = one(db, 'SELECT * FROM messages WHERE id = ? AND room_id = ?', messageId, roomId);
    if (!row) throw new HubError(404, 'no_message', 'That message is gone.');
    const role = roleOf(roomId, user.id);
    if (row.user_id !== user.id && role !== 'host' && role !== 'mod') {
      throw new HubError(403, 'forbidden', 'You can only delete your own messages.');
    }
    run(db, 'UPDATE messages SET deleted = 1, body = ? WHERE id = ?', '', messageId);
    broadcast(roomId, { t: 'chat:delete', id: messageId });
    return { ok: true };
  }

  function reactionsFor(messageId) {
    const rows = q(db, 'SELECT user_id, emoji FROM reactions WHERE message_id = ?', messageId);
    const out = {};
    for (const r of rows) (out[r.emoji] ||= []).push(r.user_id);
    return out;
  }

  function react(roomId, user, messageId, emoji) {
    if (!emoji || [...emoji].length > 4) throw new HubError(400, 'bad_emoji', 'Pick one emoji.');
    const msg = one(db, 'SELECT id FROM messages WHERE id = ? AND room_id = ?', messageId, roomId);
    if (!msg) throw new HubError(404, 'no_message', 'That message is gone.');
    const existing = one(db, 'SELECT 1 AS x FROM reactions WHERE message_id = ? AND user_id = ? AND emoji = ?', messageId, user.id, emoji);
    const action = existing ? 'removed' : 'added';
    if (existing) run(db, 'DELETE FROM reactions WHERE message_id = ? AND user_id = ? AND emoji = ?', messageId, user.id, emoji);
    else run(db, 'INSERT INTO reactions (message_id, user_id, emoji, created_at) VALUES (?,?,?,?)', messageId, user.id, emoji, now());
    const payload = { t: 'react', messageId, emoji, userId: user.id, action, counts: reactionsFor(messageId) };
    broadcast(roomId, payload);
    return payload;
  }

  // ---------- playback ----------

  function applySync(roomId, user, msg) {
    const role = roleOf(roomId, user.id);
    if (!role) throw new HubError(403, 'not_member', 'Join the room first.');
    const control = role === 'host' || role === 'mod';
    const st = stateOf(roomId);

    if (msg.action === 'report') {
      // Sent by the browser extension running inside the host's own player.
      if (!control) return { ignored: true };
      if (!reportLimiter.take(user.id)) return { ignored: true };
      const pos = Number(msg.position);
      if (Number.isFinite(pos)) {
        st.position = clamp(pos, 0, 24 * 3600);
        st.playing = !!msg.playing;
        st.updated_at = now();
        st.updated_by = user.id;
        persist(roomId, st);
        broadcast(roomId, { t: 'sync', state: publicState(st), serverTime: now(), fromExtension: true }, null);
      }
      return { ok: true };
    }

    if (!control) throw new HubError(403, 'not_controller', 'Only the host controls playback.');
    if (!syncLimiter.take(user.id)) return { ignored: true };

    switch (msg.action) {
      case 'play':
        st.playing = true;
        if (Number.isFinite(Number(msg.position))) st.position = clamp(Number(msg.position), 0, 24 * 3600);
        break;
      case 'pause':
        st.playing = false;
        if (Number.isFinite(Number(msg.position))) st.position = clamp(Number(msg.position), 0, 24 * 3600);
        break;
      case 'seek':
        st.position = clamp(Number(msg.position) || 0, 0, 24 * 3600);
        break;
      case 'rate':
        st.rate = clamp(Number(msg.rate) || 1, 0.25, 2);
        break;
      case 'countdown':
        st.manual_start_at = now() + clamp(Number(msg.delay) || 5, 1, 60) * 1000;
        st.position = 0;
        st.playing = false;
        break;
      default:
        throw new HubError(400, 'bad_action', 'Unknown playback action.');
    }
    st.updated_at = now();
    st.updated_by = user.id;
    persist(roomId, st);
    broadcast(roomId, { t: 'sync', state: publicState(st), serverTime: now() });
    return { ok: true, state: publicState(st) };
  }

  function setSource(roomId, patch, userId) {
    const st = stateOf(roomId);
    st.kind = patch.kind;
    st.source = patch.source;
    st.playing = false;
    st.position = 0;
    st.rate = 1;
    st.updated_at = now();
    st.updated_by = userId;
    st.manual_start_at = 0;
    persist(roomId, st);
    broadcast(roomId, {
      t: 'room',
      room: { kind: patch.kind, source: patch.source, title: patch.title, thumb: patch.thumb },
    });
    broadcast(roomId, { t: 'sync', state: publicState(st), serverTime: now() });
  }

  // ---------- room lifecycle ----------

  function kick(roomId, userId, reason) {
    const set = roomClients.get(roomId);
    if (!set) return;
    for (const c of [...set]) {
      if (c.userId === userId) {
        send(c, { t: 'kicked', reason });
        try {
          c.ws.close(4003, 'removed');
        } catch {}
      }
    }
    broadcast(roomId, { t: 'members', members: membersSnapshot(roomId) });
  }

  function endRoom(roomId, reason) {
    const set = roomClients.get(roomId);
    if (set) {
      for (const c of [...set]) {
        send(c, { t: 'ended', reason });
        try {
          c.ws.close(4004, 'ended');
        } catch {}
      }
    }
    states.delete(roomId);
  }

  function notifyUser(roomId, userId, payload) {
    const set = roomClients.get(roomId);
    if (!set) return;
    for (const c of set) if (c.userId === userId) send(c, payload);
  }

  // ---------- websocket ----------

  function attach(server) {
    wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024, clientTracking: false });

    server.on('upgrade', (req, socket, head) => {
      let url;
      try {
        url = new URL(req.url, 'http://internal');
      } catch {
        return reject(socket, 400, 'Bad request');
      }
      const m = url.pathname.match(/^\/ws\/room\/([A-Za-z0-9]{4,12})$/);
      if (!m) return reject(socket, 404, 'Not found');
      const code = m[1].toUpperCase();
      const room = one(db, 'SELECT * FROM rooms WHERE code = ?', code);
      if (!room) return reject(socket, 404, 'No such room');

      let user = null;
      let isExtension = false;
      const dt = url.searchParams.get('dt');
      if (dt) {
        const row = one(db, 'SELECT * FROM device_tokens WHERE token_hash = ?', sha256(dt));
        if (row) {
          run(db, 'UPDATE device_tokens SET last_used = ? WHERE id = ?', now(), row.id);
          const u = one(db, 'SELECT id, username, avatar FROM users WHERE id = ?', row.user_id);
          if (u) {
            user = u;
            isExtension = true;
          }
        }
      }
      if (!user) {
        const sess = sessionFromRequest(db, req);
        if (sess) user = { id: sess.user.id, username: sess.user.username, avatar: sess.user.avatar };
      }
      if (!user) return reject(socket, 401, 'Sign in first');
      if (room.ended_at) return reject(socket, 410, 'Room ended');
      const member = one(db, 'SELECT role FROM members WHERE room_id = ? AND user_id = ?', room.id, user.id);
      if (!member) return reject(socket, 403, 'Not a member');

      wss.handleUpgrade(req, socket, head, (ws) => {
        const client = {
          ws,
          userId: user.id,
          username: user.username,
          avatar: user.avatar,
          role: member.role,
          roomId: room.id,
          isExtension,
          alive: true,
          joinedAt: now(),
        };
        onConnection(client, room);
      });
    });

    ticker = setInterval(() => {
      const t = now();
      for (const set of roomClients.values()) {
        for (const c of set) {
          if (c.alive === false) {
            try {
              c.ws.terminate();
            } catch {}
            continue;
          }
          c.alive = false;
          try {
            c.ws.ping();
          } catch {}
        }
      }
      for (const [roomId, set] of roomClients) {
        if (!set.size) continue;
        const st = stateOf(roomId);
        if (st.playing || st.manual_start_at) {
          broadcast(roomId, { t: 'sync', state: publicState(st), serverTime: t });
        }
      }
    }, TICK_MS);
    ticker.unref?.();
    return wss;
  }

  function reject(socket, status, message) {
    const text = `HTTP/1.1 ${status} ${message}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`;
    try {
      socket.write(text);
    } catch {}
    socket.destroy();
  }

  function onConnection(client, room) {
    const { ws, roomId } = client;
    ws.on('pong', () => {
      client.alive = true;
    });
    ws.on('message', (raw) => {
      client.alive = true;
      let msg;
      try {
        msg = JSON.parse(raw.toString('utf8'));
      } catch {
        return send(client, { t: 'error', code: 'bad_json', message: 'Malformed message.' });
      }
      handle(client, msg, room);
    });
    ws.on('close', () => {
      const set = roomClients.get(roomId);
      if (set) {
        set.delete(client);
        if (!set.size) roomClients.delete(roomId);
      }
      const uset = userClients.get(client.userId);
      if (uset) {
        uset.delete(client);
        if (!uset.size) {
          userClients.delete(client.userId);
          broadcast(roomId, { t: 'presence', userId: client.userId, online: false });
        }
      }
      const vset = voiceUsers.get(roomId);
      if (vset && !userClients.has(client.userId) && vset.delete(client.userId)) {
        broadcast(roomId, { t: 'voice', userId: client.userId, username: client.username, on: false });
      }
      if (roomClients.has(roomId)) {
        broadcast(roomId, { t: 'members', members: membersSnapshot(roomId) });
      }
    });
    ws.on('error', () => {
      try {
        ws.terminate();
      } catch {}
    });

    if (!roomClients.has(roomId)) roomClients.set(roomId, new Set());
    roomClients.get(roomId).add(client);
    if (!userClients.has(client.userId)) userClients.set(client.userId, new Set());
    userClients.get(client.userId).add(client);

    const st = stateOf(roomId);
    const messages = q(
      db,
      `SELECT m.id, m.user_id, m.body, m.reply_to, m.created_at, m.deleted, u.username, u.avatar
         FROM messages m JOIN users u ON u.id = m.user_id
        WHERE m.room_id = ? ORDER BY m.created_at DESC LIMIT 50`,
      roomId,
    )
      .reverse()
      .map((r) => ({
        id: r.id,
        userId: r.user_id,
        username: r.username,
        avatar: r.avatar,
        body: r.deleted ? '' : r.body,
        replyTo: r.reply_to,
        createdAt: r.created_at,
        deleted: !!r.deleted,
        reactions: reactionsFor(r.id),
      }));

    send(client, {
      t: 'ready',
      me: { id: client.userId, username: client.username, avatar: client.avatar, role: client.role },
      isExtension: client.isExtension,
      room: { id: room.id, code: room.code, name: room.name, hostId: room.host_id, kind: room.kind, source: room.source, title: room.title, thumb: room.thumb, locked: !!room.locked },
      state: publicState(st),
      members: membersSnapshot(roomId),
      voiceUsers: [...(voiceUsers.get(roomId) || [])],
      messages,
      serverTime: now(),
    });
    broadcast(roomId, { t: 'presence', userId: client.userId, online: true, username: client.username }, client);
    broadcast(roomId, { t: 'members', members: membersSnapshot(roomId) }, client);
  }

  function handle(client, msg, room) {
    const roomId = client.roomId;
    const user = { id: client.userId, username: client.username, avatar: client.avatar };
    try {
      switch (msg.t) {
        case 'ping':
          return send(client, { t: 'pong', ts: msg.ts, serverTime: now() });
        case 'chat': {
          const message = postMessage(roomId, user, { body: msg.body, replyTo: msg.replyTo });
          return send(client, { t: 'chat:ack', cid: msg.cid, message });
        }
        case 'typing':
          return broadcast(roomId, { t: 'typing', userId: client.userId, username: client.username, on: !!msg.on }, client);
        case 'read': {
          const ts = Math.min(now(), Number(msg.ts) || now());
          run(db, 'UPDATE members SET last_read = ? WHERE room_id = ? AND user_id = ? AND last_read < ?', ts, roomId, client.userId, ts);
          return broadcast(roomId, { t: 'read', userId: client.userId, ts }, client);
        }
        case 'sync':
          applySync(roomId, user, msg);
          return;
        case 'react':
          react(roomId, user, clean(msg.messageId, 60), clean(msg.emoji, 8));
          return;
        case 'delete':
          deleteMessage(roomId, user, clean(msg.messageId, 60));
          return;
        case 'voice': {
          if (!voiceUsers.has(roomId)) voiceUsers.set(roomId, new Set());
          const set = voiceUsers.get(roomId);
          const on = !!msg.on;
          const before = [...set].filter((id) => id !== client.userId);
          if (on) set.add(client.userId);
          else set.delete(client.userId);
          if (on) send(client, { t: 'voiceUsers', users: before });
          return broadcast(roomId, { t: 'voice', userId: client.userId, username: client.username, on });
        }
        case 'rtc': {
          // WebRTC signalling relay: offer / answer / ICE, peer to peer only.
          if (!msg.to) return;
          const set = roomClients.get(roomId);
          if (!set) return;
          for (const c of set) {
            if (c.userId === msg.to && c !== client) {
              send(c, { t: 'rtc', from: client.userId, fromName: client.username, data: msg.data });
            }
          }
          return;
        }
        default:
          return send(client, { t: 'error', code: 'bad_type', message: 'Unknown message type.' });
      }
    } catch (err) {
      if (err instanceof HubError) {
        send(client, { t: 'error', code: err.code, message: err.message });
      } else {
        console.error('[ws]', err);
        send(client, { t: 'error', code: 'server_error', message: 'Something went wrong.' });
      }
    }
  }

  function close() {
    if (ticker) clearInterval(ticker);
    if (wss) {
      for (const c of wss.clients) {
        try {
          c.close(1001, 'shutdown');
        } catch {}
      }
      wss.close();
    }
  }

  return {
    attach,
    close,
    broadcast,
    postMessage,
    deleteMessage,
    react,
    reactionsFor,
    applySync,
    setSource,
    kick,
    endRoom,
    notifyUser,
    membersSnapshot,
    isOnline,
    clientCount,
    activeRoomCount,
    playbackState: (roomId) => publicState(stateOf(roomId)),
  };
}
