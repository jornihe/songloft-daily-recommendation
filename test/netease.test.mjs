import assert from 'node:assert/strict';
import test from 'node:test';
import { audioUrls, accountPlaylists, personalRadio, playlistTracks, readSessionCookies, searchArtistPortrait, searchSongs, verifiedAudio } from '../src/netease.mjs';
import { voiceSongMatches } from '../src/voice-search.mjs';
import { applePortraitUrl, searchApplePortrait } from '../src/apple-portrait.mjs';
import { artistCreditKey, primaryCredit, recordingMatches, recordingSamples } from '../src/artist-identity.mjs';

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

const publicSession = { deviceId: 'test', cookies: {} };
const appleArt = 'https://is1-ssl.mzstatic.com/image/thumb/Features126/v4/a/b/c/profile.jpg';
const artistMeta = (url = appleArt + '/1200x630cw.png') => '<meta property="og:image" content="' + url + '">';

test('retains release diversity and recognizes a verified joined credit', () => {
  const tracks = [
    { title: '老宋', album: '雪泥鸿爪' },
    { title: '来去诗', album: '雪泥鸿爪' },
    { title: '安和桥', album: '安和桥北' },
    { title: '郭源潮', album: '郭源潮' },
  ];
  assert.deepEqual(recordingSamples(tracks).map(track => track.title), ['老宋', '安和桥', '郭源潮']);
  assert.equal(primaryCredit('張瑋瑋和郭龍'), '张玮玮');
  assert.equal(artistCreditKey('张玮玮和郭龙'), artistCreditKey('张玮玮＆郭龙'));
  assert.equal(primaryCredit('老王和他的狗'), '老王和他的狗');
  const library = { title: '当爱已成往事', album: '滚石香港黄金十年：李宗盛精选' };
  assert.equal(recordingMatches(library, '當愛已成往事', '滾石香港黃金十年 - 李宗盛精選'), true);
});

test('ignores soundtrack credits without conflating live or remixed recordings', () => {
  const happy = { title: 'Happy', album: 'G I R L' };
  assert.equal(recordingMatches(happy, 'Happy (From “Despicable Me 2”)', 'G I R L'), true);
  assert.equal(recordingMatches(happy, 'Happy (Live)', 'G I R L'), false);
  assert.equal(recordingMatches({ title: '船歌', album: '衣锦还乡（电影原声）' }, '船歌', '衣錦還鄉'), true);
  assert.equal(artistCreditKey('Chyi Yu'), artistCreditKey('齊豫'));
  const score = { title: '无言的山丘', album: '纠缠 无言的山丘音乐原著', duration: 364 };
  assert.equal(recordingMatches(score, '無言的山丘', '糾纏 (陳昇 李正帆 無言的山丘音樂原著)', '黃品源', 364), true);
  assert.equal(recordingMatches(score, '無言的山丘', '糾纏 (現場 無言的山丘音樂原著)', '黃品源', 364), false);
  assert.equal(recordingMatches(score, '無言的山丘', '糾纏 (陳昇 李正帆 無言的山丘音樂原著)', '黃品源', 347), false);
});

test('a duet uses the lead artist’s verified solo releases when the joint release cannot be matched', async t => {
  t.mock.method(globalThis, 'fetch', async url => {
    if (url === 'https://music.apple.com/tw/artist/33') return new Response(artistMeta());
    if (url.startsWith('https://itunes.apple.com/search?')) {
      const term = new URL(url).searchParams.get('term');
      return Response.json({ results: term === '山丘 李宗盛' ? [
        { artistId: 33, artistName: '李宗盛', trackName: '山丘', collectionName: '山丘' },
      ] : [] });
    }
    return Response.json({ code: 200, result: {} });
  });
  const lookups = [];
  const library = async (name, options) => {
    lookups.push([name, options?.preferSolo]);
    return name === '李宗盛'
      ? [{ title: '山丘', album: '山丘' }]
      : [{ title: '当爱已成往事', album: '滚石精选' }];
  };
  assert.equal(await searchArtistPortrait('李宗盛 & 林忆莲', publicSession, library), appleArt + '/400x400bb.jpg');
  assert.deepEqual(lookups, [['李宗盛 & 林忆莲', undefined], ['李宗盛', true]]);
});

test('verified profiles restore Song Dongye and the primary singer of Baiyin Hotel', async t => {
  t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 200 }));
  assert.match(await searchArtistPortrait('宋冬野', publicSession), /mzstatic\.com\/.*c63ea474/);
  const solo = await searchArtistPortrait('张玮玮', publicSession);
  assert.match(solo, /mzstatic\.com\/.*ourxehwp/);
  assert.equal(await searchArtistPortrait('张玮玮和郭龙', publicSession), solo);
});

