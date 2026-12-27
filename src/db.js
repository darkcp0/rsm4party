import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id          TEXT PRIMARY KEY,
  username    TEXT NOT NULL UNIQUE COLLATE NOCASE,
  email       TEXT NOT NULL UNIQUE COLLATE NOCASE,
  pw_hash     TEXT NOT NULL,
  bio         TEXT NOT NULL DEFAULT '',
  avatar      TEXT NOT NULL DEFAULT 'aurora',
  created_at  INTEGER NOT NULL,
  last_seen   INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash  TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  csrf        TEXT NOT NULL,
  created_at  INTEGER NOT NULL,
  expires_at  INTEGER NOT NULL,
  ua          TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user_id);

CREATE TABLE IF NOT EXISTS rooms (
  id               TEXT PRIMARY KEY,
  code             TEXT NOT NULL UNIQUE,
  name             TEXT NOT NULL,
  host_id          TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  visibility       TEXT NOT NULL CHECK (visibility IN ('public','private')),
  category         TEXT NOT NULL DEFAULT 'movies',
  kind             TEXT NOT NULL DEFAULT 'youtube',
  source           TEXT NOT NULL DEFAULT '',
  title            TEXT NOT NULL DEFAULT '',
  thumb            TEXT NOT NULL DEFAULT '',
  max_participants INTEGER NOT NULL DEFAULT 25,
  locked           INTEGER NOT NULL DEFAULT 0,
  created_at       INTEGER NOT NULL,
  ended_at         INTEGER
);
CREATE INDEX IF NOT EXISTS rooms_public ON rooms(visibility, ended_at, created_at DESC);

CREATE TABLE IF NOT EXISTS members (
  room_id      TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  user_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role         TEXT NOT NULL DEFAULT 'member',
  joined_at    INTEGER NOT NULL,
  last_read    INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (room_id, user_id)
);

CREATE TABLE IF NOT EXISTS join_requests (
  id          TEXT PRIMARY KEY,
  room_id     TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status      TEXT NOT NULL DEFAULT 'pending',
  created_at  INTEGER NOT NULL,
  UNIQUE (room_id, user_id)
);

CREATE TABLE IF NOT EXISTS messages (
  id          TEXT PRIMARY KEY,
  room_id     TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  body        TEXT NOT NULL,
  reply_to    TEXT,
  created_at  INTEGER NOT NULL,
  deleted     INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS messages_room ON messages(room_id, created_at DESC);

CREATE TABLE IF NOT EXISTS reactions (
  message_id  TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  emoji       TEXT NOT NULL,
  created_at  INTEGER NOT NULL,
  PRIMARY KEY (message_id, user_id, emoji)
);

CREATE TABLE IF NOT EXISTS playback (
  room_id         TEXT PRIMARY KEY REFERENCES rooms(id) ON DELETE CASCADE,
  kind            TEXT NOT NULL DEFAULT 'youtube',
  source          TEXT NOT NULL DEFAULT '',
  playing         INTEGER NOT NULL DEFAULT 0,
  position        REAL NOT NULL DEFAULT 0,
  rate            REAL NOT NULL DEFAULT 1,
  updated_at      INTEGER NOT NULL,
  updated_by      TEXT,
  manual_start_at INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS device_tokens (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash  TEXT NOT NULL UNIQUE,
  label       TEXT NOT NULL DEFAULT '',
  created_at  INTEGER NOT NULL,
  last_used   INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS friendships (
  id          TEXT PRIMARY KEY,
  requester   TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  addressee   TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status      TEXT NOT NULL DEFAULT 'pending',
  created_at  INTEGER NOT NULL,
  UNIQUE (requester, addressee)
);
CREATE INDEX IF NOT EXISTS friends_req ON friendships(requester, status);
CREATE INDEX IF NOT EXISTS friends_add ON friendships(addressee, status);

CREATE TABLE IF NOT EXISTS history (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  room_id    TEXT NOT NULL,
  title      TEXT NOT NULL DEFAULT '',
  kind       TEXT NOT NULL DEFAULT '',
  source     TEXT NOT NULL DEFAULT '',
  joined_at  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS history_user ON history(user_id, joined_at DESC);

CREATE TABLE IF NOT EXISTS favorites (
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title      TEXT NOT NULL,
  kind       TEXT NOT NULL DEFAULT 'movie',
  source     TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, title)
);

CREATE TABLE IF NOT EXISTS platform_links (
  user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  platform    TEXT NOT NULL,
  method      TEXT NOT NULL DEFAULT '',
  detail      TEXT NOT NULL DEFAULT '',
  connected_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, platform)
);
`;

export function openDb(file) {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL');
  db.exec('PRAGMA foreign_keys = ON');
  db.exec('PRAGMA busy_timeout = 5000');
  db.exec('PRAGMA synchronous = NORMAL');
  db.exec(SCHEMA);
  return db;
}

export const q = (db, sql, ...params) => db.prepare(sql).all(...params);
export const one = (db, sql, ...params) => db.prepare(sql).get(...params);
export const run = (db, sql, ...params) => db.prepare(sql).run(...params);

export function publicUser(row) {
  if (!row) return null;
  return {
    id: row.id,
    username: row.username,
    avatar: row.avatar,
    bio: row.bio ?? '',
    online: !!row.online,
  };
}

export function roomView(db, room, viewerId) {
  const host = one(db, 'SELECT username FROM users WHERE id = ?', room.host_id);
  const count = one(db, 'SELECT COUNT(*) AS n FROM members WHERE room_id = ?', room.id).n;
  const member = viewerId
    ? one(db, 'SELECT role FROM members WHERE room_id = ? AND user_id = ?', room.id, viewerId)
    : null;
  const pending = viewerId && room.host_id === viewerId
    ? one(db, "SELECT COUNT(*) AS n FROM join_requests WHERE room_id = ? AND status = 'pending'", room.id).n
    : 0;
  return {
    id: room.id,
    code: room.code,
    name: room.name,
    host: host ? host.username : 'unknown',
    hostId: room.host_id,
    visibility: room.visibility,
    category: room.category,
    kind: room.kind,
    source: room.source,
    title: room.title,
    thumb: room.thumb,
    participants: count,
    maxParticipants: room.max_participants,
    locked: !!room.locked,
    createdAt: room.created_at,
    ended: !!room.ended_at,
    isHost: !!(viewerId && room.host_id === viewerId),
    myRole: member ? member.role : null,
    pendingRequests: pending,
  };
}
