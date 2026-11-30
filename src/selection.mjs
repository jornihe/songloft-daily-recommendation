const DAY = 86_400_000;
export const REFRESH_OFFSET = 2 * 60 * 60 * 1000;
export const PLAYLIST_NAME = '每日推荐';
export const PLAY_PHRASE = '放歌';
export const SIZE = 30;

// 06:00 in China Standard Time is 22:00 UTC on the preceding date.
export function recommendationDay(now) {
  return new Date(now + REFRESH_OFFSET).toISOString().slice(0, 10);
}

export function isDailyCommand(query) {
  if (typeof query !== 'string') return false;
  return query.normalize('NFKC').trim()
    .replace(/^小爱同学[\s，,：:、。！!？?]*/, '')
    .replace(/[\s，,。！!？?]+$/, '') === PLAY_PHRASE;
}

function canonical(text) {
  return (text || '').normalize('NFKC').trim().toLowerCase()
    .replace(/[陳陈][昇升]/g, '陈升')
    .replace(/\s+/g, '');
}

function randomFor(day) {
  let seed = 2166136261;
  for (const character of day) {
    seed = Math.imul(seed ^ character.charCodeAt(0), 16777619) >>> 0;
  }
  return () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return (seed + 1) / 4294967297;
  };
}

export function chooseSongs(songs, favorites, history, recentlyRecommended, day, now, size = SIZE) {
  const random = randomFor(day);
  const recent = new Set(recentlyRecommended);
  const artistPlays = new Map();
  const candidates = songs.filter(song => song.type === 'local' && song.id && song.title);
  for (const song of candidates) {
    const key = canonical(song.artist);
    if (!key) continue;
    const activity = history[song.id];
    const finishes = activity && now - activity.at < 90 * DAY ? activity.finished : 0;
    const points = Math.min(finishes, 4) + Number(favorites.has(song.id));
    if (points > 0) artistPlays.set(key, (artistPlays.get(key) || 0) + points);
  }

  const ranked = candidates.sort((a, b) => a.id - b.id).map(song => {
    const artist = canonical(song.artist);
    const album = canonical(song.album).replace(/(?:cd|disc)\d+$/, '');
    const activity = history[song.id];
    const elapsed = activity ? now - activity.at : Infinity;
    let weight = 1 + Math.min((artistPlays.get(artist) || 0) * 0.16, 2);
    if (favorites.has(song.id)) weight += 2;
    if (!activity) weight += 0.4;
    if (elapsed < 3 * DAY) weight *= 0.3;
    if (recent.has(song.id)) weight *= 0.12;
    if (elapsed < 30 * DAY && activity?.skipped) weight /= 1 + Math.min(activity.skipped, 5);
    return {
      id: song.id,
      titleKey: [artist, canonical(song.title)].join('\u001f'),
      albumKey: album ? [artist, album].join('\u001f') : '',
      priority: -Math.log(random()) / weight,
    };
  }).sort((a, b) => a.priority - b.priority);

  const selected = [];
  const titles = new Set();
  const albums = new Map();
  for (const albumLimit of [2, Infinity]) {
    for (const candidate of ranked) {
      if (selected.length >= size) return selected;
      if (titles.has(candidate.titleKey)) continue;
      const albumCount = albums.get(candidate.albumKey) || 0;
      if (candidate.albumKey && albumCount >= albumLimit) continue;
      selected.push(candidate.id);
      titles.add(candidate.titleKey);
      if (candidate.albumKey) albums.set(candidate.albumKey, albumCount + 1);
    }
  }
  return selected;
}