test('uses the published Zuoxiao Zuzhou portrait for a verified duet recording', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => {
    throw new Error('verified recording already identifies the artist');
  });
  const library = async () => [{ title: '愛情的槍', album: '流浪日記二部曲: 家在北極村', artist: '陳昇 & 左小祖咒' }];
  assert.equal(await searchArtistPortrait('左小祖咒', publicSession, library),
    'https://www.chinesenewart.com/chinese-artists17/zuoxiaozuzhou.jpg');
  assert.equal(fetch.mock.callCount(), 0);
});

test('Apple Music identifies the artist from the title, album, and credit across scripts', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', async url => {
    if (url.startsWith('https://itunes.apple.com/search?')) return Response.json({ results: [
      { artistId: 9, artistName: '李宗盛', trackName: '山丘', collectionName: '同名合輯' },
      { artistId: 10, artistName: '其他歌手', trackName: '山丘', collectionName: '專屬回憶' },
      { artistId: 11, artistName: '李宗盛', trackName: '山丘', collectionName: '專屬回憶',
        artistViewUrl: 'https://music.apple.com/tw/artist/jonathan-lee/11?uo=4' },
    ] });
    assert.equal(url, 'https://music.apple.com/tw/artist/jonathan-lee/11');
    return new Response(artistMeta());
  });
  const library = async () => [{ title: '山丘', album: '专属回忆（部分曲目）' }];
  assert.equal(await searchArtistPortrait('李宗盛', publicSession, library), appleArt + '/400x400bb.jpg');
  assert.equal(fetch.mock.callCount(), 2);
});

test('resolves a secondary artist from the official song page instead of the primary catalogue ID', async t => {
  const officialCredits = [
    { name: '陳昇', url: 'https://music.apple.com/tw/artist/bobby-chen/42053233' },
    { name: '郁可唯', url: 'https://music.apple.com/tw/artist/yu/369227516' },
  ];
  const request = t.mock.method(globalThis, 'fetch', async url => {
    if (url.startsWith('https://itunes.apple.com/search?')) return Response.json({ results: [
      { artistName: '陳昇', artistId: 42053233, trackId: 544656025, trackName: '月兒幾時圓',
        collectionName: '流浪日記二部曲: 家在北極村' },
    ] });
    if (url === 'https://music.apple.com/tw/song/' + encodeURIComponent('月兒幾時圓') + '/544656025') return new Response(
      '<script type="application/ld+json">' + JSON.stringify({
        '@type': 'MusicComposition',
        audio: { '@type': 'MusicRecording', name: '月兒幾時圓',
          url: 'https://music.apple.com/tw/song/recording/544656025',
          inAlbum: { name: '流浪日記二部曲: 家在北極村' }, byArtist: officialCredits },
      }) + '</script>');
    if (url === 'https://music.apple.com/tw/artist/yu/369227516') return new Response(artistMeta());
    return Response.json({ code: 200, result: {} });
  });
  const tracks = async () => [{ title: '月儿几时圆', album: '家在北极村', artist: '陈升 & 郁可唯' }];
  assert.equal(await searchArtistPortrait('郁可唯', publicSession, tracks), appleArt + '/400x400bb.jpg');
  assert.equal(request.mock.callCount(), 3);
  officialCredits.pop();
  assert.equal(await searchArtistPortrait('郁可唯', publicSession, tracks), '');
});

test('uses an alternate catalogue release only when two recordings identify the same artist', async t => {
  t.mock.method(globalThis, 'fetch', async url => {
    if (url.startsWith('https://itunes.apple.com/search?')) return Response.json({ results: [] });
    if (url.endsWith('/cloudsearch/pc')) return Response.json({ code: 200, result: { songs: [
      { name: '爱情的枪', ar: [{ name: '左小祖咒', id: 19 }], al: { name: '庙会之旅Ⅱ' }, dt: 383200 },
      { name: '加格达奇的夜车', ar: [{ name: '左小祖咒', id: 19 }], al: { name: '台北' }, dt: 271900 },
    ] } });
    assert.match(url, /\/artist\/head\/info\/get$/);
    return Response.json({ code: 200, data: { artist: { id: 19, avatar: 'https://p3.music.126.net/person.jpg' } } });
  });
  const titles = [{ title: '爱情的枪', duration: 385.17 }, { title: '加格达奇的夜车', duration: 273.91 }];
  const tracks = titles.map(track => ({ ...track, album: '古早现场拾遗', artist: '陈升 & 左小祖咒' }));
  assert.equal(await searchArtistPortrait('左小祖咒', publicSession, async () => tracks), 'https://p3.music.126.net/person.jpg');
  assert.equal(await searchArtistPortrait('左小祖咒', publicSession, async () => [tracks[0]]), '');
  assert.equal(await searchArtistPortrait('左小祖咒', publicSession, async () =>
    [tracks[0], { ...tracks[1], duration: 290 }]), '');
});

