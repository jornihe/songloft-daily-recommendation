import assert from 'node:assert/strict';
import test from 'node:test';
import { readSessionCookies, verifiedAudio } from '../src/netease.mjs';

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
