import {
  chooseSongs, isDailyCommand, PLAYLIST_NAME, PLAY_PHRASE, recommendationDay, SIZE,
} from './selection.mjs';
import {
  cloudStatus, initCloud, maintainCloud, pollCloudLogin, prepareCloud, resolveCloudUrl, resolveSearchUrl, searchCloud,
  startCloudLogin, withCloudDeadline,
} from './cloud.ts';
import { NeteaseError } from './netease.mjs';
import qrCode from 'qrcode-generator/qrcode.js';

const DAY = 86_400_000;
const LIST_KEY = 'daily-playlist';
const HISTORY_KEY = 'local-play-history';
const MIOT = '/api/v1/jsplugin/miot';

type History = Record<string, { at: number; finished: number; skipped: number }>;
type Edition = { day: string; ids: number[] };
type PlaylistState = { playlistId: number; editions: Edition[] };
type Utterance = { query: string; timestamp: number; account_id: string; device_id: string };
type Source = 'netease' | 'nas';
type Account = { account_id: string; devices: { deviceID: string; name?: string; managed: boolean }[] };
type Target = Pick<Utterance, 'account_id' | 'device_id'>;

let history: History = {};
let playlist: PlaylistState | undefined;
let activityWrite = Promise.resolve();
let refreshTask: Promise<PlaylistState> | undefined;
let socket: WebSocket | undefined;
let retry: ReturnType<typeof setTimeout> | undefined;
let maintenance: ReturnType<typeof setInterval> | undefined;
let initialized = false;
let connecting = false;
let generation = 0;
let healthySince: number | undefined;
let lastVoice: { timestamp: number; state: string; playlistId?: number; source?: string } | undefined;
let lastRefreshIssue = '';
const newest = new Map<string, number>();

async function load<T>(key: string): Promise<T | undefined> {
  const value = await songloft.storage.get(key);
  return (typeof value === 'string' ? JSON.parse(value) : value) as T | undefined;
}

async function listSongs() {
  const all = [];
  let offset = 0;
  const limit = 500;
  while (true) {
    const batch = await songloft.songs.list({ type: 'local', offset, limit });
    all.push(...batch);
    if (batch.length < limit) return all;
    offset += batch.length;
  }
}

async function replacePlaylist(id: number, songIds: number[]) {
  if (typeof songloft.playlists.replaceSongs === 'function') {
    await songloft.playlists.replaceSongs(id, songIds);
    return;
  }
  const old = (await songloft.playlists.getSongs(id, { limit: 1000 })).map(song => song.id);
  const additions = songIds.filter(songId => !old.includes(songId));
  const removals = old.filter(songId => !songIds.includes(songId));
  if (additions.length) await songloft.playlists.addSongs(id, additions);
  if (removals.length) await songloft.playlists.removeSongs(id, removals);
  const ids = (await songloft.playlists.getSongs(id, { limit: 1000 })).map(song => song.id);
  if (ids.every((songId, index) => songId === songIds[index])) return;
  const { host, token } = await hostSession();
  await api(host, token, `/api/v1/playlists/${id}/songs/reorder`, { song_ids: songIds }, 'PUT');
}

async function updatePlaylist() {
  const now = Date.now();
  const today = recommendationDay(now);
  if (playlist?.editions[0]?.day === today) {
    const existing = await songloft.playlists.getById(playlist.playlistId);
    if (existing?.name === PLAYLIST_NAME) return playlist;
  }

  const library = await listSongs();
  const favorites = new Set((await songloft.playlists.getSongs(1, { limit: 10000 })).map(song => song.id));
  const editions = playlist?.editions.filter(edition => edition.day !== today).slice(0, 2) || [];
  const ids = chooseSongs(library, favorites, history, editions.flatMap(edition => edition.ids), today, now);
  if (!ids.length) throw new Error('本地曲库为空');

  const lists = await songloft.playlists.list();
  const existing = lists.find(list => list.id === playlist?.playlistId && list.name === PLAYLIST_NAME);
  if (!existing && lists.some(list => list.name === PLAYLIST_NAME)) {
    throw new Error('已有同名歌单，请先确认归属');
  }
  if (!existing) {
    const created = await songloft.playlists.create({
      name: PLAYLIST_NAME, description: '本地曲库每日推荐，每天北京时间 06:00 刷新。',
    });
    playlist = { playlistId: created.id, editions: [] };
    await songloft.storage.set(LIST_KEY, playlist);
  }
  const playlistId = existing?.id ?? playlist!.playlistId;
  await replacePlaylist(playlistId, ids);
  const saved = (await songloft.playlists.getSongs(playlistId, { limit: SIZE + 1 })).map(song => song.id);
  if (saved.length !== ids.length || saved.some((songId, i) => songId !== ids[i])) {
    throw new Error('歌单成员写入后核对失败');
  }
  const state = { playlistId, editions: [{ day: today, ids }, ...editions] };
  await songloft.storage.set(LIST_KEY, state);
  playlist = state;
  songloft.log.info(`[每日推荐] ${today} 已更新 ${ids.length} 首`);
  return state;
}

