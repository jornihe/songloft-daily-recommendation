import { ecb } from '@noble/ciphers/aes.js';
import { md5 } from '@noble/hashes/legacy.js';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';

const WEB_ORIGIN = 'https://music.163.com';
const API_ORIGIN = 'https://interfacepc.music.163.com';
const CLIENT_VERSION = '3.1.17.204416';
const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
  'Chrome/91.0.4472.164 Safari/537.36 NeteaseMusicDesktop/' + CLIENT_VERSION;
// Public client protocol constant. A logged-in request still needs the user's session.
const PROTOCOL_KEY = utf8ToBytes('e82ckenh8dichen8');
const COOKIE_NAMES = ['MUSIC_U', '__csrf', 'NMTID'];
const STEREO_LEVELS = ['jymaster', 'hires', 'lossless', 'exhigh', 'higher', 'standard'];

export function readSessionCookies(headers, previous = {}) {
  const next = { ...previous };
  const lines = typeof headers.getSetCookie === 'function'
    ? headers.getSetCookie()
    : (headers.get('set-cookie') || '').split(/,(?=\s*[^ ,;=]+=)/);
  for (const line of lines) {
    const pair = /^\s*([^=;]+)=([^;]*)/.exec(line);
    if (!pair || !COOKIE_NAMES.includes(pair[1])) continue;
    const maxAge = /;\s*max-age=(-?\d+)/i.exec(line);
    const expires = /;\s*expires=([^;]+)/i.exec(line);
    const expired = maxAge ? Number(maxAge[1]) <= 0 : expires && Date.parse(expires[1]) <= Date.now();
    if (!pair[2] || expired) delete next[pair[1]];
    else if (/^[^\s;,]+$/.test(pair[2])) next[pair[1]] = pair[2];
  }
  return next;
}

function encryptedPayload(path, input) {
  const text = JSON.stringify(input);
  const digest = bytesToHex(md5(utf8ToBytes('nobody' + path + 'use' + text + 'md5forencrypt')));
  const data = utf8ToBytes([path, text, digest].join('-36cd479b6b5-'));
  return bytesToHex(ecb(PROTOCOL_KEY).encrypt(data)).toUpperCase();
}

export class NeteaseError extends Error {
  constructor(code) {
    super('NetEase request returned ' + code);
    this.code = code;
  }
}

async function post(path, body, session, acceptedCodes = [200], timeout = 7000) {
  const timestamp = Date.now();
  const header = {
    os: 'pc', osver: 'Microsoft-Windows-10-Professional-build-19045-64bit',
    appver: CLIENT_VERSION, versioncode: '140', channel: 'netease',
    resolution: '1920x1080', mobilename: '', buildver: String(Math.floor(timestamp / 1000)),
    requestId: `${timestamp}_${String(Math.floor(Math.random() * 1000)).padStart(4, '0')}`,
    deviceId: session.deviceId, __csrf: '',
    ...session.cookies,
  };
  const response = await fetch(API_ORIGIN + path.replace(/^\/api\//, '/eapi/'), {
    method: 'POST', redirect: 'error',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      'User-Agent': USER_AGENT,
      Referer: WEB_ORIGIN + '/',
      Cookie: Object.entries(header).map(([name, value]) => name + '=' + encodeURIComponent(value)).join('; '),
      'X-Fetch-Timeout-Ms': String(timeout),
    },
    body: 'params=' + encryptedPayload(path, { ...body, header, e_r: false }),
  });
  if (!response.ok) throw new NeteaseError(response.status);
  const result = await response.json();
  const code = Number(result?.code);
  if (!acceptedCodes.includes(code)) throw new NeteaseError(code || 'invalid_response');
  session.cookies = readSessionCookies(response.headers, session.cookies);
  return result;
}

export function createDeviceId() {
  return Array.from({ length: 52 }, () => Math.floor(Math.random() * 16).toString(16)).join('').toUpperCase();
}

export async function beginLogin(deviceId) {
  const session = { deviceId, cookies: {} };
  const result = await post('/api/login/qrcode/unikey', { type: 3 }, session);
  if (typeof result.unikey !== 'string' || !/^[\w.-]{8,512}$/.test(result.unikey)) {
    throw new NeteaseError('invalid_login_key');
  }
  return { session, key: result.unikey, url: WEB_ORIGIN + '/login?codekey=' + encodeURIComponent(result.unikey) };
}

export async function checkLogin(challenge) {
  const result = await post('/api/login/qrcode/client/login', {
    key: challenge.key, type: 3,
  }, challenge.session, [800, 801, 802, 803]);
  if (result.code === 803 && !challenge.session.cookies.MUSIC_U) {
    throw new NeteaseError('missing_login_session');
  }
  return result.code;
}