test('Apple Music album artwork and same-credit conflicts do not supply portraits', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', async url => {
    if (url.startsWith('https://itunes.apple.com/search?')) return Response.json({ results: [
      { artistId: 9, artistName: '同名艺人', trackName: '山丘', collectionName: '精选' },
      { artistId: 10, artistName: '同名艺人', trackName: '山丘', collectionName: '精选' },
    ] });
    assert.match(url, /interfacepc\.music\.163\.com\/eapi\/cloudsearch\/pc/);
    return Response.json({ code: 200, result: {} });
  });
  const lookup = async () => [{ title: '山丘', album: '精选' }];
  assert.equal(await searchArtistPortrait('同名艺人', publicSession, lookup), '');
  assert.equal(fetch.mock.callCount(), 2);
  assert.equal(applePortraitUrl(artistMeta(appleArt.replace('Features126', 'Music126') + '/400x400bb.jpg')), '');
  const portrait = appleArt.replace('Features126', 'AMCArtistImages221');
  assert.equal(applePortraitUrl(artistMeta(portrait + '/1200x630cw.png')), portrait + '/400x400bb.jpg');
});

test('identical song titles on two separate releases resolve the respective vocalist', async () => {
  const portrait = (name, album) =>
    searchArtistPortrait(name, publicSession, async () => [{ title: '赤子', album }]);
  assert.match(await portrait('葉德嫻', '皇后大道东'), /prsvciyv/);
  assert.match(await portrait('娃娃', '原鄉'), /znemqktt/);
});

test('confirmed Bobby Chen aliases prefer Apple Music and use the verified Spotify portrait if it is unavailable', async t => {
  let appleAvailable = true;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.match(url, /mzstatic\.com\/image\/thumb\/Features126\/.*\/mzl\.cggrafor\.jpg\/400x400bb\.jpg$/);
    assert.equal(options.method, 'HEAD');
    return new Response(null, { status: appleAvailable ? 200 : 503 });
  });
  assert.match(await searchArtistPortrait('陳昇', publicSession), /mzstatic\.com\/.*mzl\.cggrafor\.jpg/);
  appleAvailable = false;
  assert.match(await searchArtistPortrait('陈升 & 刘若英', publicSession), /spotifycdn\.com/);
  const band = await searchArtistPortrait('痛仰', publicSession);
  assert.match(band, /ArtistPhoto/);
  assert.equal(await searchArtistPortrait('Miserable Faith', publicSession), band);
});

test('Sakamoto credits use the verified Apple Music artist even without local recordings', async t => {
  let artistPageAvailable = true;
  const mock = t.mock.method(globalThis, 'fetch', async url => {
    assert.equal(url, 'https://music.apple.com/jp/artist/271593168');
    return artistPageAvailable ? new Response(artistMeta()) : new Response('', { status: 503 });
  });
  const lookup = async () => assert.fail('A confirmed Apple artist ID needs no local recording match');
  const credits = ['坂本龙一', '坂本龍一', 'Ryuichi Sakamoto', 'Sakamoto Ryūichi', '坂本龍一（Ryuichi Sakamoto）'];
  for (const credit of credits) {
    assert.equal(artistCreditKey(credit), '坂本龙一');
    assert.equal(await searchArtistPortrait(credit, publicSession, lookup), appleArt + '/400x400bb.jpg');
  }
  assert.notEqual(artistCreditKey('坂本龍一 (Live Version)'), '坂本龙一');
  assert.notEqual(artistCreditKey('坂本龍一 (Sora Tanaka)'), '坂本龙一');
  artistPageAvailable = false;
  assert.match(await searchArtistPortrait('坂本龙一', publicSession, lookup), /886d1838-bd6b-78a1-1def-ee2bebd92e27/);
  assert.equal(mock.mock.callCount(), credits.length + 1);
});

test('bilingual library credits can match a recording published with its Romanized artist name', async t => {
  const profile = 'https://music.apple.com/us/artist/203';
  let album = 'Night Study';
  t.mock.method(globalThis, 'fetch', async url => {
    if (url.startsWith('https://itunes.apple.com/search?')) {
      assert.equal(new URL(url).searchParams.get('term'), 'Sketch No. 4 Haru Mori');
      return Response.json({ results: [{
        artistId: 203, artistName: 'Haru Mori', trackName: 'Sketch No. 4',
        collectionName: album, artistViewUrl: profile,
      }] });
    }
    assert.equal(url, profile);
    return new Response(artistMeta());
  });
  const tracks = [{ title: 'Sketch No. 4', album: 'Night Study' }];
  assert.equal(await searchApplePortrait('森 春（Haru Mori）', tracks), appleArt + '/400x400bb.jpg');
  album = 'Unrelated Recording';
  assert.equal(await searchApplePortrait('森 春（Haru Mori）', tracks), '');
});

