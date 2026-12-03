import {
  chooseSongs, isDailyCommand, PLAYLIST_NAME, PLAY_PHRASE, recommendationDay, SIZE,
} from './selection.mjs';
import {
  artistPortraits, cloudStatus, filterPlayableTracks, findCloudVoiceSong, initCloud, listCloudPlaylists, loadCloudPlaylist,
  listRadioSongs, maintainCloud, nextRadioSong, pollCloudLogin, prepareCloud,
  resolveCloudUrl, resolveSearchStream, resolveSearchStreams, resolveSearchUrl, searchCloud,
  startCloudLogin, withCloudDeadline,
} from './cloud.ts';
import { musicUrl, NeteaseError } from './netease.mjs';
import qrCode from 'qrcode-generator/qrcode.js';

const DAY = 86_400_000;
const LIST_KEY = 'daily-playlist';
const HISTORY_KEY = 'local-play-history';
const MIOT = '/api/v1/jsplugin/miot';
const OWN_PLAYLISTS_KEY = 'netease-own-playlists-v1';
const SEARCH_QUEUE = {
  key: 'netease-search-queue-v1', name: '网易云点播', description: '网易云音乐插件的音箱点播队列，每次点播更新。',
};
const RADIO_QUEUE = {
  key: 'netease-radio-queue-v1', name: '网易云私人漫游', description: '网易云音乐插件的私人漫游音箱队列。',
};

type History = Record<string, { at: number; finished: number; skipped: number }>;
type Edition = { day: string; ids: number[] };
type PlaylistState = { playlistId: number; editions: Edition[] };
type Utterance = { query: string; timestamp: number; account_id: string; device_id: string };
type Source = 'netease' | 'nas';
type Account = {
  account_id: string;
  last_selected_device_id?: string;
  devices: { deviceID: string; name?: string; managed: boolean }[];
};
type Target = Pick<Utterance, 'account_id' | 'device_id'>;

let history: History = {};
let playlist: PlaylistState | undefined;
let activityWrite = Promise.resolve();
let refreshTask: Promise<PlaylistState> | undefined;
let socket: WebSocket | undefined;
let retry: ReturnType<typeof setTimeout> | undefined;
let maintenance: ReturnType<typeof setInterval> | undefined;
let providerRetry: ReturnType<typeof setTimeout> | undefined;
let initialized = false;
let connecting = false;
let generation = 0;
let healthySince: number | undefined;
let lastVoice: { timestamp: number; state: string; playlistId?: number; source?: string } | undefined;
let lastRefreshIssue = '';
const newest = new Map<string, number>();
const preparedPlaylists = new Map<number, Promise<{ id: number; songs: Map<number, number> }>>();
let queuePlayback = Promise.resolve();
let managedQueueSupport: { expires: number; value: boolean } | undefined;
type PlaylistSyncStatus = { running: boolean; total: number; synced: number; failed: string[]; reasons: Record<string, number>; error: string };
const emptyPlaylistSync = (): PlaylistSyncStatus => ({ running: false, total: 0, synced: 0, failed: [], reasons: {}, error: '' });
let playlistSync = emptyPlaylistSync();
const OWN_SYNC_KEY = 'netease-account-auto-sync-v3';
const OWN_SYNC_INTERVAL = 30 * 60 * 1000;
const OWN_SYNC_RETRY = 5 * 60 * 1000;
let lastPlaylistSync = 0;
let lastPlaylistSyncAttempt = 0;
let playlistSyncGeneration = 0;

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

function startSpeaker(host: string, token: string, target: Target, playlistId: number, songId?: number, mode = 'order') {
  return api(host, token, MIOT + '/player/play', {
    account_id: target.account_id, device_id: target.device_id,
    playlist_id: playlistId, start_position: 'first', play_mode: mode, song_id: songId,
  });
}

