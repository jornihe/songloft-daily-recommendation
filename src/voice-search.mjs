function normalizedText(value) {
  return typeof value === 'string'
    ? value.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '')
    : '';
}

function audioTitle(title) {
  return title.normalize('NFKC').replace(/\s*[(【[]\s*(?:live|现场(?:版)?|演唱会|remastered?|重制版)[^)\]】]*[)\]】]\s*$/iu, '');
}

function matchRank(track, query, requestedArtist) {
  const artists = [track.artist, ...track.artist.split(' & ')].map(normalizedText).filter(Boolean);
  if (requestedArtist && !artists.includes(requestedArtist)) return 0;
  const full = normalizedText(track.title);
  const base = normalizedText(audioTitle(track.title));
  const matches = title => query === title || (!requestedArtist && artists.some(artist =>
    query === artist + title || query === title + artist || query === artist + '的' + title,
  ));
  if (matches(full)) return 2;
  return base !== full && matches(base) ? 1 : 0;
}

export function voiceSongMatches(tracks, keyword, hint) {
  const title = normalizedText(hint?.title) || normalizedText(keyword);
  const artist = normalizedText(hint?.artist);
  if (!title) return [];
  const scores = tracks.map(track => ({ track, score: matchRank(track, title, artist) }));
  scores.sort((left, right) => right.score - left.score);
  const ids = new Set();
  return scores.filter(({ track, score }) => {
    if (!score || ids.has(track.id)) return false;
    ids.add(track.id);
    return true;
  }).slice(0, 5).map(({ track }) => track);
}
