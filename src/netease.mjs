import { ecb } from '@noble/ciphers/aes.js';
import { md5 } from '@noble/hashes/legacy.js';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';
import {
  artistFromMultipleRecordings, artistNameKey, durationsMatch, primaryCredit, recordingMatches,
  recordingSamples, titlesMatch, uniqueArtist,
} from './artist-identity.mjs';
import { searchApplePortrait, verifiedApplePortrait } from './apple-portrait.mjs';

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

const miserableFaithNames = new Set(['痛仰', '痛仰乐队', '痛苦的信仰', 'miserable faith']);
const miserableFaithPortrait = 'https://panda7.sakura.ne.jp/prhome/wp-content/uploads/2024/11/%E7%97%9B%E4%BB%B0_-ArtistPhoto-1024x683.jpg';
const bobbyChenApplePortrait = 'https://is1-ssl.mzstatic.com/image/thumb/Features126/v4/49/8f/0e/498f0e9a-43e4-caed-7d09-b5ff9c4e4ce8/mzl.cggrafor.jpg/400x400bb.jpg';
const bobbyChenSpotifyPortrait = 'https://image-cdn-fa.spotifycdn.com/image/ab67616100005174bfbfc8d2eb9d49de7e779823';
const songDongyeApplePortrait = 'https://is1-ssl.mzstatic.com/image/thumb/Features125/v4/c6/3e/a4/c63ea474-5fd9-acbe-4494-d83fc3e1c9ba/pr_source.png/400x400bb.jpg';
const songDongyeSpotifyPortrait = 'https://image-cdn-fa.spotifycdn.com/image/ab676161000051747133318e8cb780cc38c87768';
const zhangWeiweiPortrait = 'https://is1-ssl.mzstatic.com/image/thumb/Features126/v4/1d/10/02/1d1002b9-593b-0769-52f1-da3690d01c37/mzl.ourxehwp.jpg/400x400bb.jpg';
const liZhiPortrait = 'https://is1-ssl.mzstatic.com/image/thumb/Features125/v4/e4/43/3c/e4433cb5-10ac-3b04-5b0e-539e2c6bf275/mzl.kinvoest.jpg/400x400bb.jpg';
const liZhiRecordings = [
  { title: '被禁忌的游戏', album: '被禁忌的游戏' },
  { title: '黑色信封', album: '被禁忌的游戏' },
  { title: '和你在一起', album: '这个世界会好吗' },
  { title: '天空之城', album: '我爱南京' },
];
const verifiedRecordingPortraits = new Map([
  ['左小祖咒', {
    url: 'https://www.chinesenewart.com/chinese-artists17/zuoxiaozuzhou.jpg',
    recordings: [
      { title: '爱情的枪', album: '家在北极村' },
      { title: '加格达奇的夜车', album: '家在北极村' },
    ],
  }],
  ['李宗盛', {
    url: 'https://is1-ssl.mzstatic.com/image/thumb/AMCArtistImages221/v4/18/00/86/180086c6-e8a8-a0ba-9f05-35aa1b5fec2b/ami-identity-c8a9847a654b4bf6efe77f7f3acdbde1-2025-05-07T06-04-29.911Z_cropped.png/400x400bb.jpg',
    recordings: [
      { title: '当爱已成往事', album: '滚石香港黄金十年 - 李宗盛精选' },
      { title: '寂寞难耐', album: '生命中的精灵' },
    ],
  }],
  ['叶德娴', {
    url: 'https://is1-ssl.mzstatic.com/image/thumb/Features115/v4/dc/79/42/dc7942f1-eafc-2bb7-fd9a-ae7b7dcc37bc/mzl.prsvciyv.jpg/400x400bb.jpg',
    recordings: [{ title: '赤子', album: '皇后大道东' }],
  }],
  ['娃娃', {
    url: 'https://is1-ssl.mzstatic.com/image/thumb/Features115/v4/9b/81/0c/9b810cba-1388-6063-0a23-916606cd8212/mzl.znemqktt.jpg/400x400bb.jpg',
    recordings: [{ title: '赤子', album: '原乡' }],
  }],
]);
const stockPortraits = new Set(['18686200114669622', '5639395138885805']);