async function supportsNetEaseQueue() {
  if (managedQueueSupport && Date.now() < managedQueueSupport.expires) return managedQueueSupport.value;
  let value = false;
  try {
    const result = await songloft.comm?.call('miot', 'netease-playback-capabilities', {}, 1500);
    value = result?.success === true && result.data?.managedQueue === true;
  } catch {}
  managedQueueSupport = { value, expires: Date.now() + 60_000 };
  return value;
}

async function startNetEaseDaily(host: string, token: string, target: Target, playlistId: number, songId?: number) {
  if (!(await supportsNetEaseQueue())) return (await startSpeaker(host, token, target, playlistId, songId)).data?.current_song;
  const result = await songloft.comm.call('miot', 'play-netease-daily', {
    account_id: target.account_id, device_id: target.device_id, playlist_id: playlistId, song_id: songId,
  }, 16000);
  if (result?.success !== true || !result.data?.ok) throw new Error('netease_daily_play_failed');
  return result.data.currentSong;
}

async function managePlay(source: Source, songId?: number) {
  const [cloud, speaker] = await Promise.all([
    source === 'netease' ? prepareCloud(replacePlaylist) : undefined,
    resolveSpeaker(),
  ]);
  if (source === 'netease' && !cloud) return reply({ error: 'netease_unavailable' }, 409);
  const playlistId = cloud?.playlistId ?? (await refresh()).playlistId;
  if (songId && !(await songloft.playlists.getSongs(playlistId, { limit: 51 })).some(song => song.id === songId)) {
    return reply({ error: 'playlist_track_changed' }, 409);
  }
  return playOnSpeaker(async ({ host, token, target }) => {
    return cloud ? startNetEaseDaily(host, token, target, playlistId, songId)
      : (await startSpeaker(host, token, target, playlistId, songId)).data?.current_song;
  }, speaker);
}

async function saveAccountTracks(tracks: Awaited<ReturnType<typeof searchCloud>>) {
  const key = (songId: number) => 'netease-own:' + songId;
  const ids = new Map<string, number>();
  for (let i = 0; i < tracks.length; i += 100) {
    const records = await songloft.songs.create(tracks.slice(i, i + 100).map(track => ({
      title: track.title, artist: track.artist, album: track.album, coverUrl: track.cover, duration: track.duration,
      sourceData: JSON.stringify({ id: track.id, kind: 'account-track' }), dedupKey: key(track.id),
    })), { probeMetadata: false });
    for (const record of records) ids.set(record.dedup_key, record.id);
  }
  const ordered = tracks.flatMap(track => ids.has(key(track.id)) ? [ids.get(key(track.id))!] : []);
  if (ordered.length !== tracks.length) throw new NeteaseError('songloft_import_incomplete');
  return ordered;
}

async function updateManagedQueue({ key, name, description }: typeof SEARCH_QUEUE, songIds: number[]) {
  const savedId = await load<number>(key);
  let queue = savedId ? await songloft.playlists.getById(savedId) : undefined;
  if (queue?.description !== description) {
    queue = (await songloft.playlists.list()).find(item => item.description === description)
      ?? await songloft.playlists.create({ name, description, type: 'normal' });
    await songloft.storage.set(key, queue.id);
  }
  const songs = await songloft.playlists.getSongs(queue.id, { limit: songIds.length + 1 });
  if (songs.length !== songIds.length || songs.some((song, index) => song.id !== songIds[index])) {
    await replacePlaylist(queue.id, songIds);
  }
  return queue.id;
}

function castManagedQueue(host: string, token: string, target: Target, queue: typeof SEARCH_QUEUE,
  prepare: () => Promise<number[]>, mode: 'singlePlay' | 'order') {
  const operation = queuePlayback.then(async () => {
    const songIds = [...new Set(await prepare())];
    const queueId = await updateManagedQueue(queue, songIds);
    const result = await startSpeaker(host, token, target, queueId, songIds[0], mode);
    const currentSong = result.data?.current_song;
    if (currentSong?.id !== songIds[0]) throw new NeteaseError('speaker_track_mismatch');
    return currentSong;
  });
  queuePlayback = operation.then(() => {}, () => {});
  return operation;
}

