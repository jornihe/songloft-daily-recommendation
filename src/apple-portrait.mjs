import {
  artistFromMultipleRecordings, artistNameKey, bilingualArtistNames, durationsMatch, hasArtistCredit, primaryCredit,
  recordingMatches, recordingSamples, titlesMatch, uniqueArtist,
} from './artist-identity.mjs';
import { findSpotifyPortrait } from './spotify-portrait.mjs';

const appleMusic = 'https://music.apple.com';
const publicHeaders = { 'X-Fetch-Timeout-Ms': '2200', Accept: 'application/json' };
const pageOptions = {
  redirect: 'manual',
  headers: { Accept: 'text/html', 'X-Fetch-Timeout-Ms': '3000', 'X-Fetch-No-Redirect': '1' },
};
let regionalStore = '';
const verifiedArtistProfiles = new Map([
  ['坂本龙一', {
    id: 271593168,
    country: 'jp',
    fallback: 'https://is1-ssl.mzstatic.com/image/thumb/Features126/v4/88/6d/18/886d1838-bd6b-78a1-1def-ee2bebd92e27/tns.culwksry.png/400x400bb.jpg',
  }],
]);

async function applePage(path) {
  const canonical = path.match(/^\/([a-z]{2})\/(song|artist)\/(?:[^/?#]+\/)?(\d+)$/i);
  if (!canonical) return '';
  let target = regionalStore ? path.replace(/^\/[a-z]{2}\//, '/' + regionalStore + '/') : path;
  for (let hop = 0; hop < 3; hop++) {
    const response = await fetch(appleMusic + target, pageOptions);
    if (response.ok) return response.text();
    if (response.status < 300 || response.status >= 400) return '';
    const location = (response.headers.get('location') || '').replace(/^https:\/\/music\.apple\.com(?=\/)/i, '');
    const region = location.match(/^\/([a-z]{2})\/?$/i)?.[1];
    if (region) {
      regionalStore = region;
      target = path.replace(/^\/[a-z]{2}\//, '/' + region + '/');
      continue;
    }
    const next = location.match(/^\/[a-z]{2}\/(song|artist)\/(?:[^/?#]+\/)?(\d+)$/i);
    if (next?.[1] !== canonical[2] || next[2] !== canonical[3] || target === location) return '';
    target = location;
  }
  return '';
}

export function applePortraitUrl(html) {
  const tag = html.match(/<meta\s+[^>]*property=["']og:image["'][^>]*>/i)?.[0];
  const value = tag?.match(/\bcontent=["']([^"']+)["']/i)?.[1] ?? '';
  const artwork = value.match(/^(https:\/\/is\d+-ssl\.mzstatic\.com\/image\/thumb\/(?:Features|AMCArtistImages)\d+\/v4\/[\w./%-]+)\/\d+x\d+\w*\.(?:png|jpg)$/i);
  return artwork ? artwork[1] + '/400x400bb.jpg' : '';
}

export async function verifiedApplePortrait(name) {
  const artist = verifiedArtistProfiles.get(artistNameKey(name));
  if (!artist) return '';
  return await artistPhoto(artist).catch(() => '') || artist.fallback;
}

export async function searchApplePortrait(name, librarySongs) {
  const lead = primaryCredit(name);
  const alternate = bilingualArtistNames(lead);
  const candidates = [...new Set([name, lead, ...alternate])];
  const lookups = await Promise.allSettled(recordingSamples(librarySongs).map(async song => {
    const catalogueName = alternate[/\p{Script=Han}/u.test(song.title) ? 0 : 1] ?? name;
    const country = /\p{Script=Han}/u.test(song.title + (alternate.length ? catalogueName : lead)) ? 'tw' : 'us';
    const term = encodeURIComponent(song.title + ' ' + catalogueName);
    const url = `https://itunes.apple.com/search?term=${term}&media=music&entity=song&country=${country}&limit=12`;
    const response = await fetch(url, { headers: publicHeaders });
    if (!response.ok) return [];
    const data = await response.json();
    const tracks = Array.isArray(data?.results) ? data.results : [];
    return tracks.flatMap(track => {
      if (typeof track.artistName !== 'string' || !titlesMatch(song.title, track.trackName)) return [];
      const lead = primaryCredit(track.artistName);
      const direct = candidates.some(credit =>
        artistNameKey(credit) === artistNameKey(track.artistName) ||
        artistNameKey(credit) === artistNameKey(lead));
      const participant = direct || candidates.some(credit => hasArtistCredit(track.artistName, credit)) ||
        (song.artist && hasArtistCredit(song.artist, name) && hasArtistCredit(song.artist, lead));
      if (!participant) return [];
      const duration = track.trackTimeMillis / 1000;
      const exact = recordingMatches(song, track.trackName, track.collectionName, track.artistName, duration);
      return exact || (direct && durationsMatch(song.duration, duration))
        ? [{ track, country, direct, exact, title: song.title }] : [];
    });
  }));
  const matched = fulfilledValues(lookups);
  const exact = matched.filter(item => item.exact);
  const direct = exact.filter(item => item.direct).map(appleArtist);
  if (direct.length) return directArtistPhoto(uniqueArtist(direct), matched, candidates);

  // iTunes Search identifies only the first artist even when artistName lists
  // a duet. Verify the specific co-artist through the recording's public credits.
  const tracks = new Map(exact.filter(({ track }) =>
    Number.isSafeInteger(track.trackId) && track.trackId > 0
  ).map(item => [item.track.trackId, item]));
  const credited = await Promise.allSettled([...tracks.values()].slice(0, 2).map(async ({ track, country }) => {
    const title = encodeURIComponent(track.trackName);
    const page = await applePage(`/${country}/song/${title}/${track.trackId}`);
    return recordingArtistProfiles(page, track, candidates);
  }));
  const artists = fulfilledValues(credited);
  if (artists.length) return artistPhoto(uniqueArtist(artists));
  const creditedName = candidates.find(credit => exact.some(({ track }) => hasArtistCredit(track.artistName, credit)));
  if (creditedName && [...artistNameKey(creditedName)].length >= 3 && regionalStore) {
    const picture = await exactCatalogueArtist(creditedName, regionalStore).catch(() => '');
    if (picture) return picture;
  }
  const verified = artistFromMultipleRecordings(matched.filter(item => item.direct)
    .map(item => ({ artist: appleArtist(item), title: item.title })));
  return directArtistPhoto(verified, matched, candidates);
}

async function exactCatalogueArtist(name, country) {
  const term = encodeURIComponent(name);
  const response = await fetch(
    `https://itunes.apple.com/search?term=${term}&media=music&entity=musicArtist&country=${country}&limit=20`,
    { headers: publicHeaders }
  );
  if (!response.ok) return '';
  const data = await response.json();
  const key = artistNameKey(name);
  const artists = (Array.isArray(data?.results) ? data.results : [])
    .filter(result => result.wrapperType === 'artist' && artistNameKey(result.artistName) === key)
    .map(result => ({ id: result.artistId, country, profile: result.artistLinkUrl }));
  return artistPhoto(uniqueArtist(artists));
}

function appleArtist({ track, country }) {
  return { id: track.artistId, country, profile: track.artistViewUrl };
}

function fulfilledValues(results) {
  return results.flatMap(result => result.status === 'fulfilled' ? result.value : []);
}

function artistProfile(url) {
  const profile = String(url ?? '').split(/[?#]/)[0];
  const path = profile.match(/^https:\/\/music\.apple\.com\/([a-z]{2})\/artist\/(?:[^/?#\s]+\/)?(\d+)$/i);
  return path ? { id: Number(path[2]), country: path[1], profile } : undefined;
}

function recordingArtistProfiles(html, track, candidates) {
  for (const match of html.matchAll(/<script\b[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    let data;
    try { data = JSON.parse(match[1]); } catch { continue; }
    const recording = data?.['@type'] === 'MusicRecording' ? data : data?.audio;
    if (recording?.['@type'] !== 'MusicRecording' ||
      !String(recording.url ?? '').match(new RegExp('^https://music\\.apple\\.com/[a-z]{2}/song/(?:[^/?#]+/)?' + track.trackId + '$', 'i')) ||
      !recordingMatches({ title: track.trackName, album: track.collectionName }, recording.name, recording.inAlbum?.name)) continue;

    const credits = Array.isArray(recording.byArtist) ? recording.byArtist : [recording.byArtist];
    for (const name of candidates) {
      const key = artistNameKey(name);
      const profiles = credits.filter(credit => key && artistNameKey(credit?.name) === key)
        .map(credit => artistProfile(credit.url)).filter(Boolean);
      if (profiles.length) return profiles;
    }
  }
  return [];
}

async function artistPhoto(artist) {
  if (!artist) return '';
  const profile = artistProfile(artist.profile);
  const path = profile?.id === artist.id
    ? profile.profile.slice(appleMusic.length)
    : `/${artist.country}/artist/${artist.id}`;
  return applePortraitUrl(await applePage(path));
}

async function directArtistPhoto(artist, matches, names) {
  if (!artist) return '';
  const photo = await artistPhoto(artist).catch(() => '');
  if (photo) return photo;
  const tracks = matches.filter(item => item.direct && item.track.artistId === artist.id);
  const proof = tracks.map(({ track }) => ({
    title: track.trackName, album: track.collectionName,
    artist: track.artistName, duration: track.trackTimeMillis / 1000,
  }));
  const aliasKeys = new Set(names.map(artistNameKey));
  const canonicalName = tracks.map(({ track }) => primaryCredit(track.artistName))
    .find(credit => aliasKeys.has(artistNameKey(credit)));
  return canonicalName ? findSpotifyPortrait(artist.id, canonicalName, proof) : '';
}