test('Li Zhi profile fallback requires a matching recording', async t => {
  t.mock.method(globalThis, 'fetch', async () => Response.json({ code: 200, result: {} }));
  const disc = async () => [{ title: '黑色信封', album: '被禁忌的游戏（部分曲目）' }];
  const unrelated = async () => [{ title: '黑色信封', album: '同名演唱人' }];
  assert.match(await searchArtistPortrait('李志', publicSession, disc), /mzstatic\.com/);
  assert.equal(await searchArtistPortrait('李志', publicSession, unrelated), '');
});

test('a verified recording supplies the leading artist profile and rejects stock or album art', async t => {
  let image = 'http://p4.music.126.net/cody.jpg';
  const fetch = t.mock.method(globalThis, 'fetch', async url => {
    if (url.endsWith('/v3/song/detail')) return Response.json({
      code: 200, songs: [{
        id: 88, name: 'Things You Said',
        ar: [{ id: 20, name: 'Cody Fry' }, { id: 21, name: 'Abby Cates' }],
        al: { picUrl: 'https://p3.music.126.net/album.jpg' },
      }],
    });
    assert.match(url, /\/artist\/head\/info\/get$/);
    return Response.json({ code: 200, data: {
      artist: { id: 20, avatar: image, cover: 'http://p4.music.126.net/cover.jpg' },
    } });
  });
  const library = async (_name, { preferSolo } = {}) => preferSolo ? [] : [{ sourceId: 88, title: 'Things You Said' }];
  assert.equal(await searchArtistPortrait('Cody Fry Ft. Abby Cates', publicSession, library), 'https://p4.music.126.net/cody.jpg');
  for (const filename of ['album.jpg?param=256y256', '18686200114669622.jpg', '5639395138885805.png']) {
    image = 'https://p4.music.126.net/hash/' + filename;
    assert.equal(await searchArtistPortrait('Cody Fry', publicSession, library), '');
  }
  assert.equal(await searchArtistPortrait('Cody Fry', publicSession), '');
  assert.equal(fetch.mock.callCount(), 8);
});

test('a matching title alone or a matching release by a different performer is rejected', async t => {
  t.mock.method(globalThis, 'fetch', async url => {
    if (url.startsWith('https://itunes.apple.com/search?')) return Response.json({ results: [] });
    assert.match(url, /\/cloudsearch\/pc$/);
    return Response.json({ code: 200, result: { songs: [
      { name: '接口测试', ar: [{ id: 8, name: '合辑艺人' }], al: { name: '精选合辑' } },
      { name: '接口测试', ar: [{ id: 11, name: '歌手甲' }], al: { name: '另一张唱片' } },
    ] } });
  });
  const tracks = async () => [{ title: '接口测试', album: '精选合辑' }];
  assert.equal(await searchArtistPortrait('歌手甲', publicSession, tracks), '');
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

test('regional redirects preserve the recording and reject ambiguous catalogue artists', async t => {
  const candidates = [{ wrapperType: 'artist', artistName: '新歌手', artistId: 48 }];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (url.startsWith('https://itunes.apple.com/search?')) {
      const query = new URL(url).searchParams;
      if (query.get('entity') === 'musicArtist') {
        assert.equal(query.get('country'), 'cn');
        return Response.json({ results: candidates });
      }
      return Response.json({ results: [{
        trackId: 16, artistId: 7, artistName: '第一人 & 新歌手', trackName: '合唱曲', collectionName: '合唱集',
      }] });
    }
    assert.equal(options.redirect, 'manual');
    if (url.startsWith('https://music.apple.com/tw/song/')) {
      return new Response(null, { status: 302, headers: { Location: '/cn' } });
    }
    if (url.startsWith('https://music.apple.com/cn/song/')) return new Response(null, { status: 404 });
    assert.equal(url, 'https://music.apple.com/cn/artist/48');
    return new Response(artistMeta());
  });
  const tracks = [{ title: '合唱曲', album: '合唱集', artist: '第一人 & 新歌手' }];
  assert.equal(await searchApplePortrait('新歌手', tracks), appleArt + '/400x400bb.jpg');
  candidates.push({ wrapperType: 'artist', artistName: '新歌手', artistId: 49 });
  assert.equal(await searchApplePortrait('新歌手', tracks), '');
});