async function prepareRadioTrack(requestedId?: number) {
  const track = await nextRadioSong(requestedId);
  if (!track) return undefined;
  const [songId] = await saveAccountTracks([track]);
  return { ...track, songId };
}

async function getSavedOwnPlaylist(id: number) {
  const savedId = await load<number>(OWN_PLAYLISTS_KEY + ':' + id);
  const saved = savedId && await songloft.playlists.getById(savedId);
  return saved && saved.description === '网易云音乐歌单 ID ' + id ? saved : undefined;
}

async function saveOwnPlaylist(id: number) {
  const cloud = await loadCloudPlaylist(id);
  if (!cloud) throw new NeteaseError('playlist_not_found');
  // Subscribed playlists mirror cloud metadata. Entitlement and audio quality are
  // checked at playback, so refreshing many subscriptions need not probe every song.
  const tracks = cloud.list.kind === 'favorites' ? cloud.songs : await filterPlayableTracks(cloud.songs);
  if (!tracks.length && cloud.list.kind !== 'favorites') throw new NeteaseError('playlist_no_playable_tracks');
  const ordered = await saveAccountTracks(tracks);
  const saved = await getSavedOwnPlaylist(id);
  const description = '网易云音乐歌单 ID ' + id;
  const list = saved ?? await songloft.playlists.create({
      name: '网易云 · ' + cloud.list.name, type: 'normal', description, coverUrl: cloud.list.cover,
    });
  if (!saved) {
    await songloft.storage.set(OWN_PLAYLISTS_KEY + ':' + id, list.id);
  }
  const matches = async () => {
    const songs = await songloft.playlists.getSongs(list.id, { limit: ordered.length + 1 });
    return songs.length === ordered.length && songs.every((track, index) => track.id === ordered[index]);
  };
  if (!(await matches())) {
    await replacePlaylist(list.id, ordered);
    if (!(await matches())) throw new NeteaseError('playlist_readback_mismatch');
  }
  return { id: list.id, songs: new Map(tracks.map((track, index) => [track.id, ordered[index]])) };
}

function prepareOwnPlaylist(id: number) {
  const pending = preparedPlaylists.get(id);
  if (pending) return pending;
  const task = saveOwnPlaylist(id).finally(() => {
    if (preparedPlaylists.get(id) === task) preparedPlaylists.delete(id);
  });
  preparedPlaylists.set(id, task);
  return task;
}

async function ownPlayback(id: number, songId?: number) {
  const playlist = (await listCloudPlaylists()).find(list => list.id === id);
  if (!playlist) throw new NeteaseError('playlist_not_found');
  if (playlist.kind === 'favorites') {
    const saved = await getSavedOwnPlaylist(id);
    const first = await loadCloudPlaylist(id, true);
    const tracks = first?.songs ?? [];
    const candidates = songId === undefined ? tracks : tracks.filter(track => track.id === songId);
    for (let offset = 0; offset < candidates.length; offset += 20) {
      const batch = candidates.slice(offset, offset + 20);
      const playable = (await filterPlayableTracks(batch))[0];
      if (!playable) continue;
      const key = 'netease-own:' + playable.id;
      if (saved) {
        const song = (await songloft.playlists.getSongs(saved.id, { limit: saved.song_count }))
          .find(track => track.dedup_key === key);
        if (song) return { playlistId: saved.id, start: song.id };
      }
      const prepared = await prepareOwnPlaylist(id);
      const start = prepared.songs.get(playable.id);
      if (start) return { playlistId: prepared.id, start };
    }
    throw new NeteaseError(songId === undefined ? 'playlist_no_playable_tracks' : 'playlist_track_unavailable');
  }
  const saved = await getSavedOwnPlaylist(id);
  if (saved?.song_count) {
    const songs = await songloft.playlists.getSongs(saved.id, {
      limit: songId === undefined ? 1 : saved.song_count,
    });
    const song = songId === undefined ? songs[0] : songs.find(track => track.dedup_key === 'netease-own:' + songId);
    if (song) {
      const neteaseId = Number(song.dedup_key?.match(/^netease-own:(\d+)$/)?.[1]);
      if (Number.isSafeInteger(neteaseId) && neteaseId > 0) void resolveSearchUrl(neteaseId).catch(() => {});
      return { playlistId: saved.id, start: songId === undefined ? undefined : song.id };
    }
  }
  const prepared = await prepareOwnPlaylist(id);
  return { playlistId: prepared.id, start: songId === undefined ? undefined : prepared.songs.get(songId) };
}

