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

test('artist portraits use the avatar field rather than artist-page cover art', async t => {
  t.mock.method(globalThis, 'fetch', async () => Response.json({
    code: 200, result: { artists: [
      { id: 9, name: '李宗盛演唱会', img1v1Url: 'https://p1.music.126.net/other.jpg' },
      { id: 11, name: '李宗盛', picUrl: 'https://p1.music.126.net/album.jpg', img1v1Url: 'http://p1.music.126.net/artist.jpg' },
      { id: 12, name: '同名歌手', img1v1Url: 'https://p1.music.126.net/a.jpg' },
      { id: 13, name: '同名歌手', img1v1Url: 'https://p1.music.126.net/b.jpg' },
      { id: 14, name: '只有背景图', picUrl: 'https://p1.music.126.net/album.jpg' },
      { id: 15, name: '默认头像', img1v1Url: 'https://p4.music.126.net/hash/18686200114669622.jpg' },
      { id: 16, name: '曲库未验证', albumSize: 1, img1v1Url: 'https://p4.music.126.net/check.jpg' },
    ] },
  }));
  const session = { deviceId: 'test', cookies: {} };
  assert.equal(await searchArtistPortrait('李宗盛', session), 'https://p1.music.126.net/artist.jpg');
  assert.equal(await searchArtistPortrait('同名歌手', session), '');
  assert.equal(await searchArtistPortrait('只有背景图', session), '');
  assert.equal(await searchArtistPortrait('默认头像', session), '');
  assert.equal(await searchArtistPortrait('曲库未验证', session), '');
  assert.equal(await searchArtistPortrait('未收录', session), '');
});

test('confirmed aliases resolve to the same artist portrait', async t => {
  t.mock.method(globalThis, 'fetch', async () => Response.json({
    code: 200, result: { artists: [
      { id: 5, name: 'Bobby Chen', albumSize: 24, img1v1Url: 'https://p3.music.126.net/chen.jpg' },
    ] },
  }));
  const session = { deviceId: 'test', cookies: {} };
  assert.equal(await searchArtistPortrait('陳昇', session), 'https://p3.music.126.net/chen.jpg');
  assert.equal(await searchArtistPortrait('陈升 & 刘若英', session), 'https://p3.music.126.net/chen.jpg');
  const band = await searchArtistPortrait('痛仰', session);
  assert.match(band, /ArtistPhoto/);
  assert.equal(await searchArtistPortrait('Miserable Faith', session), band);
});

test('Li Zhi profile fallback requires a matching recording', async t => {
  t.mock.method(globalThis, 'fetch', async () => Response.json({ code: 200, result: {} }));
  const session = { deviceId: 'test', cookies: {} };
  const disc = async () => [{ title: '黑色信封', album: '被禁忌的游戏（部分曲目）' }];
  const unrelated = async () => [{ title: '黑色信封', album: '同名演唱人' }];
  assert.match(await searchArtistPortrait('李志', session, disc), /mzstatic\.com/);
  assert.equal(await searchArtistPortrait('李志', session, unrelated), '');
});

test('known songs identify the leading credited artist, even when the search is ambiguous', async t => {
  t.mock.method(globalThis, 'fetch', async url => {
    if (url.endsWith('/cloudsearch/pc')) return Response.json({
      code: 200, result: { artists: [{ id: 20, name: 'Cody Fry' }, { id: 999, name: 'Cody Fry' }] },
    });
    if (url.endsWith('/v3/song/detail')) return Response.json({
      code: 200, songs: [{
        id: 88, name: 'Things You Said',
        ar: [{ id: 20, name: 'Cody Fry' }, { id: 21, name: 'Abby Cates' }],
        al: { picUrl: 'https://p3.music.126.net/album.jpg' },
      }],
    });
    assert.match(url, /\/artist\/head\/info\/get$/);
    return Response.json({ code: 200, data: {
      artist: { avatar: 'http://p4.music.126.net/cody.jpg', cover: 'http://p4.music.126.net/album.jpg' },
    } });
  });
  const session = { deviceId: 'test', cookies: {} };
  const library = async () => [{ sourceId: 88, title: 'Things You Said' }];
  assert.equal(await searchArtistPortrait('Cody Fry', session, library), 'https://p4.music.126.net/cody.jpg');
  assert.equal(await searchArtistPortrait('Cody Fry Ft. Abby Cates', session, library), 'https://p4.music.126.net/cody.jpg');
});

test('a profile avatar is ignored when it is the credited song’s album image', async t => {
  t.mock.method(globalThis, 'fetch', async url => {
    if (url.endsWith('/cloudsearch/pc')) return Response.json({ code: 200, result: {} });
    if (url.endsWith('/v3/song/detail')) return Response.json({ code: 200, songs: [
      { id: 88, ar: [{ id: 20, name: 'Artist' }], al: { picUrl: 'https://p3.music.126.net/hash/album.jpg' } },
    ] });
    return Response.json({ code: 200, data: {
      artist: { avatar: 'http://p4.music.126.net/hash/album.jpg?param=256y256' },
    } });
  });
  const session = { deviceId: 'test', cookies: {} };
  assert.equal(await searchArtistPortrait('Artist', session, async () => [{ sourceId: 88 }]), '');
});

test('a matching song and album cannot supply the portrait of an unrelated performer', async t => {
  let searchCalls = 0;
  t.mock.method(globalThis, 'fetch', async url => {
    if (url.endsWith('/cloudsearch/pc')) {
      searchCalls++;
      return Response.json({ code: 200, result: searchCalls === 1 ? {} : {
        songs: [{ name: '接口测试', ar: [{ id: 8, name: '合辑艺人' }], al: { name: '精选合辑' } }],
      } });
    }
    return Response.json({ code: 200, data: { artist: {
      name: '合辑艺人', avatar: 'https://p4.music.126.net/other.jpg',
    } } });
  });
  const session = { deviceId: 'test', cookies: {} };
  const tracks = async () => [{ title: '接口测试', album: '精选合辑' }];
  assert.equal(await searchArtistPortrait('歌手甲', session, tracks), '');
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
