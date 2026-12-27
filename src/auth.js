import crypto from 'node:crypto';
import { one, run } from './db.js';
import { id, sha256, now } from './util.js';

const SCRYPT = { N: 16384, r: 8, p: 1, keylen: 32 };
export const COOKIE = 'r4p_sid';
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;

function scryptAsync(password, salt, N, r, p, keylen) {
  return new Promise((resolve, reject) => {
    crypto.scrypt(password, salt, keylen, { N, r, p, maxmem: 128 * 1024 * 1024 }, (err, dk) =>
      err ? reject(err) : resolve(dk),
    );
  });
}

export async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const dk = await scryptAsync(password, salt, SCRYPT.N, SCRYPT.r, SCRYPT.p, SCRYPT.keylen);
  return `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${salt.toString('base64')}$${dk.toString('base64')}`;
}

export async function verifyPassword(password, stored) {
  try {
    const [alg, N, r, p, saltB64, hashB64] = String(stored || '').split('$');
    if (alg !== 'scrypt') return false;
    const salt = Buffer.from(saltB64, 'base64');
    const expected = Buffer.from(hashB64, 'base64');
    const dk = await scryptAsync(password, salt, Number(N), Number(r), Number(p), expected.length);
    return dk.length === expected.length && crypto.timingSafeEqual(dk, expected);
  } catch {
    return false;
  }
}

export function parseCookies(req) {
  const header = req.headers.cookie || '';
  const out = {};
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

export function cookieHeader(token, { secure, maxAgeSec = SESSION_TTL_MS / 1000 }) {
  const bits = [`${COOKIE}=${token}`, 'Path=/', 'HttpOnly', 'SameSite=Lax', `Max-Age=${maxAgeSec}`];
  if (secure) bits.push('Secure');
  return bits.join('; ');
}

export function clearCookieHeader({ secure }) {
  const bits = [`${COOKIE}=`, 'Path=/', 'HttpOnly', 'SameSite=Lax', 'Max-Age=0'];
  if (secure) bits.push('Secure');
  return bits.join('; ');
}

export function createSession(db, userId, ua = '') {
  const token = crypto.randomBytes(32).toString('base64url');
  const csrf = crypto.randomBytes(24).toString('base64url');
  const t = now();
  run(
    db,
    'INSERT INTO sessions (token_hash, user_id, csrf, created_at, expires_at, ua) VALUES (?,?,?,?,?,?)',
    sha256(token),
    userId,
    csrf,
    t,
    t + SESSION_TTL_MS,
    String(ua).slice(0, 200),
  );
  return { token, csrf };
}

export function destroySession(db, token) {
  if (!token) return;
  run(db, 'DELETE FROM sessions WHERE token_hash = ?', sha256(token));
}

export function sessionFromRequest(db, req) {
  const token = parseCookies(req)[COOKIE];
  if (!token || token.length > 200) return null;
  const row = one(
    db,
    `SELECT s.csrf, s.expires_at, u.id, u.username, u.email, u.avatar, u.bio
       FROM sessions s JOIN users u ON u.id = s.user_id
      WHERE s.token_hash = ?`,
    sha256(token),
  );
  if (!row) return null;
  if (row.expires_at < now()) {
    destroySession(db, token);
    return null;
  }
  if (now() - (one(db, 'SELECT last_seen FROM users WHERE id = ?', row.id)?.last_seen || 0) > 60_000) {
    run(db, 'UPDATE users SET last_seen = ? WHERE id = ?', now(), row.id);
  }
  return {
    token,
    csrf: row.csrf,
    user: { id: row.id, username: row.username, email: row.email, avatar: row.avatar, bio: row.bio },
  };
}