function syncAccountPlaylists(force = false) {
  if (playlistSync.running) return;
  const now = Date.now();
  if (!force && (now - lastPlaylistSync < OWN_SYNC_INTERVAL || now - lastPlaylistSyncAttempt < OWN_SYNC_RETRY)) return;
  lastPlaylistSyncAttempt = now;
  const currentGeneration = playlistSyncGeneration;
  playlistSync = { ...emptyPlaylistSync(), running: true };
  void (async () => {
    try {
      const playlists = await listCloudPlaylists(true);
      playlistSync.total = playlists.length;
      for (const playlist of playlists) {
        if (!initialized || currentGeneration !== playlistSyncGeneration) return;
        try {
          await prepareOwnPlaylist(playlist.id);
          playlistSync.synced++;
        } catch (error) {
          playlistSync.failed.push(playlist.name);
          const reason = error instanceof NeteaseError ? String(error.code) : 'songloft_sync_failed';
          playlistSync.reasons[reason] = (playlistSync.reasons[reason] || 0) + 1;
        }
      }
      if (initialized && currentGeneration === playlistSyncGeneration && !playlistSync.failed.length) {
        await songloft.storage.set(OWN_SYNC_KEY, Date.now());
        lastPlaylistSync = Date.now();
      }
    } catch (error) {
      playlistSync.error = error instanceof NeteaseError ? String(error.code) : 'sync_failed';
    } finally {
      playlistSync.running = false;
    }
  })();
}

async function resolveSpeaker() {
  const { host, token } = await hostSession();
  const response = await api(host, token, MIOT + '/mina/devices', undefined, 'GET');
  const groups: Account[] = response.data;
  const candidates = groups.flatMap(group => group.devices.filter(device => device.managed && device.deviceID)
    .map(device => ({ group, device })));
  const selected = candidates.filter(({ group, device }) => device.deviceID === group.last_selected_device_id);
  const targets = (selected.length === 1 ? selected : candidates).map(({ group, device }) => ({
    account_id: group.account_id, device_id: device.deviceID, name: device.name,
  }));
  return { host, token, targets };
}

async function playOnSpeaker(start: (context: { host: string; token: string; target: Target }) => Promise<{
  title: string; artist?: string;
} | undefined>, { host, token, targets }: Awaited<ReturnType<typeof resolveSpeaker>>) {
  if (!targets.length) return reply({ error: 'speaker_missing' }, 409);
  if (targets.length > 1) return reply({ error: 'speaker_ambiguous' }, 409);
  const currentSong = await start({ host, token, target: targets[0] });
  return reply({ accepted: true, speaker: targets[0].name, currentSong });
}

function parseSearchRequest(raw: string | Uint8Array | undefined) {
  if (!raw || raw.length > 2048) return undefined;
  try {
    return JSON.parse(typeof raw === 'string' ? raw : new TextDecoder().decode(raw));
  } catch {
    return undefined;
  }
}

