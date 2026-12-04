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
  ['chyi yu', '齐豫'],
  ['new formosa entertainment troup', '新宝岛康乐队'],
  ['new formosa entertainment troupe', '新宝岛康乐队'],
  ['yisa yu', '郁可唯'],
  ['zuoxiao zuzhou', '左小祖咒'],
  ['ayugo huang', '黄连煜'],
  ['黄连熤', '黄连煜'],
  ['黃連熤', '黄连煜'],
  ['ryuichi sakamoto', '坂本龙一'],
  ['ryūichi sakamoto', '坂本龙一'],
  ['sakamoto ryuichi', '坂本龙一'],
  ['sakamoto ryūichi', '坂本龙一'],
]);
const joinedCredits = new Map([
  ['张玮玮和郭龙', ['张玮玮', '郭龙']],
]);

function soloNameKey(name) {
  const key = name.normalize('NFKC').trim().toLowerCase().replace(/\s+/g, ' ');
  return bobbyChenNames.has(key) ? 'bobby chen' : knownArtists.get(key) ?? toSimplified(key);
}

/** Alternate search terms from a bilingual credit; recordings still have to match. */
export function bilingualArtistNames(name) {
  const match = name.normalize('NFKC').trim().match(
    /^([\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}々・·\s]+?)\s*\(([\p{Script=Latin}\p{Mark}.'’ -]+)\)$/u,
  );
  if (!match) return [];
  const native = match[1].trim();
  const romanized = match[2].trim();
  if (!native || !/\p{Script=Latin}.*\s+.*\p{Script=Latin}/u.test(romanized) ||
      /\b(?:feat|ft|featuring|and|with|vs|live|remix|version|tribute|cover|edit|mix|x)\b/i.test(romanized)) return [];
  return [native, romanized];
}

export function artistNameKey(name) {
  if (typeof name !== 'string') return '';
  const [native, romanized] = bilingualArtistNames(name);
  if (native && soloNameKey(native) === soloNameKey(romanized)) return soloNameKey(native);
  return soloNameKey(name);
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
  return artistNameKey(title)
    .replace(/\s*\(from\s+["'“‘][^()]+["'”’]\)$/, '')
    .replace(/[^\p{L}\p{N}]+/gu, '');
}

function albumKey(album) {
  const label = artistNameKey(album)
    .replace(/\s*\((?:部分曲目|台湾百佳唱片\s*\d+|\d+\s*年(?:精装)?(?:绝选|精选)|电影原声(?:带)?|电影配乐|original motion picture soundtrack)\)$/, '');
  return titleKey(label.replace(/\s+[–—-]\s+(?:ep|single)$/, ''));
}

function releaseSubtitle(album) {
  return String(album ?? '').normalize('NFKC').split(/\s*:\s*|\s+[–—-]\s+/).at(-1);
}

function releaseWithExpandedCredit(short, expanded) {
  const label = String(short ?? '').normalize('NFKC').match(/^([^()]+?)\s+([^()]+)$/);
  const full = String(expanded ?? '').normalize('NFKC').match(/^([^()]+)\(([^()]+)\)$/);
  if (!label || !full || titleKey(label[1]) !== titleKey(full[1])) return false;
  const subtitle = titleKey(label[2]);
  return subtitle.length >= 6 && titleKey(full[2]).endsWith(subtitle) &&
    !/\b(?:live|remix)\b|现场|現場|混音/i.test(full[2]);
}

export function recordingMatches(song, title, album, artist, duration) {
  const expectedAlbum = albumKey(song.album);
  if (!expectedAlbum || !titlesMatch(song.title, title)) return false;
  const actualAlbum = albumKey(album);
  if (
    actualAlbum === expectedAlbum ||
    (expectedAlbum.length >= 4 && expectedAlbum === albumKey(releaseSubtitle(album))) ||
    (actualAlbum.length >= 4 && actualAlbum === albumKey(releaseSubtitle(song.album)))
  ) return true;
  if (durationsMatch(song.duration, duration) &&
      (releaseWithExpandedCredit(song.album, album) || releaseWithExpandedCredit(album, song.album))) return true;

  const credited = splitArtistCredit(song.artist || '').map(artistNameKey);
  const issued = new Set(splitArtistCredit(artist || '').map(artistNameKey));
  return credited.length >= 2 && credited.every(key => issued.has(key)) &&
    durationsMatch(song.duration, duration);
}

export function titlesMatch(a, b) {
  const key = titleKey(a);
  return Boolean(key && key === titleKey(b));
}

export function durationsMatch(a, b) {
  return a >= 30 && b >= 30 && Math.abs(a - b) <= 3;
}

export function artistFromMultipleRecordings(matches) {
  const evidence = new Map();
  for (const { artist, title } of matches) {
    if (!Number.isSafeInteger(artist?.id) || artist.id <= 0) continue;
    const entry = evidence.get(artist.id) ?? { artist, titles: new Set() };
    entry.titles.add(titleKey(title));
    evidence.set(artist.id, entry);
  }
  return uniqueArtist([...evidence.values()].filter(entry => entry.titles.size >= 2).map(entry => entry.artist));
}

export function uniqueArtist(artists) {
  const identities = new Map(artists.filter(artist => Number.isSafeInteger(artist?.id) && artist.id > 0)
    .map(artist => [artist.id, artist]));
  return identities.size === 1 ? identities.values().next().value : undefined;
}
