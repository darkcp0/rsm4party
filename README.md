# RSM4PARTY

A watch-party platform that runs for real: accounts, rooms with codes, live chat, voice and video,
and playback that stays in sync. No mock data, no simulated sync, no fake "connected" badges.

Built as one Node process with SQLite. No framework, no build step, no external services.

---

## What actually works

Verified by the automated tests in `test/` (see "Tests" below), not by looking at the pages.

| Area | Status |
| --- | --- |
| Registration, login, logout, sessions (scrypt, httpOnly cookie, CSRF) | Working |
| Public and private rooms, unique 7-character codes, invite links | Working |
| Private rooms: join request, host approve/reject, kick, lock, moderator role | Working |
| Real-time chat: instant delivery, history, replies, emoji reactions, delete, typing, read receipts, image/GIF links | Working |
| Synchronized playback: YouTube (IFrame API), Vimeo (postMessage API), direct video and audio files | Working |
| Server-authoritative clock: play, pause, seek, late-join catch-up, drift correction, host-only control | Working |
| Voice chat, camera, screen share (WebRTC mesh, signalling over the room socket) | Working |
| Profiles, avatars, bios, favorites, watch history | Working |
| Friends: search, request, accept, remove, online status | Working |
| Room discovery: search, category filter, sort by trending / activity / newest / seats | Working |
| Browser extension for Netflix, Disney+ and any HTML5 player (Manifest V3) | Built; content script verified in Chrome, live-site run not verified |
| Manual start countdown for services with no playback API | Working (labelled as manual) |

## What is deliberately not there

These are absent rather than faked:

- **In-page playback control for Netflix, Disney+, Prime Video, Max, Hulu, Apple TV+, Twitch, Spotify, Google Drive.**
  None of them expose a public playback API. The platform pages say so on each card, and offer the extension
  (Netflix, Disney+) or a synchronized countdown instead.
- **OAuth "Connect account" buttons.** No OAuth application is registered for this deployment, so a connect button
  would be a lie. `POST /api/platforms/:key/connect` answers `409` with the reason instead.
- **Private messaging between users.** There is no DM channel. Invitations travel as room codes and links.
- **GIF search.** GIFs and images work by pasting a direct link; a search provider would need an API key that is not configured.
- **Email, push notifications, password reset.** No mail provider is configured.

## Run it

```bash
npm install
npm start            # http://localhost:8787
```

Requires Node 22.5 or newer (it uses the built-in `node:sqlite`).

Environment variables:

| Variable | Default | Meaning |
| --- | --- | --- |
| `PORT` | `8787` | HTTP port |
| `DATA_DIR` | `./data` | Where `rsm4party.db` lives |
| `SECURE_COOKIES` | off | Set to `1` behind HTTPS |
| `TRUST_PROXY` | on | Use `X-Forwarded-For` / `X-Forwarded-Proto` |

## Tests

```bash
npm test                       # 34 checks: HTTP + WebSocket against a real server process
node test/browser.mjs          # 14 checks: two real Chrome sessions, real <video>, chat, sync, WebRTC
node test/content-script.mjs   # 6 checks: extension content script against a real video element
```

`test/browser.mjs` also writes screenshots to `/downloads/shots`.

Latest run: `npm test` 34/34, `test/browser.mjs` 14/14, `test/content-script.mjs` 6/6.

## How the sync works

1. The server owns playback state: `{ kind, source, playing, position, rate, updated_at }`.
2. Only the host (or a moderator) may change it. The server rejects anything else with `not_controller`.
3. Clients estimate the server clock with ping/pong (median of the last five round trips).
4. The position everyone should be at is `position + (serverNow - updated_at) * rate`.
5. Each client corrects when it drifts more than ~0.8s (1.2s on YouTube), and every 4 seconds the server
   rebroadcasts state while playing.
6. A late joiner gets the current state on connect and lands at the right second.

The browser extension uses the same channel: the host's extension reports the real position of the video element
in the host's own tab, the server treats it as authoritative, and every other extension applies it.

## Layout

```
server.js              HTTP server, static files with range support, WebSocket upgrade
src/db.js              schema and queries (node:sqlite)
src/auth.js            scrypt passwords, sessions, cookies
src/api.js             REST API (auth, rooms, chat, friends, platforms, devices)
src/realtime.js        room hub: presence, chat, sync, WebRTC signalling, voice state
src/platforms.js       honest capability registry for each streaming service
public/                pages (vanilla JS, no build step)
extension/             Manifest V3 extension: background worker, content script, popup
test/                  e2e (HTTP+WS), browser (Chrome), content script
```

## Security notes

- Passwords: scrypt (N=16384, r=8, p=1) with a per-user salt.
- Sessions: 32-byte random token, stored hashed, httpOnly + SameSite=Lax cookie, 30 days.
- Every mutating API call needs the session's CSRF token and a same-origin `Origin`.
- Rate limits on register, login, room creation, search and chat.
- All user text is rendered with `textContent`; the CSP blocks inline and third-party scripts except the
  YouTube IFrame API, which is required for playback.
- WebSocket upgrades authenticate before the handshake completes; non-members are rejected with 403.
- No passwords for streaming services are ever requested or stored.

## Deployment

See `DEPLOY.md`. Short version: it needs a host that runs a Node process with WebSockets and a persistent
database. Render's free web service is the only no-card option that runs this code as-is, and its disk is
ephemeral, so read the caveats before pointing people at it.
