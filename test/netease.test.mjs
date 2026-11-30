import assert from 'node:assert/strict';
import test from 'node:test';
import { readSessionCookies, searchSongs, verifiedAudio } from '../src/netease.mjs';

test('save only the recognized session cookies and respect revocation', () => {
  const headers = new Headers();
  headers.append('Set-Cookie', 'MUSIC_U=session; Secure; HttpOnly');
  headers.append('Set-Cookie', 'other=discard; Path=/');
  headers.append('Set-Cookie', '__csrf=new; Expires=Wed, 01 Jan 2031 00:00:00 GMT');
  headers.append('Set-Cookie', 'NMTID=gone; Max-Age=0');
  assert.deepEqual(readSessionCookies(headers, { NMTID: 'old' }), { MUSIC_U: 'session', __csrf: 'new' });
});

test('personal recommendations only schedule full-length entitled CDN streams', () => {
  const records = [
    { id: 1, code: 200, url: 'http://m1.music.126.net/song.mp3', freeTrialInfo: null, expi: 60 },
    { id: 2, code: 200, url: 'https://m1.music.126.net/sample.mp3', freeTrialInfo: { end: 30 } },
    { id: 3, code: 403, url: null },
    { id: 4, code: 200, url: 'https://music.126.net.example.org/song.mp3' },
    { id: 5, code: 200, url: 'https://m1.music.126.net/unrequested.mp3' },
  ];
  assert.deepEqual([...verifiedAudio(records, [1, 2, 3, 4], 1000)], [[1, {
    url: 'https://m1.music.126.net/song.mp3', until: 41000,
  }]]);
});

test('search uses the logged-in session and normalizes song metadata', async t => {
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, 'https://interfacepc.music.163.com/eapi/cloudsearch/pc');
    assert.match(options.headers.Cookie, /(?:^|; )MUSIC_U=authorized(?:; |$)/);
    return Response.json({ code: 200, result: { songs: [
      { id: 12, name: '南风', ar: [{ name: '陈升' }], al: { name: '夏' }, dt: 367000, fee: 1 },
      { id: 0, name: '无效歌曲' },
    ] } });
  });
  const songs = await searchSongs('南风 陈升', { deviceId: 'test', cookies: { MUSIC_U: 'authorized' } });
  assert.deepEqual(songs, [
    { id: 12, title: '南风', artist: '陈升', album: '夏', duration: 367, cover: '', vip: true },
  ]);
});
