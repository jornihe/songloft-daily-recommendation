import { Converter } from 'opencc-js/t2cn';

const toSimplified = Converter({ from: 'tw', to: 'cn' });
const bobbyChenNames = new Set(['陈升', '陈昇', '陳升', '陳昇', 'bobby chen']);
const knownArtists = new Map([
  ['song dongye', '宋冬野'],
  ['dongye song', '宋冬野'],
  ['zhang wei wei', '张玮玮'],
  ['deanie ip', '叶德娴'],
  ['jonathan lee', '李宗盛'],
  ['lo ta-you', '罗大佑'],
]);
const joinedCredits = new Map([
  ['张玮玮和郭龙', ['张玮玮', '郭龙']],
]);

export function artistNameKey(name) {
  if (typeof name !== 'string') return '';
  const key = name.normalize('NFKC').trim().toLowerCase().replace(/\s+/g, ' ');
  return bobbyChenNames.has(key) ? 'bobby chen' : knownArtists.get(key) ?? toSimplified(key);
}

function splitArtistCredit(name) {
  const explicit = joinedCredits.get(artistNameKey(name));
  return explicit ?? name.split(/\s*[&＆、]\s*|\s+(?:feat(?:uring)?|ft)\.?\s+/i)
    .map(part => part.trim()).filter(Boolean);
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
  const byRelease = new Map();
  const extra = [];
  const titles = new Set();
  for (const song of librarySongs) {
    if (!song.title || !song.album) continue;
    const release = albumKey(song.album);
    const key = JSON.stringify([titleKey(song.title), release]);
    if (titles.has(key)) continue;
    titles.add(key);
    if (byRelease.has(release)) extra.push(song);
    else byRelease.set(release, song);
    if (byRelease.size === 3) break;
  }
  return [...byRelease.values(), ...extra].slice(0, 3);
}

function titleKey(title) {
  return artistNameKey(title).replace(/[^\p{L}\p{N}]+/gu, '');
}

function albumKey(album) {
  const label = artistNameKey(album).replace(/\s*\((?:部分曲目|台湾百佳唱片\s*\d+)\)$/, '');
  return titleKey(label.replace(/\s+[–—-]\s+(?:ep|single)$/, ''));
}

export function recordingMatches(song, title, album) {
  const expectedAlbum = albumKey(song.album);
  return Boolean(expectedAlbum && expectedAlbum === albumKey(album) &&
    titleKey(song.title) === titleKey(title));
}

export function uniqueArtist(artists) {
  const identities = new Map(artists.filter(artist => Number.isSafeInteger(artist?.id) && artist.id > 0)
    .map(artist => [artist.id, artist]));
  return identities.size === 1 ? identities.values().next().value : undefined;
}
