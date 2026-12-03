import { artistNameKey, primaryCredit, recordingMatches, recordingSamples, uniqueArtist } from './artist-identity.mjs';

const appleMusic = 'https://music.apple.com';
const publicHeaders = { 'X-Fetch-Timeout-Ms': '2200', Accept: 'text/html, application/json' };

export function applePortraitUrl(html) {
  const tag = html.match(/<meta\s+[^>]*property=["']og:image["'][^>]*>/i)?.[0];
  const value = tag?.match(/\bcontent=["']([^"']+)["']/i)?.[1] ?? '';
  const artwork = value.match(/^(https:\/\/is\d+-ssl\.mzstatic\.com\/image\/thumb\/(?:Features|AMCArtistImages)\d+\/v4\/[\w./%-]+)\/\d+x\d+\w*\.(?:png|jpg)$/i);
  return artwork ? artwork[1] + '/400x400bb.jpg' : '';
}

export async function searchApplePortrait(name, librarySongs) {
  const lead = primaryCredit(name);
  const keys = new Set([artistNameKey(name), artistNameKey(lead)]);
  const lookups = await Promise.allSettled(recordingSamples(librarySongs).map(async song => {
    const country = /\p{Script=Han}/u.test(song.title + lead) ? 'tw' : 'us';
    const term = encodeURIComponent(song.title + ' ' + name);
    const url = `https://itunes.apple.com/search?term=${term}&media=music&entity=song&country=${country}&limit=12`;
    const response = await fetch(url, { headers: publicHeaders });
    if (!response.ok) return [];
    const data = await response.json();
    return (Array.isArray(data?.results) ? data.results : []).filter(track =>
      keys.has(artistNameKey(track.artistName)) && recordingMatches(song, track.trackName, track.collectionName)
    ).map(track => ({ id: track.artistId, country, profile: track.artistViewUrl }));
  }));
  const artist = uniqueArtist(lookups.flatMap(result => result.status === 'fulfilled' ? result.value : []));
  if (!artist) return '';
  const profile = String(artist.profile ?? '').split('?')[0];
  const artistPage = /^https:\/\/music\.apple\.com\/[a-z]{2}\/artist\/[\w%-]+\/\d+$/i.test(profile) &&
    profile.endsWith('/' + artist.id) ? profile : `${appleMusic}/${artist.country}/artist/${artist.id}`;
  const response = await fetch(artistPage, { headers: publicHeaders });
  if (!response.ok || response.url && !response.url.startsWith(appleMusic + '/')) return '';
  return applePortraitUrl(await response.text());
}
