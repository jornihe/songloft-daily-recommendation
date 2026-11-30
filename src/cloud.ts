import { audioUrls, beginLogin, checkLogin, createDeviceId, dailySongs, NeteaseError,
  ownPlaylists, personalRadio, playlistTracks, searchSongs } from './netease.mjs';
import { recommendationDay } from './selection.mjs';
import { voiceSongMatches } from './voice-search.mjs';

const SESSION_KEY = 'netease-session-v1';
const DEVICE_KEY = 'netease-device-v1';
const LIST_KEY = 'netease-playlist-v1';
const NAME = '网易云每日推荐';
const QR_LIFETIME = 180000;
const RECHECK = 240000;

type Session = { deviceId: string; cookies: Record<string, string> };
type CloudList = { playlistId: number; day: string; songIds: number[]; previousIds: number[]; total: number };
type Stream = { url: string; until: number };
type ReplaceSongs = (id: number, ids: number[]) => Promise<void>;

let session: Session | undefined;
let challenge: Awaited<ReturnType<typeof beginLogin>> | undefined;
let challengeUntil = 0;
let loginCheck: Promise<string> | undefined;
let list: CloudList | undefined;
let refresh: Promise<CloudList | undefined> | undefined;
let streamCache = new Map<number, Stream>();
let available = new Set<number>();
let checkedAt = 0;
let backgroundAt = 0;
let selectedAt = 0;
let generation = 0;
let issue = '';
let ownLists: { at: number; data: Awaited<ReturnType<typeof ownPlaylists>> } | undefined;
type OwnTracks = Awaited<ReturnType<typeof playlistTracks>>;
let firstPlaylist: { id: number; count: number; at: number; tracks: Promise<OwnTracks> } | undefined;
type RadioSong = Awaited<ReturnType<typeof personalRadio>>[number];
let radioQueue: { song: RadioSong; stream: Stream }[] = [];
let radioRecent: number[] = [];
let radioLoad: Promise<void> | undefined;

async function load<T>(key: string): Promise<T | undefined> {
  const value = await songloft.storage.get(key);
  return (typeof value === 'string' ? JSON.parse(value) : value) as T | undefined;
}

export async function initCloud() {
  session = await load<Session>(SESSION_KEY);
  list = await load<CloudList>(LIST_KEY);
  available = new Set([...(list?.songIds || []), ...(list?.previousIds || [])]);
}

export function cloudStatus() {
  return {
    authorized: Boolean(session?.cookies.MUSIC_U), issue,
    playlistId: list?.playlistId, date: list?.day, tracks: list?.songIds.length || 0,
    recommended: list?.total || 0, lastCheckedAt: checkedAt || undefined,
    refreshedAt: selectedAt || undefined,
  };
}

export async function startCloudLogin() {
  if (challenge && Date.now() < challengeUntil - 15000) {
    return { url: challenge.url, expiresAt: challengeUntil };
  }
  const savedDevice = await songloft.storage.get(DEVICE_KEY);
  let device = typeof savedDevice === 'string' ? savedDevice : savedDevice?.id;
  if (typeof device !== 'string' || !/^[A-F\d]{52}$/.test(device)) {
    device = createDeviceId();
    await songloft.storage.set(DEVICE_KEY, { id: device });
  }
  challenge = await beginLogin(device);
  challengeUntil = Date.now() + QR_LIFETIME;
  return { url: challenge.url, expiresAt: challengeUntil };
}

export async function pollCloudLogin() {
  if (loginCheck) return loginCheck;
  const pending = challenge;
  if (!pending || Date.now() >= challengeUntil) return 'expired';
  loginCheck = (async () => {
    const code = await checkLogin(pending);
    if (pending !== challenge) return 'expired';
    if (code === 800) {
      challenge = undefined;
      challengeUntil = 0;
      return 'expired';
    }
    if (code === 803) {
      const next = pending.session;
      await songloft.storage.set(SESSION_KEY, next);
      session = next;
      generation++;
      challenge = undefined;
      checkedAt = 0;
      backgroundAt = 0;
      streamCache.clear();
      ownLists = undefined;
      firstPlaylist = undefined;
      radioQueue = [];
      radioRecent = [];
      radioLoad = undefined;
      issue = '';
      return 'authorized';
    }
    return code === 802 ? 'scanned' : 'waiting';
  })().finally(() => { loginCheck = undefined; });
  return loginCheck;
}

function songKey(id: number) {
  return 'netease-daily:' + id;
}