async function searchTopOne(request: { body?: string | Uint8Array; headers?: Record<string, string> }) {
  const input = parseSearchRequest(request.body);
  const keyword = typeof input?.keyword === 'string' ? input.keyword.trim() : '';
  if (!keyword || keyword.length > 100) return reply({ code: 400, msg: 'invalid_keyword', data: null });
  const part = (value: unknown) => typeof value === 'string' ? value.trim().slice(0, 100) : undefined;
  try {
    const hit = await withCloudDeadline(findCloudVoiceSong(keyword, {
      title: part(input.hint?.title), artist: part(input.hint?.artist),
    }), 5500);
    if (!hit) return reply({ code: 404, msg: 'no_match_with_full_audio', data: null });
    const { song, url } = hit;
    const resolveLater = Object.entries(request.headers || {}).some(([key, value]) =>
      key.toLowerCase() === 'x-songloft-resolve-url' && value === 'false',
    );
    return reply({
      code: 0, msg: 'ok',
      data: {
        title: song.title, artist: song.artist, album: song.album, duration: song.duration, cover_url: song.cover,
        ...(resolveLater ? {
          plugin_entry_path: 'daily-recommendation', source_data: { id: song.id, kind: 'voice-search' },
          dedup_key: 'netease-own:' + song.id,
        } : { url }),
      },
    });
  } catch {
    return reply({ code: 503, msg: 'netease_unavailable', data: null });
  }
}

async function registerVoiceSearch(attempt = 1) {
  if (!initialized || typeof songloft.comm?.call !== 'function') return;
  try {
    const result = await songloft.comm.call('miot', 'register-search-provider', {
      name: '网易云音乐', searchPath: '/api/search/topone',
    }, 3000);
    if (result?.success !== true || !result.data?.ok) throw new Error('provider_registration_failed');
  } catch {
    if (initialized && attempt < 4) providerRetry = setTimeout(() => { void registerVoiceSearch(attempt + 1); }, 3000);
  }
}

async function managementData() {
  const netease = cloudStatus();
  const nas = playlist;
  const read = async (id?: number) => id == null ? [] :
    (await songloft.playlists.getSongs(id, { limit: 51, sort: 'position', order: 'asc' }))
      .map(({ id, title, artist, album, duration, cover_url }) => ({ id, title, artist, album, duration, cover: cover_url }));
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
      if (source === 'netease') await startNetEaseDaily(host, token, msg, playlistId);
      else await startSpeaker(host, token, msg, playlistId);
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
  if (cloudStatus().authorized) syncAccountPlaylists();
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
  lastPlaylistSync = await load<number>(OWN_SYNC_KEY) || 0;
  await initCloud();
  initialized = true;
  songloft.events.onPlayEvent(async event => {
    if (event.song.type === 'local' && (event.type === 'finish' || event.type === 'skip')) {
      record(event.song.id, event.type);
    }
  });
  maintenance = setInterval(maintain, 60_000);
  void registerVoiceSearch();
  songloft.comm?.onMessage?.('next-netease-fm', async (_payload, from) => {
    if (from !== 'miot') return {};
    try {
      return { song: await prepareRadioTrack() };
    } catch {
      return {};
    }
  });
  maintain();
};

globalThis.onDeinit = async () => {
  initialized = false;
  generation++;
  if (retry != null) clearTimeout(retry);
  if (maintenance != null) clearInterval(maintenance);
  if (providerRetry != null) clearTimeout(providerRetry);
  const connection = socket;
  socket = undefined;
  if (connection) connection.close();
  songloft.events.offPlayEvent?.();
  await activityWrite.catch(() => {});
};

