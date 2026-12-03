import assert from 'node:assert/strict';
import test from 'node:test';
import { findSpotifyPortrait } from '../src/spotify-portrait.mjs';

const title = '返程';
const album = '路的尽头';
const artist = '惊蛰乐队';
const recording = { title, album, artist, duration: 240 };
const artistId = '63ac025a-e847-4cfb-badc-3e91417f0854';
const profile = 'https://open.spotify.com/artist/1KkuALrf8T61dUSezl80Y4';
const portrait = 'https://i.scdn.co/image/ab676161000051744bd892d33154bfccc084c5f3';

test('only uses a Spotify portrait linked to a matching recording, release, and artist', async t => {
  let now = 10_000;
  t.mock.method(Date, 'now', () => (now += 2000));
  let release = '路的盡頭 (20年精裝絕選)';
  let thumbnail = portrait;
  const fetch = t.mock.method(globalThis, 'fetch', async url => {
    if (url.startsWith('https://musicbrainz.org/ws/2/recording?')) {
      return Response.json({ recordings: [{
        title: '返程', length: 240_120, releases: [{ title: release }],
        'artist-credit': [{ artist: { id: artistId, name: '驚蟄樂隊' } }],
      }] });
    }
    if (url.startsWith('https://musicbrainz.org/ws/2/artist/' + artistId)) {
      return Response.json({ id: artistId, relations: [{ url: { resource: profile } }] });
    }
    assert.equal(new URL(url).searchParams.get('url'), profile);
    return Response.json({ title: '驚蟄樂隊', thumbnail_url: thumbnail });
  });
  assert.equal(await findSpotifyPortrait(17, artist, [recording]), portrait);
  assert.equal(await findSpotifyPortrait(17, artist, [recording]), portrait);
  assert.equal(fetch.mock.callCount(), 3);

  release = '同名录音精选';
  assert.equal(await findSpotifyPortrait(18, artist, [recording]), '');
  assert.equal(fetch.mock.callCount(), 4);

  release = '路的盡頭';
  thumbnail = portrait.replace('ab676161', 'ab67616d');
  assert.equal(await findSpotifyPortrait(19, artist, [recording]), '');
});