async function updateCloud(replaceSongs: ReplaceSongs, active: Session, epoch: number) {
  const now = Date.now();
  const day = recommendationDay(now);
  const songs = await dailySongs(active);
  if (epoch !== generation) return undefined;
  if (!songs.length) throw new NeteaseError('no_recommendations');
  const ids = [...new Set(songs.map(song => song.id))];
  const urls = await audioUrls(ids, active);
  if (epoch !== generation) return undefined;
  checkedAt = Date.now();
  if (!urls.size) throw new NeteaseError('no_full_length_streams');
  for (const [id, url] of urls) streamCache.set(id, url);

  const filtered = songs.filter((song, index) => urls.has(song.id) && songs.findIndex(item => item.id === song.id) === index);
  const playable = filtered.map(song => song.id);
  if (list?.day === day && list.songIds.length === playable.length &&
      list.songIds.every((id, index) => id === playable[index])) {
    selectedAt = Date.now();
    return list;
  }

  const created = await songloft.songs.create(filtered.map(song => ({
    title: song.title, artist: song.artist, album: song.album,
    coverUrl: song.cover, duration: song.duration,
    sourceData: JSON.stringify({ id: song.id }),
    dedupKey: songKey(song.id),
  })), { probeMetadata: false });
  const songIds = new Map(created.map(song => [song.dedup_key, song.id]));
  const ordered = playable.map(id => songIds.get(songKey(id)));
  if (ordered.some(id => !id)) throw new NeteaseError('songloft_import_incomplete');
  if (epoch !== generation) return undefined;

  const playlists = await songloft.playlists.list();
  const owned = playlists.find(item => item.name === NAME && item.id === list?.playlistId);
  if (!owned && playlists.some(item => item.name === NAME)) throw new NeteaseError('playlist_name_conflict');
  if (!owned) {
    const record = await songloft.playlists.create({
      name: NAME, description: '按网易云账号个人日推的顺序播放可用的完整音源。',
    });
    list = { playlistId: record.id, day: '', songIds: [], previousIds: [], total: 0 };
    await songloft.storage.set(LIST_KEY, list);
  }
  const playlistId = owned?.id ?? list!.playlistId;
  await replaceSongs(playlistId, ordered as number[]);
  const actual = (await songloft.playlists.getSongs(playlistId, { limit: 51 })).map(song => song.id);
  if (actual.length !== ordered.length || actual.some((id, index) => id !== ordered[index])) {
    throw new NeteaseError('playlist_readback_mismatch');
  }
  const next = { playlistId, day, songIds: playable, previousIds: list?.songIds || [], total: ids.length };
  await songloft.storage.set(LIST_KEY, next);
  list = next;
  available = new Set([...next.songIds, ...next.previousIds]);
  for (const id of streamCache.keys()) {
    if (!available.has(id)) streamCache.delete(id);
  }
  selectedAt = Date.now();
  return next;
}

export function prepareCloud(replaceSongs: ReplaceSongs, force = false) {
  const active = session;
  if (!active?.cookies.MUSIC_U) return Promise.resolve(undefined);
  if (refresh) return refresh;
  if (!force && list?.day === recommendationDay(Date.now()) && Date.now() - selectedAt < RECHECK) {
    return Promise.resolve(list);
  }
  backgroundAt = Date.now();
  refresh = updateCloud(replaceSongs, active, generation).then(result => {
    if (result) issue = '';
    return result;
  }).catch(error => {
    // Keep session data private and keep the NAS path available on any cloud failure.
    issue = error instanceof NeteaseError ? String(error.code) : 'network_or_host_error';
    selectedAt = 0;
    return undefined;
  }).finally(() => { refresh = undefined; });
  return refresh;
}

export function maintainCloud(replaceSongs: ReplaceSongs) {
  if (session?.cookies.MUSIC_U && list?.day !== recommendationDay(Date.now()) &&
      Date.now() - backgroundAt >= RECHECK) {
    void prepareCloud(replaceSongs);
  }
}

export async function withCloudDeadline<T>(task: Promise<T>, timeout: number): Promise<T | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      task,
      new Promise<undefined>(resolve => { timer = setTimeout(resolve, timeout); }),
    ]);
  } finally {
    if (timer != null) clearTimeout(timer);
  }
}

function requireSession(): Session {
  if (!session?.cookies.MUSIC_U) throw new NeteaseError('login_required');
  return session;
}

export async function searchCloud(keyword: string) {
  const active = requireSession();
  const songs = await searchSongs(keyword, active);
  if (session !== active || !active.cookies.MUSIC_U) throw new NeteaseError('login_required');
  return songs;
}

export async function listCloudPlaylists(force = false) {
  const active = requireSession();
  if (!force && ownLists && Date.now() - ownLists.at < RECHECK) return ownLists.data;
  const data = await ownPlaylists(active);
  if (session !== active) throw new NeteaseError('login_required');
  ownLists = { at: Date.now(), data };
  return data;
}

