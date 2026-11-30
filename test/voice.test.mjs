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
  const owned = new Map();
  const items = new Map();
  let failOnline = false;
  let cast;
  let socket;
  globalThis.songloft = {
    storage: { get: key => storage.get(key), set: (key, value) => storage.set(key, value) },
    songs: {
      list: () => songs,
      create: records => records.map((song, index) => ({ id: 700 + index, dedup_key: song.dedupKey })),
    },
    playlists: {
      list: () => [...owned.values()],
      create: ({ name }) => {
        const created = name === list.name ? list : online;
        owned.set(created.id, created);
        return created;
      },
      getById: id => owned.get(id),
      getSongs: id => items.get(id) || [],
      replaceSongs: (id, ids) => { items.set(id, ids.map(id => ({ id }))); },
    },
    plugin: { getHostUrl: async () => 'http://songloft.local', getToken: async () => 'test-token' },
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
    if (url.endsWith('/discovery/recommend/songs')) {
      return Response.json({ code: 200, data: { dailySongs: [
        { id: 9001, name: '网络日推 1', ar: [{ name: '歌手' }], dt: 123000 },
        { id: 9002, name: '网络日推 2', ar: [{ name: '歌手' }], dt: 120000 },
      ] } });
    }
    if (url.endsWith('/player/url/v1')) {
      return Response.json({ code: 200, data: [
        { id: 9001, code: 200, url: 'https://m1.music.126.net/full.mp3', freeTrialInfo: null },
        { id: 9002, code: 200, url: 'https://m1.music.126.net/preview.mp3', freeTrialInfo: { end: 30 } },
      ] });
    }
    if (url.endsWith('/mina/devices')) {
      assert.equal(options.method, 'GET');
      return Response.json({ success: true, data: [{ account_id: 'account', devices: [
        { deviceID: 'speaker', managed: true, name: 'Xiaomi 智能音箱 Pro' },
        { deviceID: 'inactive', managed: false, name: '旧音箱' },
      ] }] });
    }
    if (url.endsWith('/mina/play-url')) {
      assert.equal(options.method, 'POST');
      cast = JSON.parse(options.body);
      return Response.json({ success: true });
    }
    const command = JSON.parse(options.body);
    calls.push({ url, ...command });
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
    const playTrack = (id, target) => globalThis.onHTTPRequest({
      path: '/netease/play', method: 'POST', body: JSON.stringify({ id, target }),
    });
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
    assert.deepEqual(page.netease.songs, [{ id: 700 }]);
    assert.equal(page.voiceConnected, true);
    const manual = async body => globalThis.onHTTPRequest({ method: 'POST', path: '/manage/play', body });
    assert.equal((await manual('{bad json')).statusCode, 400);
    const played = await manual(JSON.stringify({ source: 'nas' }));
    assert.deepEqual(JSON.parse(played.body), { accepted: true, speaker: 'Xiaomi 智能音箱 Pro' });
    assert.equal(calls.at(-1).device_id, 'speaker');
    assert.equal(calls.at(-1).playlist_id, 32);
    assert.equal((await playTrack(9002, 'speaker')).statusCode, 404);
    assert.equal(cast, undefined);
    assert.deepEqual(JSON.parse((await playTrack(9001, 'speaker')).body), {
      accepted: true, speaker: 'Xiaomi 智能音箱 Pro',
    });
    assert.deepEqual(cast, {
      account_id: 'account', device_id: 'speaker', url: 'https://m1.music.126.net/full.mp3',
    });
    assert.match((await post('/netease/login/start')).url, /^https:\/\/music\.163\.com\/login/);
  } finally {
    await globalThis.onDeinit();
  }
});
