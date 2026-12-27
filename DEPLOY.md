# Deploying RSM4PARTY

## What the app needs

One always-running Node process (22.5+), WebSocket support on the same port, a writable disk for SQLite
(or Postgres, if you add a driver), and HTTPS in front of it. It cannot run on GitHub Pages, WordPress.com,
Cloudflare Pages or any other static host: those serve files and nothing else.

## The only genuinely free option with no payment card

**Render free web service.** Checked against Render's own documentation on 27 December 2026:

- Free web service, 512 MB, no credit card required: https://render.com/hosting/nodejs
- WebSockets are supported on web services, with no maximum connection duration:
  https://render.com/hosting/nodejs
- Spins down after 15 minutes without inbound traffic; the next visitor waits about a minute for a cold start:
  https://render.com/docs/free
- **The filesystem is ephemeral.** "Any changes to your web service's filesystem (uploaded images, local SQLite
  databases, etc.) are lost every time the service redeploys, restarts, or spins down": https://render.com/docs/free
- Free Render Postgres expires 30 days after creation: https://render.com/docs/free

### What that means for this app

It runs, and rooms and chat work. But with SQLite on the ephemeral disk, **accounts, rooms and messages are lost
every time the service restarts or spins down** — which on the free tier can happen any time. That is fine for
showing the thing to people; it is not fine for real users. Do not hand out the link as a permanent home without
dealing with storage.

Two honest ways forward:

1. **Add Postgres support** (a small change to `src/db.js`: swap `node:sqlite` calls for a `pg` pool) and point it
   at a free Postgres that does not expire. Render's own free Postgres expires after 30 days, so the usual choice
   is Neon's free plan — its current terms need checking before you rely on it, I have not verified them.
2. **Pay for the smallest always-on plan.** Render Starter is $7/month and stops the spin-down; a persistent disk
   or a paid Postgres is billed separately. A small VPS (Hetzner, Racknerd, Contabo, ~$4–6/month) runs this app with
   a real disk and no surprises, but every one of them needs a card.

### Options that do not work without a card

- **Koyeb** free instance: card required with a pre-authorisation hold.
- **Fly.io**: $1 of credit for 7 days without a card, then $5/month of usage with a card.
- **Railway**: trial credit that expires, then a free plan whose card requirement has changed more than once.
- **Northflank**: payment method required at sign-up.

### Cloudflare Workers (free, no card, but a port)

Cloudflare's free plan runs Workers with D1 (SQLite) and Durable Objects, which is a good fit for WebSocket rooms
and needs no card. It is not a drop-in: the server would have to be ported from `node:http` + `ws` + `node:sqlite`
to the Workers runtime. That is a real piece of work, not a config change, so it is not done here.

## Deploy on Render, step by step

1. Push this folder to a Git repository (GitHub, GitLab or Bitbucket).
2. In Render: **New → Web Service**, pick the repository.
3. Runtime **Node**, build command `npm install`, start command `npm start`.
4. Instance type **Free**.
5. Environment: `SECURE_COOKIES=1`, `TRUST_PROXY=1`. Leave `PORT` alone; Render sets it.
6. Deploy, open the `onrender.com` URL, register an account, create a room.
7. Expect the first request after 15 idle minutes to take about a minute while the service wakes.

Health check: `GET /api/health` returns `{ ok: true, users, rooms, liveRooms, wsClients }`.

## Browser extension distribution

The extension in `extension/` is unpacked: users load it with Developer mode in `chrome://extensions`.
Publishing to the Chrome Web Store needs a Google developer account and a one-time registration fee, and a review
that will ask about host permissions — the current manifest requests access to the streaming sites plus
`https://*/*` so it can reach whatever server URL the user types.

## Hosting the extension's server URL over HTTPS

The extension connects with `wss://` when the server URL starts with `https://`. Render provides TLS on
`*.onrender.com` automatically, so no extra certificate work is needed there.