export async function loadCloudPlaylist(id: number, cacheFirst = false) {
  const active = requireSession();
  const lists = await listCloudPlaylists();
  const list = lists.find(candidate => candidate.id === id);
  if (session !== active) throw new NeteaseError('login_required');
  if (!list) return undefined;
  const useCache = cacheFirst && lists[0]?.id === id;
  let songs: OwnTracks;
  if (useCache && firstPlaylist?.id === id && firstPlaylist.count === list.count && Date.now() - firstPlaylist.at < RECHECK) {
    songs = await firstPlaylist.tracks;
  } else {
    const tracks = playlistTracks(id, active);
    if (useCache) firstPlaylist = { id, count: list.count, at: Date.now(), tracks };
    try {
      songs = await tracks;
    } catch (error) {
      if (firstPlaylist?.tracks === tracks) firstPlaylist = undefined;
      throw error;
    }
  }
  if (session !== active) throw new NeteaseError('login_required');
  return { list, songs };
}

export async function filterPlayableTracks(songs: Awaited<ReturnType<typeof playlistTracks>>) {
  const active = requireSession();
  const playable = new Set<number>();
  for (let i = 0; i < songs.length; i += 120) {
    const batch = songs.slice(i, i + 120);
    const results = await Promise.all([batch.slice(0, 40), batch.slice(40, 80), batch.slice(80, 120)]
      .map(chunk => audioUrls(chunk.map(song => song.id), active)));
    if (session !== active || !active.cookies.MUSIC_U) throw new NeteaseError('login_required');
    for (const result of results) for (const id of result.keys()) playable.add(id);
  }
  return songs.filter(song => playable.has(song.id));
}

async function fillRadioQueue(active: Session) {
  if (radioQueue.length || session !== active) return;
  if (radioLoad) return radioLoad;
  const request = (async () => {
    for (let attempt = 0; attempt < 2 && !radioQueue.length; attempt++) {
      const pending = (await personalRadio(active)).filter(song => !radioRecent.includes(song.id));
      if (session !== active) return;
      if (!pending.length) continue;
      const urls = await audioUrls(pending.map(song => song.id), active);
      if (session !== active) return;
      radioQueue = pending.flatMap(song => {
        const stream = urls.get(song.id);
        return stream ? [{ song, stream }] : [];
      });
    }
  })();
  radioLoad = request;
  try { await request; }
  finally { if (radioLoad === request) radioLoad = undefined; }
}

export async function listRadioSongs() {
  const active = requireSession();
  await fillRadioQueue(active);
  return session === active ? radioQueue.map(entry => entry.song) : [];
}

export async function nextRadioSong(songId?: number) {
  const active = requireSession();
  for (let attempt = 0; attempt < 3 && session === active; attempt++) {
    await fillRadioQueue(active);
    if (session !== active) return undefined;
    const index = songId ? radioQueue.findIndex(entry => entry.song.id === songId) : 0;
    if (index < 0) throw new NeteaseError('radio_track_changed');
    const entry = radioQueue.splice(0, index + 1).at(-1);
    if (!entry) return undefined;
    radioRecent = [...radioRecent.slice(-23), entry.song.id];
    const current = Date.now() < entry.stream.until ? entry.stream
      : (await audioUrls([entry.song.id], active)).get(entry.song.id);
    if (session !== active) return undefined;
    if (current) return { ...entry.song, url: current.url };
    if (songId) throw new NeteaseError('radio_track_changed');
  }
  return undefined;
}

export async function resolveSearchUrl(id: number) {
  const active = requireSession();
  const stream = (await audioUrls([id], active)).get(id);
  if (session !== active || !active.cookies.MUSIC_U) throw new NeteaseError('login_required');
  return stream?.url;
}

export async function findCloudVoiceSong(keyword: string, hint?: { title?: string; artist?: string }) {
  const active = requireSession();
  const term = [hint?.title || keyword, hint?.artist].filter(Boolean).join(' ');
  const songs = voiceSongMatches(await searchSongs(term, active), keyword, hint);
  const urls = await audioUrls(songs.map(song => song.id), active);
  if (session !== active || !active.cookies.MUSIC_U) return undefined;
  const song = songs.find(candidate => urls.has(candidate.id));
  return song && { song, url: urls.get(song.id).url };
}

export async function resolveCloudUrl(id: number) {
  if (!session?.cookies.MUSIC_U || !Number.isSafeInteger(id) || !available.has(id)) return undefined;
  const cached = streamCache.get(id);
  if (cached && Date.now() < cached.until) return cached.url;
  try {
    const fresh = (await audioUrls([id], session)).get(id);
    if (!fresh) return undefined;
    streamCache.set(id, fresh);
    return fresh.url;
  } catch {
    return undefined;
  }
}