function refresh() {
  if (!refreshTask) {
    refreshTask = updatePlaylist().then(state => {
      lastRefreshIssue = '';
      return state;
    }).catch(error => {
      lastRefreshIssue = error instanceof Error ? error.message : '更新失败';
      throw error;
    }).finally(() => { refreshTask = undefined; });
  }
  return refreshTask;
}

async function hostSession() {
  const host = (await songloft.plugin.getHostUrl()).replace(/\/$/, '');
  const token = await songloft.plugin.getToken();
  return { host, token };
}

async function api(host: string, token: string, path: string, body: unknown, method = 'POST') {
  const response = await fetch(host + path, {
    method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!response.ok) throw new Error(`SongLoft HTTP ${response.status}`);
  const result = await response.json();
  if (result.success === false) throw new Error('SongLoft 未接受播放或歌单操作');
  return result;
}

function startSpeaker(host: string, token: string, target: Target, playlistId: number) {
  return api(host, token, MIOT + '/player/play', {
    account_id: target.account_id, device_id: target.device_id,
    playlist_id: playlistId, start_position: 'first', play_mode: 'order',
  });
}

async function managePlay(source: Source) {
  const cloud = source === 'netease' ? await prepareCloud(replacePlaylist) : undefined;
  if (source === 'netease' && !cloud) return reply({ error: 'netease_unavailable' }, 409);
  const playlistId = cloud?.playlistId ?? (await refresh()).playlistId;
  return playOnSpeaker(({ host, token, target }) => startSpeaker(host, token, target, playlistId));
}

async function playOnSpeaker(start: (context: { host: string; token: string; target: Target }) => Promise<unknown>) {
  const { host, token } = await hostSession();
  const response = await api(host, token, MIOT + '/mina/devices', undefined, 'GET');
  const groups: Account[] = response.data;
  const targets = groups.flatMap(group => group.devices.filter(device => device.managed && device.deviceID)
    .map(device => ({ account_id: group.account_id, device_id: device.deviceID, name: device.name })));
  if (!targets.length) return reply({ error: 'speaker_missing' }, 409);
  if (targets.length > 1) return reply({ error: 'speaker_ambiguous' }, 409);
  await start({ host, token, target: targets[0] });
  return reply({ accepted: true, speaker: targets[0].name });
}

function parseSearchRequest(raw: string | Uint8Array | undefined) {
  if (!raw || raw.length > 2048) return undefined;
  try {
    return JSON.parse(typeof raw === 'string' ? raw : new TextDecoder().decode(raw));
  } catch {
    return undefined;
  }
}

async function managementData() {
  const netease = cloudStatus();
  const nas = playlist;
  const read = async (id?: number) => id == null ? [] :
    (await songloft.playlists.getSongs(id, { limit: 51, sort: 'position', order: 'asc' }))
      .map(({ id, title, artist, album, duration }) => ({ id, title, artist, album, duration }));
  const [onlineSongs, nasSongs] = await Promise.all([read(netease.playlistId), read(nas?.playlistId)]);
  return {
    day: recommendationDay(Date.now()), voiceConnected: !!healthySince,
    netease: { ...netease, songs: onlineSongs },
    nas: { date: nas?.editions[0]?.day, issue: lastRefreshIssue, songs: nasSongs },
  };
}

function encodeQr(url: string) {
  const qr = qrCode(0, 'M');
  qr.addData(url);
  qr.make();
  const size = qr.getModuleCount();
  return Array.from({ length: size }, (_, row) =>
    Array.from({ length: size }, (_, column) => qr.isDark(row, column) ? '1' : '0').join(''));
}

async function playDaily(msg: Utterance, scope: string, currentGeneration: number) {
  const timestamp = msg.timestamp;
  const current = () => initialized && currentGeneration === generation && newest.get(scope) === timestamp;
  lastVoice = { timestamp, state: 'matched' };
  try {
    const { host, token } = await hostSession();
    const start = async (playlistId: number, source: Source) => {
      if (!current()) return;
      await startSpeaker(host, token, msg, playlistId);
      if (current()) lastVoice = { timestamp, state: 'accepted', playlistId, source };
    };
    const online = await withCloudDeadline(prepareCloud(replacePlaylist), 6300);
    if (!current()) return;
    if (online) {
      try {
        await start(online.playlistId, 'netease');
        return;
      } catch {
        songloft.log.warn('[每日推荐] 网易云起播失败，改播 NAS 歌单');
      }
    }
    if (current()) await start((await refresh()).playlistId, 'nas');
  } catch {
    if (current()) lastVoice = { timestamp, state: 'failed' };
    songloft.log.warn('[每日推荐] 没能将歌单发送到音箱');
  }
}

function onConversation(data: unknown, currentGeneration: number) {
  if (typeof data !== 'string') return;
  const frame = JSON.parse(data);
  if (frame.type !== 'message') return;
  const msg: Utterance = frame.data;
  const age = Date.now() - msg?.timestamp;
  if (!msg?.device_id || !msg.account_id || !Number.isFinite(age) || age > 30000 || age < -15000) return;
  const scope = JSON.stringify([msg.account_id, msg.device_id]);
  if ((newest.get(scope) || 0) >= msg.timestamp) return;
  newest.set(scope, msg.timestamp);
  if (isDailyCommand(msg.query)) void playDaily(msg, scope, currentGeneration);
}

function retrySocket() {
  if (!initialized || retry != null) return;
  retry = setTimeout(() => {
    retry = undefined;
    void connect();
  }, 5000);
}

async function connect() {
  if (!initialized || socket || connecting) return;
  connecting = true;
  const currentGeneration = generation;
  try {
    const { host, token } = await hostSession();
    if (!initialized || currentGeneration !== generation) return;
    const url = host.replace(/^http/, 'ws') + MIOT + '/conversation/ws?limit=1&access_token=' + encodeURIComponent(token);
    const connection = new WebSocket(url);
    socket = connection;
    connection.onopen = () => { if (socket === connection) healthySince = Date.now(); };
    connection.onmessage = event => {
      if (socket !== connection) return;
      try {
        onConversation(event.data, currentGeneration);
      } catch {
        songloft.log.warn('[每日推荐] 无法读取音箱监听消息');
      }
    };
    const disconnected = () => {
      if (socket !== connection) return;
      socket = undefined;
      healthySince = undefined;
      try { connection.close(); } catch {}
      retrySocket();
    };
    connection.onclose = disconnected;
    connection.onerror = disconnected;
  } catch {
    retrySocket();
  } finally {
    connecting = false;
  }
}

function record(songId: number, type: 'finish' | 'skip') {
  const now = Date.now();
  const old = history[songId] || { finished: 0, skipped: 0, at: 0 };
  if (now - old.at < 10000) return;
  const stale = now - old.at > 90 * DAY;
  history[songId] = {
    at: now, finished: (stale ? 0 : old.finished) + Number(type === 'finish'),
    skipped: (stale ? 0 : old.skipped) + Number(type === 'skip'),
  };
  if (Object.keys(history).length > 2000) {
    history = Object.fromEntries(Object.entries(history).sort((a, b) => b[1].at - a[1].at).slice(0, 1800));
  }
  activityWrite = activityWrite.catch(() => {}).then(() => songloft.storage.set(HISTORY_KEY, history));
}

function maintain() {
  if (!socket) void connect();
  maintainCloud(replacePlaylist);
  if (!playlist || playlist.editions[0]?.day !== recommendationDay(Date.now())) {
    void refresh().catch(() => songloft.log.warn('[每日推荐] 刷新失败，将重试'));
  }
}

function reply(data: unknown, status = 200) {
  return { statusCode: status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }, body: JSON.stringify(data) };
}

