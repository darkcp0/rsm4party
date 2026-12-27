// Honest capability registry. Every entry states exactly what this deployment can
// and cannot do. Nothing here is presented as working unless the server implements it.
export const PLATFORMS = [
  {
    key: 'youtube',
    name: 'YouTube',
    sync: 'in-page',
    connect: 'not-required',
    blurb: 'Synchronized playback through the official YouTube IFrame Player API.',
    detail:
      'Paste any public YouTube link or video ID. The room keeps one authoritative clock: play, pause and seek from the host apply for every participant, and late joiners land at the right position. No account connection is needed and no password is ever collected.',
  },
  {
    key: 'vimeo',
    name: 'Vimeo',
    sync: 'in-page',
    connect: 'not-required',
    blurb: 'Synchronized playback through the official Vimeo player postMessage API.',
    detail:
      'Paste a public Vimeo link. Play, pause and seek are synchronized the same way as YouTube. No account connection is needed.',
  },
  {
    key: 'file',
    name: 'Your own video',
    sync: 'in-page',
    connect: 'not-required',
    blurb: 'Direct MP4 / WebM / OGG video links, including files hosted by RSM4PARTY.',
    detail:
      'Paste a direct link to a video file. Playback is driven by the browser video element, so synchronization is exact and can be corrected every few seconds.',
  },
  {
    key: 'audio',
    name: 'Music / audio',
    sync: 'in-page',
    connect: 'not-required',
    blurb: 'Direct audio links (MP3, M4A, OGG, WAV) for synchronized listening rooms.',
    detail:
      'Paste a direct link to an audio file. Everyone hears the same position from the same clock. Music rooms work the same way as video rooms, without a picture.',
  },
  {
    key: 'netflix',
    name: 'Netflix',
    sync: 'manual',
    connect: 'unavailable',
    blurb: 'Manual start sync only. Automatic playback sync is not possible in a website.',
    detail:
      'Netflix exposes no public playback API, and its streams are DRM-protected, so no website can read or control them. Teleparty and Rave do it with a browser extension that runs inside the Netflix tab; RSM4PARTY does not ship one. What is real here: a synchronized countdown. The host starts it, everyone opens Netflix on the same title, and everyone presses play on the same signal. The countdown is exact; the playback is manual, and it will drift.',
  },
  {
    key: 'disney',
    name: 'Disney+',
    sync: 'manual',
    connect: 'unavailable',
    blurb: 'Manual start sync only. No public playback API.',
    detail:
      'Disney+ has no public playback API and its content is DRM-protected. A website cannot control it. Use the synchronized countdown, then everyone presses play on their own account.',
  },
  {
    key: 'prime',
    name: 'Amazon Prime Video',
    sync: 'manual',
    connect: 'unavailable',
    blurb: 'Manual start sync only. No public playback API.',
    detail:
      'Prime Video has no public playback API and its content is DRM-protected. Use the synchronized countdown, then everyone presses play on their own account.',
  },
  {
    key: 'max',
    name: 'HBO Max / Max',
    sync: 'manual',
    connect: 'unavailable',
    blurb: 'Manual start sync only. No public playback API.',
    detail:
      'Max has no public playback API and its content is DRM-protected. Use the synchronized countdown, then everyone presses play on their own account.',
  },
  {
    key: 'hulu',
    name: 'Hulu',
    sync: 'manual',
    connect: 'unavailable',
    blurb: 'Manual start sync only. No public playback API.',
    detail:
      'Hulu has no public playback API and its content is DRM-protected. Use the synchronized countdown, then everyone presses play on their own account.',
  },
  {
    key: 'appletv',
    name: 'Apple TV+',
    sync: 'manual',
    connect: 'unavailable',
    blurb: 'Manual start sync only. No public playback API.',
    detail:
      'Apple TV+ has no public playback API and its content is DRM-protected. Use the synchronized countdown, then everyone presses play on their own account.',
  },
  {
    key: 'twitch',
    name: 'Twitch',
    sync: 'manual',
    connect: 'unavailable',
    blurb: 'Manual start sync only. The embed exposes play/pause but no position control.',
    detail:
      'Twitch\'s embed player can be embedded, but it exposes no position control, so drift cannot be corrected and a late joiner cannot be placed at the right point in a live stream. Use the synchronized countdown if you want to start together.',
  },
  {
    key: 'spotify',
    name: 'Spotify',
    sync: 'manual',
    connect: 'unavailable',
    blurb: 'Manual start sync only. Synchronized playback needs the Web Playback SDK and Premium.',
    detail:
      'Controlling Spotify playback requires the Web Playback SDK, a Spotify Premium account and an OAuth application registered for this site. None of that is configured in this deployment, and the embed player cannot be controlled from outside. For music that really stays in sync, use a music room with a direct audio link.',
  },
  {
    key: 'gdrive',
    name: 'Google Drive',
    sync: 'manual',
    connect: 'unavailable',
    blurb: 'No Drive integration configured. Public direct links do play.',
    detail:
      'Reading Drive files needs a Google OAuth client and the Drive API registered for this deployment, which is not configured here. If a file is shared publicly you can still paste its direct download link into a video or music room and it will play and stay in sync.',
  },
];

export const PLATFORM_BY_KEY = Object.fromEntries(PLATFORMS.map((p) => [p.key, p]));

export const ROOM_CATEGORIES = ['movies', 'series', 'music', 'sports', 'other'];

export const PLAYABLE_KINDS = ['youtube', 'vimeo', 'file', 'audio', 'external'];
