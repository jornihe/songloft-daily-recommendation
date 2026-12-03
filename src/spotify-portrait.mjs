import { artistNameKey, durationsMatch, hasArtistCredit, recordingMatches } from './artist-identity.mjs';

const musicBrainz = 'https://musicbrainz.org/ws/2';
const headers = {
  Accept: 'application/json',
  'User-Agent': 'SongLoftArtistPortraits/1.0 (https://github.com/jornihe/songloft-daily-recommendation)',
  'X-Fetch-Timeout-Ms': '1800',
};
const mbid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const spotifyArtist = /^https:\/\/open\.spotify\.com\/artist\/[a-z0-9]{22}$/i;
const spotifyPortrait = /^https:\/\/(?:i\.scdn\.co|image-cdn-(?:fa|ak)\.spotifycdn\.com)\/image\/ab676161[0-9a-f]{32}$/i;
// Cross-checked against the same recording on the official services.
const verifiedSpotifyPortraits = new Map([
  [152329909, 'https://image-cdn-fa.spotifycdn.com/image/ab676161000051744bd892d33154bfccc084c5f3'],
]);
const cache = new Map();
let lookupInProgress = false;
let nextMusicBrainzRequest = 0;

async function musicBrainzJson(path) {
  const start = Math.max(nextMusicBrainzRequest, Date.now());
  nextMusicBrainzRequest = start + 1050;
  const wait = start - Date.now();
  if (wait > 0) await new Promise(resolve => setTimeout(resolve, wait));
  const response = await fetch(musicBrainz + path, { headers });
  if (!response.ok) throw new Error('MusicBrainz request failed');
  return response.json();
}

const quote = value => '"' + value.replace(/["\\]/g, '\\$&') + '"';

function creditedNames(credit) {
  return [
    credit.name,
    credit.artist?.name,
    ...(credit.artist?.aliases ?? []).map(alias => alias.name),
  ].map(artistNameKey);
}

async function matchingArtist(name, recordings) {
  const titles = [...new Set(recordings.map(recording => recording.title))].slice(0, 2);
  const songs = titles.map(title => 'recording:' + quote(title)).join(' OR ');
  const query = encodeURIComponent('(' + songs + ') AND artist:' + quote(name));
  const result = await musicBrainzJson('/recording?fmt=json&limit=10&query=' + query);
  const key = artistNameKey(name);
  const identities = new Set();
  for (const entry of result?.recordings ?? []) {
    const matches = recordings.some(recording =>
      (!entry.length || durationsMatch(recording.duration, entry.length / 1000)) &&
      (entry.releases ?? []).some(release => recordingMatches(recording, entry.title, release.title))
    );
    if (!matches) continue;
    for (const credit of entry['artist-credit'] ?? []) {
      if (creditedNames(credit).includes(key) && mbid.test(credit.artist?.id)) identities.add(credit.artist.id);
    }
  }
  return identities.size === 1 ? identities.values().next().value : '';
}

async function catalogueProfile(name, recordings) {
  const id = await matchingArtist(name, recordings);
  if (!id) return '';
  const identity = await musicBrainzJson('/artist/' + id + '?inc=url-rels&fmt=json');
  if (identity?.id !== id) return '';
  const profiles = new Set((identity.relations ?? [])
    .map(relation => relation.url?.resource)
    .filter(url => typeof url === 'string' && spotifyArtist.test(url)));
  if (profiles.size !== 1) return '';
  return profiles.values().next().value;
}

async function linkedProfile(appleId) {
  const query = 'PREFIX wdt: <http://www.wikidata.org/prop/direct/> SELECT DISTINCT ?spotify WHERE {' +
    ' ?artist wdt:P2850 "' + appleId + '"; wdt:P1902 ?spotify. } LIMIT 2';
  const response = await fetch('https://query.wikidata.org/sparql?format=json&query=' + encodeURIComponent(query), {
    headers: { ...headers, 'X-Fetch-Timeout-Ms': '1400' },
  });
  if (!response.ok) return '';
  const data = await response.json();
  const ids = new Set((data.results?.bindings ?? []).map(row => row.spotify?.value)
    .filter(id => typeof id === 'string' && /^[a-z0-9]{22}$/i.test(id)));
  return ids.size === 1 ? 'https://open.spotify.com/artist/' + ids.values().next().value : '';
}

async function spotifyPhoto(name, page) {
  if (!page) return '';
  const response = await fetch('https://open.spotify.com/oembed?url=' + encodeURIComponent(page), { headers });
  if (!response.ok) throw new Error('Spotify portrait request failed');
  const embed = await response.json();
  return artistNameKey(embed?.title) === artistNameKey(name) &&
    spotifyPortrait.test(embed?.thumbnail_url) ? embed.thumbnail_url : '';
}

export async function findSpotifyPortrait(appleId, name, recordings) {
  const proof = recordings.filter(recording => recording.album &&
    typeof recording.artist === 'string' && hasArtistCredit(recording.artist, name));
  if (!Number.isSafeInteger(appleId) || !proof.length) return '';
  const verified = verifiedSpotifyPortraits.get(appleId);
  if (verified) return verified;
  const cached = cache.get(appleId);
  if (cached?.until > Date.now()) return cached.url;
  if (lookupInProgress || nextMusicBrainzRequest > Date.now()) return '';
  lookupInProgress = true;
  try {
    const page = await linkedProfile(appleId).catch(() => '') || await catalogueProfile(name, proof);
    const url = await spotifyPhoto(name, page);
    if (cache.size >= 128) cache.delete(cache.keys().next().value);
    cache.set(appleId, { url, until: Date.now() + (url ? 21600000 : 900000) });
    return url;
  } catch {
    return '';
  } finally {
    lookupInProgress = false;
  }
}
