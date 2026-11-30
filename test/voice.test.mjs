import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate as tick } from 'node:timers/promises';

test('the plugin starts today’s playlist only for a live default voice command', async () => {
  const calls = [];
  const storage = new Map();
  const songs = Array.from({ length: 42 }, (_, index) => ({
    id: index + 100, type: 'local', title: '歌曲 ' + index,
    artist: '陈升', album: '专辑 ' + Math.floor(index / 3),
  }));
  const list = { id: 32, name: '每日推荐' };
  let items = [];
  let socket;
  globalThis.songloft = {
    storage: { get: key => storage.get(key), set: (key, value) => storage.set(key, value) },
    songs: { list: () => songs },
    playlists: {
      list: () => storage.has('daily-playlist') ? [list] : [],
      create: () => list,
      getById: () => list,
      getSongs: id => id === 1 ? [] : items,
      replaceSongs: (_id, ids) => { items = ids.map(id => songs.find(song => song.id === id)); },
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
    calls.push({ url, ...JSON.parse(options.body) });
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
    assert.equal(items.length, 30);
    assert.deepEqual(calls, [{
      url: 'http://songloft.local/api/v1/jsplugin/miot/player/play',
      account_id: 'account', device_id: 'speaker', playlist_id: 32,
      start_position: 'first', play_mode: 'order',
    }]);
    const reply = await globalThis.onHTTPRequest({ path: '/status', method: 'GET' });
    assert.equal(JSON.parse(reply.body).lastVoice.state, 'accepted');
  } finally {
    await globalThis.onDeinit();
  }
});
