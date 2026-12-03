import { Converter } from 'opencc-js/t2cn';

const toSimplified = Converter({ from: 'tw', to: 'cn' });
const bobbyChenNames = new Set(['陈升', '陈昇', '陳升', '陳昇', 'bobby chen']);

export function artistNameKey(name) {
  if (typeof name !== 'string') return '';
  const key = name.normalize('NFKC').trim().toLowerCase().replace(/\s+/g, ' ');
  return bobbyChenNames.has(key) ? 'bobby chen' : toSimplified(key);
}

function splitArtistCredit(name) {
  return name.split(/\s*&\s*|\s+(?:feat(?:uring)?|ft)\.?\s+/i).map(part => part.trim()).filter(Boolean);
}

export function artistCreditKey(name) {
  return splitArtistCredit(name).map(artistNameKey).join(' & ');
}

export function hasArtistCredit(credit, name) {
  const key = artistCreditKey(name);
  return artistCreditKey(credit) === key || splitArtistCredit(credit).some(part => artistNameKey(part) === key);
}

export function primaryCredit(name) {
  return splitArtistCredit(name)[0] ?? '';
}

export function recordingSamples(librarySongs) {
  const unique = new Map();
  for (const song of librarySongs) {
    if (!song.title || !song.album) continue;
    const key = JSON.stringify([artistNameKey(song.title), albumKey(song.album)]);
    unique.set(key, song);
    if (unique.size >= 2) break;
  }
  return [...unique.values()];
}

function albumKey(album) {
  return artistNameKey(album).replace(/\s*\((?:部分曲目|台湾百佳唱片\s*\d+)\)$/, '');
}

export function recordingMatches(song, title, album) {
  const expectedAlbum = albumKey(song.album);
  return Boolean(expectedAlbum && expectedAlbum === albumKey(album) &&
    artistNameKey(song.title) === artistNameKey(title));
}

export function uniqueArtist(artists) {
  const identities = new Map(artists.filter(artist => Number.isSafeInteger(artist?.id) && artist.id > 0)
    .map(artist => [artist.id, artist]));
  return identities.size === 1 ? identities.values().next().value : undefined;
}
