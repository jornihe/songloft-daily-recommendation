import assert from 'node:assert/strict';
import test from 'node:test';
import { audioUrls, accountPlaylists, personalRadio, playlistTracks, readSessionCookies, searchArtistPortrait, searchSongs, verifiedAudio } from '../src/netease.mjs';
import { voiceSongMatches } from '../src/voice-search.mjs';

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

test('artist portraits use the exact artist result and reject ambiguous names', async t => {
  t.mock.method(globalThis, 'fetch', async () => Response.json({
    code: 200, result: { artists: [
      { name: '李宗盛演唱会', picUrl: 'https://p1.music.126.net/other.jpg' },
      { name: '李宗盛', picUrl: 'http://p1.music.126.net/artist.jpg' },
      { name: '同名歌手', picUrl: 'https://p1.music.126.net/a.jpg' },
      { name: '同名歌手', picUrl: 'https://p1.music.126.net/b.jpg' },
    ] },
  }));
  const session = { deviceId: 'test', cookies: {} };
  assert.equal(await searchArtistPortrait('李宗盛', session), 'https://p1.music.126.net/artist.jpg');
  assert.equal(await searchArtistPortrait('同名歌手', session), '');
  assert.equal(await searchArtistPortrait('未收录', session), '');
});

test('audio selection keeps the best full stream returned for each track', async t => {
  const row = (id, level, br, type) => ({
    id, code: 200, url: `https://m1.music.126.net/${id}.${type}`, level, br, type,
  });
  const fetch = t.mock.method(globalThis, 'fetch', async url => {
    assert.match(url, /\/player\/url\/v1$/);
    return Response.json({ code: 200, data: fetch.mock.callCount() === 1 ? [
      row(1, 'jymaster', 2800000, 'flac'),
      row(2, 'lossless', 970000, 'flac'),
      { ...row(3, 'hires', 1800000, 'flac'), freeTrialInfo: { end: 30 } },
    ] : [
      row(1, 'standard', 128000, 'mp3'),
      row(2, 'hires', 1600000, 'flac'),
      row(3, 'exhigh', 320000, 'mp3'),
    ] });
  });
  const streams = await audioUrls([1, 2, 3], { deviceId: 'test', cookies: { MUSIC_U: 'authorized' } });
  assert.deepEqual([...streams.values()].map(({ level, bitrate, format }) => [level, bitrate, format]), [
    ['jymaster', 2800000, 'flac'],
    ['hires', 1600000, 'flac'],
    ['exhigh', 320000, 'mp3'],
  ]);
  assert.equal(fetch.mock.callCount(), 3);
});

test('voice search rejects unrelated covers and ranks exact songs before concert versions', () => {
  const tracks = [
    { id: 1, title: '恰似你的温柔', artist: '其他歌手' },
    { id: 2, title: '恰似你的温柔（Live）', artist: '蔡琴' },
    { id: 3, title: '恰似你的温柔', artist: '蔡琴' },
    { id: 4, title: '你的眼神', artist: '蔡琴 & 其他歌手' },
  ];
  const ids = (...args) => voiceSongMatches(tracks, ...args).map(song => song.id);
  assert.deepEqual(ids('恰似你的温柔', { title: '恰似你的温柔', artist: '蔡琴' }), [3, 2]);
  assert.deepEqual(ids('蔡琴的恰似你的温柔'), [3, 2]);
  assert.deepEqual(ids('你的眼神 蔡琴'), [4]);
  assert.deepEqual(ids('你的温柔', { title: '你的温柔', artist: '蔡琴' }), []);
});

test('account playlists distinguish created lists from subscriptions and preserve playlist track order', async t => {
  t.mock.method(globalThis, 'fetch', async url => {
    if (url.endsWith('/nuser/account/get')) return Response.json({ code: 200, profile: { userId: 42 } });
    if (url.endsWith('/user/playlist')) return Response.json({ code: 200, playlist: [
      { id: 15, name: '我喜欢的音乐', trackCount: 2, creator: { userId: 42 } },
      { id: 16, name: '订阅歌单', trackCount: 10, creator: { userId: 9 }, subscribed: true },
      { id: 17, name: '旧版订阅歌单', trackCount: 12, userId: 21 },
      { id: 18, name: '未订阅歌单', trackCount: 4, userId: 21, subscribed: false },
    ] });
    if (url.endsWith('/playlist/detail')) return Response.json({ code: 200, playlist: {
      trackIds: [{ id: 2 }, { id: 1 }], tracks: [{ id: 1, name: '后一首' }],
    } });
    if (url.endsWith('/song/detail')) return Response.json({ code: 200, songs: [{ id: 2, name: '第一首' }] });
    if (url.endsWith('/radio/get')) return Response.json({ code: 200, data: [
      { id: 8, name: '漫游', artists: [{ name: '音乐人' }], album: { name: '专辑' }, duration: 180000 },
    ] });
    throw new Error(url);
  });
  const session = { deviceId: 'test', cookies: { MUSIC_U: 'authorized' } };
  assert.deepEqual((await accountPlaylists(session)).map(list => [list.id, list.kind]), [[15, 'own'], [16, 'favorites'], [17, 'favorites']]);
  assert.deepEqual((await playlistTracks(15, session)).map(song => song.id), [2, 1]);
  const tracks = await personalRadio(session);
  assert.deepEqual(tracks.map(song => [song.title, song.artist, song.duration]), [['漫游', '音乐人', 180]]);
});