globalThis.onHTTPRequest = async request => {
  if (request.path === '/api/search/topone' && request.method === 'POST') return searchTopOne(request);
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
      let songId: unknown;
      try {
        const text = typeof raw === 'string' ? raw : String.fromCharCode(...raw);
        const input = JSON.parse(text);
        source = input?.source;
        songId = input?.songId;
      } catch {
        return reply({ error: 'invalid_source' }, 400);
      }
      if (source !== 'netease' && source !== 'nas') return reply({ error: 'invalid_source' }, 400);
      if (songId !== undefined && (typeof songId !== 'number' || !Number.isSafeInteger(songId) || songId <= 0)) {
        return reply({ error: 'invalid_track' }, 400);
      }
      return await managePlay(source, songId);
    }
    if (request.path === '/netease/login/start' && request.method === 'POST') {
      const challenge = await startCloudLogin();
      return reply({ ...challenge, matrix: encodeQr(challenge.url) });
    }
    if (request.path === '/netease/login/check' && request.method === 'POST') {
      const state = await pollCloudLogin();
      if (state === 'authorized') {
        playlistSyncGeneration++;
        lastPlaylistSync = lastPlaylistSyncAttempt = 0;
        await songloft.storage.set(OWN_SYNC_KEY, 0);
        preparedPlaylists.clear();
        syncAccountPlaylists();
        void prepareCloud(replacePlaylist, true);
      }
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
      const songs = await searchCloud(keyword);
      if (songs[0]) void resolveSearchUrl(songs[0].id).catch(() => {});
      return reply({ songs });
    }
    if (request.path === '/netease/quality' && request.method === 'POST') {
      const ids = parseSearchRequest(request.body)?.ids;
      if (!Array.isArray(ids) || ids.length > 24 ||
          !ids.every(id => Number.isSafeInteger(id) && id > 0)) return reply({ error: 'invalid_tracks' }, 400);
      const streams = await resolveSearchStreams(ids);
      const tracks = [...streams].flatMap(([id, { format, bitrate }]) =>
        format ? [{ id, format, bitrate }] : []);
      return reply({ tracks });
    }
    if (request.path === '/netease/playlists' && request.method === 'GET') {
      return reply({ playlists: await listCloudPlaylists() });
    }
    if (request.path === '/netease/playlists/detail' && request.method === 'GET') {
      const id = Number(new URLSearchParams(request.query || '').get('id'));
      if (!Number.isSafeInteger(id) || id <= 0) return reply({ error: 'invalid_playlist' }, 400);
      const detail = await loadCloudPlaylist(id, true);
      return detail ? reply(detail) : reply({ error: 'playlist_not_found' }, 404);
    }
    if (request.path === '/netease/playlists/play' && request.method === 'POST') {
      const { id, songId } = parseSearchRequest(request.body) || {};
      if (!Number.isSafeInteger(id) || id <= 0) return reply({ error: 'invalid_playlist' }, 400);
      if (songId !== undefined && (!Number.isSafeInteger(songId) || songId <= 0)) return reply({ error: 'invalid_track' }, 400);
      const [{ playlistId, start }, speaker] = await Promise.all([ownPlayback(id, songId), resolveSpeaker()]);
      if (songId !== undefined && start === undefined) return reply({ error: 'playlist_track_unavailable' }, 409);
      return await playOnSpeaker(async ({ host, token, target }) => {
        return (await startSpeaker(host, token, target, playlistId, start)).data?.current_song;
      }, speaker);
    }
    if (request.path === '/netease/playlists/sync') {
      if (request.method === 'POST') syncAccountPlaylists(true);
      if (request.method === 'POST' || request.method === 'GET') return reply(playlistSync);
    }
    if (request.path === '/netease/radio' && request.method === 'GET') {
      return reply({ songs: await listRadioSongs() });
    }
    if (request.path === '/music-source/roam' && request.method === 'POST') {
      const exclude = parseSearchRequest(request.body)?.excludeSongIds;
      if (!Array.isArray(exclude) || exclude.length > 50 ||
          !exclude.every(id => Number.isSafeInteger(id) && id > 0)) {
        return reply({ error: 'invalid_tracks' }, 400);
      }
      const blocked = new Set(exclude);
      const tracks = [];
      for (let i = 0; i < 3; i++) {
        const track = await nextRadioSong();
        if (!track) break;
        tracks.push(track);
      }
      const songIds = tracks.length ? await saveAccountTracks(tracks) : [];
      return reply({ songIds: songIds.filter(id => !blocked.has(id)) });
    }
    if (request.path === '/music-source/artist-portraits' && request.method === 'POST') {
      const names = parseSearchRequest(request.body)?.names;
      if (!Array.isArray(names) || names.length > 6 ||
          !names.every(name => typeof name === 'string' && name.trim() && name.length <= 100)) {
        return reply({ error: 'invalid_artist_names' }, 400);
      }
      return reply({ portraits: await artistPortraits([...new Set(names.map(name => name.trim()))]) });
    }
    if (request.path === '/netease/radio/play' && request.method === 'POST') {
      const input = request.body ? parseSearchRequest(request.body) : {};
      const requestedId = input?.songId;
      if (!input || (requestedId !== undefined && (!Number.isSafeInteger(requestedId) || requestedId <= 0))) {
        return reply({ error: 'invalid_track' }, 400);
      }
      const [speaker, managed] = await Promise.all([resolveSpeaker(), supportsNetEaseQueue()]);
      return await playOnSpeaker(async ({ host, token, target }) => {
        if (!managed) {
          return castManagedQueue(host, token, target, RADIO_QUEUE, async () => {
            const song = await nextRadioSong(requestedId);
            if (!song) throw new NeteaseError('radio_no_full_audio');
            const upcoming = await listRadioSongs().catch(() => []);
            return saveAccountTracks([song, ...upcoming]);
          }, 'order');
        }
        const song = await prepareRadioTrack(requestedId);
        if (!song) throw new NeteaseError('radio_no_full_audio');
        const result = await songloft.comm.call('miot', 'play-netease-radio', {
          ...target, ...song,
        }, 16000);
        if (result?.success !== true || !result.data?.ok) throw new Error('speaker_play_failed');
        return result.data.currentSong;
      }, speaker);
    }
    if (request.path === '/netease/play' && request.method === 'POST') {
      const input = parseSearchRequest(request.body);
      const id = input?.id;
      const target = input?.target;
      if (!Number.isSafeInteger(id) || id <= 0 || !['browser', 'player', 'speaker'].includes(target)) {
        return reply({ error: 'invalid_track' }, 400);
      }
      if (target !== 'browser' && (typeof input.track?.title !== 'string' || !input.track.title.trim())) {
        return reply({ error: 'missing_track_metadata' }, 400);
      }
      const [stream, speaker] = await Promise.all([
        resolveSearchStream(id),
        target === 'speaker' ? resolveSpeaker() : undefined,
      ]);
      if (!stream) return reply({ error: 'full_stream_unavailable' }, 404);
      if (target === 'browser') {
        const { url, level, bitrate, format } = stream;
        return reply({ url, level, bitrate, format });
      }
      const text = (value: unknown) => typeof value === 'string' ? value.trim().slice(0, 200) : '';
      const track = {
        id, title: text(input.track.title), artist: text(input.track.artist), album: text(input.track.album),
        cover: musicUrl(input.track.cover), duration: Math.max(0, Number(input.track.duration) || 0), vip: false,
      };
      if (target === 'player') {
        const [songId] = await saveAccountTracks([track]);
        return reply({ songId });
      }
      return await playOnSpeaker(({ host, token, target }) =>
        castManagedQueue(host, token, target, SEARCH_QUEUE, () => saveAccountTracks([track]), 'singlePlay'), speaker!);
    }
    if (request.path === '/api/music/url' && request.method === 'POST') {
      const raw = request.body;
      if (!raw || raw.length > 10000) return reply({ error: 'missing_source_data' }, 400);
      const body = JSON.parse(typeof raw === 'string' ? raw : String.fromCharCode(...raw));
      const source = typeof body.source_data === 'string' ? JSON.parse(body.source_data) : body.source_data;
      const id = Number(source?.id);
      if (!Number.isSafeInteger(id) || id <= 0) return reply({ error: 'invalid_track' }, 400);
      const url = source?.kind === 'voice-search' || source?.kind === 'account-track'
        ? await resolveSearchUrl(id) : (await resolveCloudUrl(id)) ?? (await resolveSearchUrl(id));
      return url ? reply({ url }) : reply({ error: 'source_unavailable' }, 404);
    }
  } catch (error) {
    if (error instanceof NeteaseError && error.code === 'login_required') return reply({ error: error.code }, 401);
    return reply({ error: error instanceof NeteaseError ? String(error.code) : 'request_failed' }, 502);
  }
  return reply({ error: 'not_found' }, 404);
};
