import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate as tick } from 'node:timers/promises';

test('live default voice commands prefer the authorized daily songs and fall back to NAS', async () => {
  const calls = [];
  const storage = new Map();
  storage.set('netease-device-v1', 'A'.repeat(52));
  const songs = Array.from({ length: 42 }, (_, index) => ({
    id: index + 100, type: 'local', title: '歌曲 ' + index,
    artist: '陈升', album: '专辑 ' + Math.floor(index / 3),
  }));
  const list = { id: 32, name: '每日推荐' };
  const online = { id: 33, name: '网易云每日推荐' };
  const searchQueueId = 34;
  const radioQueueId = 35;
  const owned = new Map();
  const items = new Map();
  let failOnline = false;
  let socket;
  let audioRequests = 0;
  let secondSpeakerManaged = false;
  let selectedSpeaker = 'speaker';
  let managedNetEaseQueue = true;
  globalThis.songloft = {
    storage: { get: key => storage.get(key), set: (key, value) => storage.set(key, value) },
    songs: {
      list: () => songs,
      create: records => records.map((song, index) => ({ id: 700 + index, dedup_key: song.dedupKey })),
    },
    playlists: {
      list: () => [...owned.values()],
      create: ({ name, description }) => {
        const created = name === list.name ? list : name === online.name ? online : {
          id: name === '网易云私人漫游' ? radioQueueId : searchQueueId, name, description,
        };
        owned.set(created.id, created);
        return created;
      },
      getById: id => owned.get(id),
      getSongs: id => (items.get(id) || []).map(song => ({ ...song, cover_url: `/api/v1/songs/${song.id}/cover` })),
      replaceSongs: (id, ids) => { items.set(id, ids.map(id => ({ id }))); },
    },
    plugin: { getHostUrl: async () => 'http://songloft.local', getToken: async () => 'test-token' },
    comm: { call: async (plugin, action, body) => {
      assert.equal(plugin, 'miot');
      if (action === 'register-search-provider') return { success: true, data: { ok: true } };
      if (action === 'netease-playback-capabilities') return { success: true, data: { managedQueue: managedNetEaseQueue } };
      if (action === 'play-netease-daily') {
        calls.push(body);
        return { success: true, data: { ok: !failOnline } };
      }
      if (action === 'play-netease-radio') {
        return { success: true, data: { ok: true, currentSong: { id: body.songId, title: body.title } } };
      }
      throw new Error('Unexpected speaker message: ' + action);
    } },
    events: { onPlayEvent: () => {} },
    log: { info() {}, warn() {} },
  };
  globalThis.WebSocket = class {
    constructor() { socket = this; }
    close() {}
  };
  globalThis.fetch = async (url, options) => {
    if (url.endsWith('/qrcode/unikey')) return Response.json({ code: 200, unikey: 'mock-login-key' });
    if (url.endsWith('/qrcode/client/login')) {
      return Response.json({ code: 803 }, { headers: { 'Set-Cookie': 'MUSIC_U=mock-session; HttpOnly' } });
    }
    if (url.endsWith('/nuser/account/get')) return Response.json({ code: 200, profile: { userId: 1 } });
    if (url.endsWith('/user/playlist')) return Response.json({ code: 200, playlist: [], more: false });
    if (url.endsWith('/discovery/recommend/songs')) {
      return Response.json({ code: 200, data: { dailySongs: [
        { id: 9001, name: '网络日推 1', ar: [{ name: '歌手' }], dt: 123000 },
        { id: 9002, name: '网络日推 2', ar: [{ name: '歌手' }], dt: 120000 },
      ] } });
    }
    if (url.endsWith('/cloudsearch/pc')) {
      return Response.json({ code: 200, result: { songs: [
        { id: 9001, name: '网络点播', ar: [{ name: '歌手' }], dt: 123000 },
        { id: 9002, name: '只有试听', ar: [{ name: '歌手' }], dt: 120000 },
      ] } });
    }
    if (url.endsWith('/radio/get')) {
      const playable = managedNetEaseQueue ? { id: 9001, name: '漫游单曲' } : { id: 9003, name: '备用漫游' };
      return Response.json({ code: 200, data: [
        { id: 9002, name: '只有试听', ar: [{ name: '歌手' }] },
        { ...playable, ar: [{ name: '歌手' }] },
      ] });
    }
    if (url.endsWith('/player/url/v1')) {
      audioRequests++;
      return Response.json({ code: 200, data: [
        { id: 9001, code: 200, url: 'https://m1.music.126.net/full.mp3', freeTrialInfo: null },
        { id: 9002, code: 200, url: 'https://m1.music.126.net/preview.mp3', freeTrialInfo: { end: 30 } },
        { id: 9003, code: 200, url: 'https://m1.music.126.net/radio.mp3', freeTrialInfo: null },
      ] });
    }
    if (url.endsWith('/mina/devices')) {
      assert.equal(options.method, 'GET');
      return Response.json({ success: true, data: [{ account_id: 'account', last_selected_device_id: selectedSpeaker, devices: [
        { deviceID: 'speaker', managed: true, name: 'Xiaomi 智能音箱 Pro' },
        { deviceID: 'inactive', managed: secondSpeakerManaged, name: '旧音箱' },
      ] }] });
    }
    const command = JSON.parse(options.body);
    calls.push({ url, ...command });
    if (command.playlist_id === searchQueueId) {
      assert.ok(url.endsWith('/player/play'));
      assert.deepEqual(items.get(searchQueueId), [{ id: command.song_id }]);
      return Response.json({ success: true, data: { current_song: { id: command.song_id, title: '网络点播', artist: '歌手' } } });
    }
    if (command.playlist_id === radioQueueId) {
      assert.ok(url.endsWith('/player/play'));
      assert.equal(command.play_mode, 'order');
      return Response.json({ success: true, data: { current_song: { id: command.song_id, title: '备用漫游' } } });
    }
    if (failOnline && command.playlist_id === 33) return Response.json({ success: false });
    return Response.json({ success: true });
  };
  await import('../src/main.ts');
  try {
    await globalThis.onInit();
    await tick();
    socket.onopen();
    const time = Date.now();
    const send = (query, timestamp = time, type = 'message') => {
      socket.onmessage({ data: JSON.stringify({
        type, data: { query, timestamp, account_id: 'account', device_id: 'speaker' },
      }) });
    };
    send('放歌', time - 90_000);
    send('放歌', time, 'snapshot');
    send('播放陈升的南风', time - 1);
    assert.equal(calls.length, 0);
    send('放歌');
    send('放歌');
    await tick();
    assert.equal(items.get(32).length, 30);
    assert.deepEqual(calls, [{
      url: 'http://songloft.local/api/v1/jsplugin/miot/player/play',
      account_id: 'account', device_id: 'speaker', playlist_id: 32,
      start_position: 'first', play_mode: 'order',
    }]);
    const reply = await globalThis.onHTTPRequest({ path: '/status', method: 'GET' });
    assert.equal(JSON.parse(reply.body).lastVoice.source, 'nas');

    const post = path => globalThis.onHTTPRequest({ path, method: 'POST' }).then(message => JSON.parse(message.body));
    const track = { title: '网络点播', artist: '歌手' };
    const playTrack = (id, target) => globalThis.onHTTPRequest({
      path: '/netease/play', method: 'POST', body: JSON.stringify({ id, target, track }),
    });
    const topone = (keyword, headers) => globalThis.onHTTPRequest({
      path: '/api/search/topone', method: 'POST', body: JSON.stringify({ keyword }), headers,
    }).then(message => JSON.parse(message.body));
    assert.equal((await playTrack(9001, 'speaker')).statusCode, 401);
    const challenge = await post('/netease/login/start');
    assert.match(challenge.url, /^https:\/\/music\.163\.com\/login/);
    assert.ok(challenge.matrix.length > 20);
    assert.ok(challenge.matrix.every(row => row.length === challenge.matrix.length && /^[01]+$/.test(row)));
    assert.deepEqual(await post('/netease/login/check'), { state: 'authorized' });
    const status = await post('/netease/refresh');
    assert.equal(status.tracks, 1);
    assert.equal(status.recommended, 2);
    assert.deepEqual(items.get(33), [{ id: 700 }]);
    send('放歌', time + 1);
    await tick();
    assert.deepEqual(calls.map(command => command.playlist_id), [32, 33]);

    failOnline = true;
    send('放歌', time + 2);
    await tick();
    assert.deepEqual(calls.map(command => command.playlist_id), [32, 33, 33, 32]);
    const manage = await globalThis.onHTTPRequest({ method: 'GET', path: '/manage' });
    const page = JSON.parse(manage.body);
    assert.equal(page.nas.songs.length, 30);
    assert.match(page.nas.songs[0].cover, /^\/api\/v1\/songs\/\d+\/cover$/);
    assert.deepEqual(page.netease.songs, [{ id: 700, cover: '/api/v1/songs/700/cover' }]);
    assert.equal(page.voiceConnected, true);
    const manual = async body => globalThis.onHTTPRequest({ method: 'POST', path: '/manage/play', body });
    assert.equal((await manual('{bad json')).statusCode, 400);
    const played = await manual(JSON.stringify({ source: 'nas' }));
    assert.deepEqual(JSON.parse(played.body), { accepted: true, speaker: 'Xiaomi 智能音箱 Pro' });
    assert.equal(calls.at(-1).device_id, 'speaker');
    assert.equal(calls.at(-1).playlist_id, 32);
    assert.equal((await playTrack(9002, 'speaker')).statusCode, 404);
    assert.equal(owned.has(searchQueueId), false);
    assert.deepEqual(JSON.parse((await playTrack(9001, 'speaker')).body), {
      accepted: true, speaker: 'Xiaomi 智能音箱 Pro', currentSong: { ...track, id: 700 },
    });
    assert.deepEqual(calls.at(-1), {
      account_id: 'account', device_id: 'speaker', url: 'http://songloft.local/api/v1/jsplugin/miot/player/play',
      playlist_id: searchQueueId, song_id: 700, start_position: 'first', play_mode: 'singlePlay',
    });
    const savedQueue = owned.get(searchQueueId);
    secondSpeakerManaged = true;
    assert.equal((await playTrack(9001, 'speaker')).statusCode, 200);
    assert.equal(calls.at(-1).device_id, 'speaker');
    assert.equal(owned.get(searchQueueId), savedQueue);
    failOnline = false;
    assert.equal((await manual(JSON.stringify({ source: 'netease', songId: 700 }))).statusCode, 200);
    assert.equal(calls.at(-1).device_id, 'speaker');
    assert.equal(calls.at(-1).playlist_id, 33);
    const lastCast = calls.at(-1);
    selectedSpeaker = '';
    const ambiguous = await playTrack(9001, 'speaker');
    assert.equal(ambiguous.statusCode, 409);
    assert.equal(JSON.parse(ambiguous.body).error, 'speaker_ambiguous');
    assert.equal(calls.at(-1), lastCast);
    selectedSpeaker = 'speaker';
    assert.deepEqual(JSON.parse((await playTrack(9001, 'player')).body), { songId: 700 });
    const warmedRequests = audioRequests;
    const browserTrack = await playTrack(9001, 'browser');
    assert.equal(JSON.parse(browserTrack.body).url, 'https://m1.music.126.net/full.mp3');
    assert.equal(audioRequests, warmedRequests);
    assert.equal((await topone('只有试听')).code, 404);
    assert.equal((await topone('网络点播')).data.url, 'https://m1.music.126.net/full.mp3');
    const deferred = (await topone('网络点播', { 'X-Songloft-Resolve-Url': 'false' })).data;
    assert.equal(deferred.plugin_entry_path, 'daily-recommendation');
    assert.equal(deferred.dedup_key, 'netease-own:9001');
    const radio = async () => JSON.parse((await globalThis.onHTTPRequest({ method: 'GET', path: '/netease/radio' })).body);
    const firstBatch = await radio();
    assert.deepEqual(firstBatch.songs.map(song => song.id), [9001]);
    assert.equal(firstBatch.songs[0].url, undefined);
    assert.deepEqual(await radio(), firstBatch);
    const radioPlay = await globalThis.onHTTPRequest({
      method: 'POST', path: '/netease/radio/play', body: JSON.stringify({ songId: 9001 }),
    });
    assert.deepEqual(JSON.parse(radioPlay.body).currentSong, { id: 700, title: '漫游单曲' });
    managedNetEaseQueue = false;
    const now = Date.now;
    Date.now = () => now() + 61_000;
    try {
      assert.deepEqual((await post('/netease/radio/play')).currentSong, { id: 700, title: '备用漫游' });
      assert.equal(calls.at(-1).playlist_id, radioQueueId);
    } finally {
      Date.now = now;
    }
    assert.match((await post('/netease/login/start')).url, /^https:\/\/music\.163\.com\/login/);
  } finally {
    await globalThis.onDeinit();
  }
});