export function musicUrl(value) {
  if (typeof value !== 'string') return '';
  const https = value.replace(/^http:\/\//i, 'https://');
  return /^https:\/\/(?:[a-z\d-]+\.)*(?:music\.126\.net|music\.163\.com)\/[a-z\d/?&_%=+.,~#:-]+$/i.test(https)
    ? https : '';
}

function trackList(items, limit) {
  return items.slice(0, limit).flatMap(item => {
    if (!Number.isSafeInteger(item?.id) || item.id <= 0 || typeof item.name !== 'string' || !item.name.trim()) return [];
    return [{
      id: item.id, title: item.name, artist: (item.ar || item.artists || []).map(artist => artist.name).filter(Boolean).join(' & '),
      album: item.al?.name || item.album?.name || '', duration: Number(item.dt || item.duration || 0) / 1000,
      cover: musicUrl(item.al?.picUrl || item.album?.picUrl),
      vip: item.fee === 1,
    }];
  });
}

export async function dailySongs(session) {
  const data = await post('/api/v3/discovery/recommend/songs', {}, session, [200], 5000);
  if (!Array.isArray(data.data?.dailySongs)) throw new NeteaseError('recommendation_unavailable');
  return trackList(data.data.dailySongs, 50);
}

export async function searchSongs(keyword, session) {
  const data = await post('/api/cloudsearch/pc', {
    s: keyword, type: 1, limit: 24, offset: 0, total: true,
  }, session);
  if (!data.result || (data.result.songs != null && !Array.isArray(data.result.songs))) {
    throw new NeteaseError('search_unavailable');
  }
  return trackList(data.result.songs || [], 24);
}

function artistNameKey(name) {
  return typeof name === 'string' ? name.normalize('NFKC').trim().toLowerCase().replace(/\s+/g, ' ') : '';
}

const bobbyChenNames = new Set(['陈升', '陈昇', '陳升', '陳昇', 'bobby chen']);
const miserableFaithNames = new Set(['痛仰', '痛仰乐队', '痛仰樂隊', '痛苦的信仰', 'miserable faith']);
const miserableFaithPortrait = 'https://panda7.sakura.ne.jp/prhome/wp-content/uploads/2024/11/%E7%97%9B%E4%BB%B0_-ArtistPhoto-1024x683.jpg';
const liZhiPortrait = 'https://is1-ssl.mzstatic.com/image/thumb/Features125/v4/e4/43/3c/e4433cb5-10ac-3b04-5b0e-539e2c6bf275/mzl.kinvoest.jpg/400x400bb.jpg';
const liZhiRecordings = new Map([
  ['被禁忌的游戏', '被禁忌的游戏'],
  ['黑色信封', '被禁忌的游戏'],
  ['和你在一起', '这个世界会好吗'],
  ['天空之城', '我爱南京'],
]);

function portraitNameKey(name) {
  const key = artistNameKey(name);
  return bobbyChenNames.has(key) ? 'bobby chen' : key;
}

function splitArtistCredit(name) {
  return name.split(/\s*&\s*|\s+(?:feat(?:uring)?|ft)\.?\s+/i).map(part => part.trim()).filter(Boolean);
}

export function artistCreditKey(name) {
  return splitArtistCredit(name).map(artistNameKey).join(' & ');
}

export function hasArtistCredit(credit, name) {
  const key = artistCreditKey(name);
  return artistCreditKey(credit) === key || splitArtistCredit(credit).some(part => artistNameKey(part) === key);
}

function artistHasName(artist, name) {
  const key = portraitNameKey(name);
  return [
    artist?.name, artist?.trans, ...(Array.isArray(artist?.alias) ? artist.alias : []),
    ...(Array.isArray(artist?.transNames) ? artist.transNames : []),
  ].some(alias => {
    const candidate = portraitNameKey(alias);
    return candidate === key ||
      (key.length >= 2 && candidate === key + '乐队') ||
      (candidate.length >= 2 && key === candidate + '乐队');
  });
}

async function findArtists(name, session) {
  const data = await post('/api/cloudsearch/pc', {
    s: name, type: 100, limit: 10, offset: 0, total: true,
  }, session, [200], 2500);
  const artists = Array.isArray(data.result?.artists) ? data.result.artists : [];
  const exact = artists.filter(artist => artistNameKey(artist?.name) === artistNameKey(name));
  return exact.length ? exact : artists.filter(artist => artistHasName(artist, name));
}

function uniqueArtist(artists) {
  const matches = new Map(artists.filter(artist => Number.isSafeInteger(artist.id) && artist.id > 0)
    .map(artist => [artist.id, artist]));
  return matches.size === 1 ? matches.values().next().value : undefined;
}

function artworkKey(url) {
  return musicUrl(url).split(/[?#]/)[0].split('/').at(-1);
}

function portraitUrl(url) {
  const avatar = musicUrl(url);
  return artworkKey(avatar) === '18686200114669622.jpg' ? '' : avatar;
}

async function findCreditedSongs(name, librarySongs, session) {
  const ids = [...new Set(librarySongs.map(song => song.sourceId)
    .filter(id => Number.isSafeInteger(id) && id > 0))].slice(0, 8);
  if (ids.length) {
    const detail = await post('/api/v3/song/detail', {
      c: JSON.stringify(ids.map(id => ({ id }))),
    }, session, [200], 2500);
    const songs = Array.isArray(detail.songs) ? detail.songs.filter(song => ids.includes(song.id)) : [];
    if (songs.length) return songs;
  }
  const results = await Promise.allSettled(librarySongs.slice(0, 2).map(async song => {
    const data = await post('/api/cloudsearch/pc', {
      s: song.title + ' ' + name, type: 1, limit: 12, offset: 0, total: true,
    }, session, [200], 2500);
    return (Array.isArray(data.result?.songs) ? data.result.songs : []).filter(track => {
      if (artistNameKey(track.name) !== artistNameKey(song.title)) return false;
      const album = artistNameKey(track.al?.name || track.album?.name);
      const credits = (track.ar || track.artists || []).map(artist => artist.name).join(' & ');
      return hasArtistCredit(credits, name) ||
        Boolean(album && album === artistNameKey(song.album));
    });
  }));
  return results.flatMap(result => result.status === 'fulfilled' ? result.value : []);
}

export async function searchArtistPortrait(name, session, lookupSongs = async () => []) {
  const credits = splitArtistCredit(name);
  const leadKey = portraitNameKey(credits[0]);
  if (miserableFaithNames.has(leadKey)) return miserableFaithPortrait;

  let librarySongs;
  if (leadKey === '李志') {
    librarySongs = await lookupSongs(name);
    if (librarySongs.some(song => {
      const album = liZhiRecordings.get(artistNameKey(song.title));
      return album && artistNameKey(song.album).split('(')[0].trim() === album;
    })) return liZhiPortrait;
  }

  const matches = await findArtists(leadKey === 'bobby chen' ? 'Bobby Chen' : name, session);
  const direct = uniqueArtist(matches);
  // A single search hit with an almost empty catalog can be a different person
  // with the same name. Confirm it against a song before displaying the avatar.
  if (direct && !(direct.albumSize <= 1)) {
    const avatar = portraitUrl(direct.img1v1Url);
    if (avatar) return avatar;
    const detail = await post('/api/artist/head/info/get', { id: direct.id }, session, [200], 2500);
    return portraitUrl(detail.data?.artist?.avatar);
  }

  librarySongs ??= await lookupSongs(name);
  const songs = await findCreditedSongs(name, librarySongs, session);
  const leadArtists = songs.flatMap(song => {
    const artists = song.ar || song.artists || [];
    if (credits.length > 1) return artists[0] ? [artists[0]] : [];
    const named = artists.find(artist => artistHasName(artist, name));
    return named ? [named] : artists.length === 1 ? artists : [];
  });
  const credited = uniqueArtist(leadArtists);
  if (!credited) {
    if (leadArtists.length || credits.length < 2) return '';
    const lead = uniqueArtist(await findArtists(leadKey === 'bobby chen' ? 'Bobby Chen' : credits[0], session));
    return lead && !(lead.albumSize <= 1) ? portraitUrl(lead.img1v1Url) : '';
  }
  const detail = await post('/api/artist/head/info/get', { id: credited.id }, session, [200], 2500);
  const profile = detail.data?.artist;
  if (!artistHasName(credited, credits[0]) && !artistHasName(profile, credits[0])) return '';
  const avatar = portraitUrl(profile?.avatar);
  const albumCovers = songs.map(song => artworkKey(song.al?.picUrl || song.album?.picUrl));
  return avatar && !albumCovers.includes(artworkKey(avatar)) ? avatar : '';
}

export async function accountPlaylists(session) {
  const account = await post('/api/nuser/account/get', {}, session);
  const uid = Number(account.profile?.userId || account.account?.id);
  if (!Number.isSafeInteger(uid) || uid <= 0) throw new NeteaseError('login_required');
  const lists = new Map();
  const seen = new Set();
  let offset = 0;
  for (;;) {
    const page = await post('/api/user/playlist', { uid, limit: 100, offset, includeVideo: false }, session);
    if (!Array.isArray(page.playlist)) throw new NeteaseError('playlists_unavailable');
    const total = seen.size;
    for (const list of page.playlist) {
      if (!Number.isSafeInteger(list.id) || list.id <= 0 || !list.name || seen.has(list.id)) continue;
      seen.add(list.id);
      const owner = Number(list.creator?.userId ?? list.userId);
      const owned = owner === uid;
      if (!owned && list.subscribed === false) continue;
      if (!owned && !owner && list.subscribed !== true) continue;
      lists.set(list.id, {
        id: list.id, name: list.name, count: Number(list.trackCount || 0),
        cover: musicUrl(list.coverImgUrl), kind: owned ? 'own' : 'favorites',
      });
    }
    if (!page.more || !page.playlist.length || seen.size === total) return [...lists.values()];
    offset += page.playlist.length;
  }
}

export async function playlistTracks(id, session) {
  const result = await post('/api/v6/playlist/detail', { id, n: 100000, s: 0 }, session);
  const playlist = result.playlist;
  if (!Array.isArray(playlist?.tracks)) throw new NeteaseError('playlist_unavailable');
  const songs = new Map(trackList(playlist.tracks, playlist.tracks.length).map(song => [song.id, song]));
  const ids = [...new Set((playlist.trackIds || playlist.tracks).map(song => song.id).filter(id => Number.isSafeInteger(id) && id > 0))];
  const missing = ids.filter(id => !songs.has(id));
  for (let i = 0; i < missing.length; i += 250) {
    const detail = await post('/api/v3/song/detail', {
      c: JSON.stringify(missing.slice(i, i + 250).map(id => ({ id }))),
    }, session);
    if (!Array.isArray(detail.songs)) throw new NeteaseError('playlist_unavailable');
    for (const song of trackList(detail.songs, 250)) songs.set(song.id, song);
  }
  return ids.flatMap(id => songs.has(id) ? [songs.get(id)] : []);
}

export async function personalRadio(session) {
  const result = await post('/api/v1/radio/get', { mode: 'DEFAULT', limit: 3 }, session);
  const songs = Array.isArray(result.data) ? result.data : result.data?.songs;
  if (!Array.isArray(songs)) throw new NeteaseError('radio_unavailable');
  return trackList(songs, 12);
}

export function verifiedAudio(rows, ids, now = Date.now()) {
  const allowed = new Set(ids);
  const result = new Map();
  for (const row of rows) {
    const url = musicUrl(row.url);
    if (!allowed.has(row.id) || !url || row.code !== 200 || row.freeTrialInfo != null || row.freeTrialPrivilege?.cannotListenReason) continue;
    const expires = Math.min(450, Number(row.expi || 450));
    if (expires < 30) continue;
    const stream = { url, until: now + expires * 1000 - 20000 };
    if (STEREO_LEVELS.includes(row.level)) stream.level = row.level;
    if (Number.isSafeInteger(row.br) && row.br > 0) stream.bitrate = row.br;
    if (typeof row.type === 'string' && /^[a-z0-9]{2,8}$/i.test(row.type)) stream.format = row.type.toLowerCase();
    result.set(row.id, stream);
  }
  return result;
}

export async function audioUrls(ids, session) {
  const best = new Map();
  const uniqueIds = [...new Set(ids)];
  const deadline = Date.now() + 4800;
  let lastError;
  for (const [index, level] of STEREO_LEVELS.entries()) {
    const remainingIds = uniqueIds.filter(id => {
      const stream = best.get(id);
      return !stream || (stream.level && STEREO_LEVELS.indexOf(stream.level) > index);
    });
    const timeout = deadline - Date.now();
    if (!remainingIds.length || timeout < 250) break;
    try {
      const response = await post('/api/song/enhance/player/url/v1', {
        ids: JSON.stringify(remainingIds), level, encodeType: index < 3 ? 'flac' : 'mp3',
      }, session, [200], timeout);
      const streams = verifiedAudio(Array.isArray(response.data) ? response.data : [], remainingIds);
      for (const [id, stream] of streams) {
        const previous = best.get(id);
        if (!previous || (stream.level &&
            STEREO_LEVELS.indexOf(stream.level) < STEREO_LEVELS.indexOf(previous.level))) best.set(id, stream);
      }
    } catch (error) {
      lastError = error;
    }
  }
  if (!best.size && lastError) throw lastError;
  return best;
}