globalThis.onInit = async () => {
  generation++;
  playlist = await load<PlaylistState>(LIST_KEY);
  history = await load<History>(HISTORY_KEY) || {};
  await initCloud();
  initialized = true;
  songloft.events.onPlayEvent(async event => {
    if (event.song.type === 'local' && (event.type === 'finish' || event.type === 'skip')) {
      record(event.song.id, event.type);
    }
  });
  maintenance = setInterval(maintain, 60_000);
  maintain();
};

globalThis.onDeinit = async () => {
  initialized = false;
  generation++;
  if (retry != null) clearTimeout(retry);
  if (maintenance != null) clearInterval(maintenance);
  const connection = socket;
  socket = undefined;
  if (connection) connection.close();
  songloft.events.offPlayEvent?.();
  await activityWrite.catch(() => {});
};

globalThis.onHTTPRequest = async request => {
  if (request.path === '/status' && request.method === 'GET') {
    return reply({
      playlistName: PLAYLIST_NAME, phrase: PLAY_PHRASE, playlistId: playlist?.playlistId,
      date: playlist?.editions[0]?.day, songs: playlist?.editions[0]?.ids?.length || 0,
      historySongs: Object.keys(history).length, refreshRunning: !!refreshTask,
      voiceConnected: !!healthySince, lastVoice, lastRefreshIssue, netease: cloudStatus(),
    });
  }
  try {
    if (request.path === '/manage' && request.method === 'GET') {
      return reply(await managementData());
    }
    if (request.path === '/manage/play' && request.method === 'POST') {
      const raw = request.body;
      if (!raw || raw.length > 1024) return reply({ error: 'invalid_source' }, 400);
      let source: unknown;
      try {
        const text = typeof raw === 'string' ? raw : String.fromCharCode(...raw);
        source = JSON.parse(text)?.source;
      } catch {
        return reply({ error: 'invalid_source' }, 400);
      }
      if (source !== 'netease' && source !== 'nas') return reply({ error: 'invalid_source' }, 400);
      return await managePlay(source);
    }
    if (request.path === '/netease/login/start' && request.method === 'POST') {
      const challenge = await startCloudLogin();
      return reply({ ...challenge, matrix: encodeQr(challenge.url) });
    }
    if (request.path === '/netease/login/check' && request.method === 'POST') {
      const state = await pollCloudLogin();
      if (state === 'authorized') void prepareCloud(replacePlaylist, true);
      return reply({ state });
    }
    if (request.path === '/netease/refresh' && request.method === 'POST') {
      await prepareCloud(replacePlaylist, true);
      return reply(cloudStatus());
    }
    if (request.path === '/netease/search' && request.method === 'POST') {
      const input = parseSearchRequest(request.body);
      const keyword = typeof input?.keyword === 'string' ? input.keyword.trim() : '';
      if (!keyword || keyword.length > 100) return reply({ error: 'invalid_keyword' }, 400);
      return reply({ songs: await searchCloud(keyword) });
    }
    if (request.path === '/netease/play' && request.method === 'POST') {
      const input = parseSearchRequest(request.body);
      const id = input?.id;
      const target = input?.target;
      if (!Number.isSafeInteger(id) || id <= 0 || (target !== 'browser' && target !== 'speaker')) {
        return reply({ error: 'invalid_track' }, 400);
      }
      const url = await resolveSearchUrl(id);
      if (!url) return reply({ error: 'full_stream_unavailable' }, 404);
      if (target === 'browser') return reply({ url });
      return await playOnSpeaker(({ host, token, target }) => api(host, token, MIOT + '/mina/play-url', {
        account_id: target.account_id, device_id: target.device_id, url,
      }));
    }
    if (request.path === '/api/music/url' && request.method === 'POST') {
      const raw = request.body;
      if (!raw || raw.length > 10000) return reply({ error: 'missing_source_data' }, 400);
      const body = JSON.parse(typeof raw === 'string' ? raw : String.fromCharCode(...raw));
      const source = typeof body.source_data === 'string' ? JSON.parse(body.source_data) : body.source_data;
      const url = await resolveCloudUrl(Number(source?.id));
      return url ? reply({ url }) : reply({ error: 'source_unavailable' }, 404);
    }
  } catch (error) {
    if (error instanceof NeteaseError && error.code === 'login_required') return reply({ error: error.code }, 401);
    return reply({ error: error instanceof NeteaseError ? String(error.code) : 'request_failed' }, 502);
  }
  return reply({ error: 'not_found' }, 404);
};