function artworkKey(url) {
  return musicUrl(url).split(/[?#]/)[0].split('/').at(-1)?.replace(/\.[a-z0-9]+$/i, '');
}

function creditedArtist(track, name) {
  const artists = track.ar || track.artists || [];
  const key = artistNameKey(name);
  const exact = artists.find(artist => artistNameKey(artist.name) === key);
  if (exact) return exact;
  const lead = primaryCredit(name);
  if (lead !== name && artistNameKey(artists[0]?.name) === artistNameKey(lead)) return artists[0];
}

async function findCreditedSongs(name, librarySongs, session) {
  const ids = [...new Set(librarySongs.map(song => song.sourceId)
    .filter(id => Number.isSafeInteger(id) && id > 0))].slice(0, 8);
  if (ids.length) {
    const detail = await post('/api/v3/song/detail', {
      c: JSON.stringify(ids.map(id => ({ id }))),
    }, session, [200], 1500).catch(() => ({}));
    const songs = (Array.isArray(detail.songs) ? detail.songs : [])
      .filter(song => ids.includes(song.id) && creditedArtist(song, name));
    if (songs.length) return songs;
  }
  const results = await Promise.allSettled(recordingSamples(librarySongs).map(async song => {
    const data = await post('/api/cloudsearch/pc', {
      s: song.title + ' ' + (primaryCredit(name) || name), type: 1, limit: 12, offset: 0, total: true,
    }, session, [200], 1500);
    const tracks = Array.isArray(data.result?.songs) ? data.result.songs : [];
    return tracks.flatMap(track => {
      const artist = creditedArtist(track, name);
      if (!artist || !titlesMatch(song.title, track.name)) return [];
      const duration = Number(track.dt || track.duration || 0) / 1000;
      const credit = (track.ar || track.artists || []).map(artist => artist.name).join(' & ');
      const exact = recordingMatches(song, track.name, track.al?.name || track.album?.name, credit, duration);
      return exact || durationsMatch(song.duration, duration) ? [{ track, artist, title: song.title, exact }] : [];
    });
  }));
  const matches = results.flatMap(result => result.status === 'fulfilled' ? result.value : []);
  const exact = matches.filter(match => match.exact);
  if (exact.length) return exact.map(match => match.track);
  const artist = artistFromMultipleRecordings(matches);
  return artist ? matches.filter(match => match.artist.id === artist.id).map(match => match.track) : [];
}

async function neteasePortrait(name, librarySongs, session) {
  const songs = await findCreditedSongs(name, librarySongs, session);
  const artist = uniqueArtist(songs.map(song => creditedArtist(song, name)));
  if (!artist) return '';
  const detail = await post('/api/artist/head/info/get', { id: artist.id }, session, [200], 1500);
  const profile = detail.data?.artist;
  if (profile?.id != null && Number(profile.id) !== artist.id) return '';
  const avatar = musicUrl(profile?.avatar);
  const key = artworkKey(avatar);
  if (!key || stockPortraits.has(key)) return '';
  const covers = [
    ...songs.map(song => song.al?.picUrl || song.album?.picUrl),
    ...librarySongs.flatMap(song => [song.cover, song.sourceCover]),
  ];
  return covers.some(cover => artworkKey(cover) === key) ? '' : avatar;
}

export async function searchArtistPortrait(name, session, lookupSongs = async () => []) {
  const lead = primaryCredit(name);
  const leadKey = artistNameKey(lead);
  if (!leadKey) return '';
  if (leadKey === 'bobby chen') return verifiedPortrait(bobbyChenApplePortrait, bobbyChenSpotifyPortrait);
  if (leadKey === '宋冬野') return verifiedPortrait(songDongyeApplePortrait, songDongyeSpotifyPortrait);
  if (leadKey === '张玮玮') return zhangWeiweiPortrait;
  if (miserableFaithNames.has(leadKey)) return miserableFaithPortrait;

  const knownPortrait = await verifiedApplePortrait(lead);
  if (knownPortrait) return knownPortrait;
  const librarySongs = await lookupSongs(name);
  const verified = verifiedRecordingPortraits.get(leadKey);
  if (verified && librarySongs.some(song =>
    verified.recordings.some(reference => recordingMatches(reference, song.title, song.album))
  )) return verified.url;
  if (leadKey === '李志' && librarySongs.some(song =>
    liZhiRecordings.some(reference => recordingMatches(reference, song.title, song.album))
  )) return liZhiPortrait;

  const credit = recordedPortrait(name, librarySongs, session);
  if (artistNameKey(name) === leadKey) return credit;

  // A collaborator's own releases can identify the singer when platforms list
  // different releases or artist order for a duet. Keep exact group matches first.
  const leadPortrait = lookupSongs(lead, { preferSolo: true })
    .then(songs => recordedPortrait(lead, songs, { ...session, cookies: { ...session.cookies } }));
  const [credited, primary] = await Promise.allSettled([credit, leadPortrait]);
  if (credited.status === 'fulfilled' && credited.value) return credited.value;
  if (primary.status === 'fulfilled' && primary.value) return primary.value;
  if (credited.status === 'rejected') throw credited.reason;
  if (primary.status === 'rejected') throw primary.reason;
  return '';
}

async function recordedPortrait(name, librarySongs, session) {
  const apple = await searchApplePortrait(name, librarySongs).catch(() => '');
  return apple || neteasePortrait(name, librarySongs, session);
}

async function verifiedPortrait(apple, fallback) {
  const response = await fetch(apple, {
    method: 'HEAD', headers: { 'X-Fetch-Timeout-Ms': '1600' },
  }).catch(() => null);
  return response?.ok ? apple : fallback;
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
