const host = window.SongloftPlugin;
const get = id => document.getElementById(id);
const dateHeading = get('daily-date');
const signal = get('cloud-signal');
const cloudText = get('cloud-status');
const voiceText = get('voice-status');
const loginButton = get('cloud-login');
const refreshButton = get('cloud-refresh');
const playButton = get('play-list');
const panel = get('daily-songs');
const ownPanel = get('own-songs');
const radioPanel = get('radio-panel');
const radioInfo = get('radio-info');
const radioTracks = get('radio-table');
const radioRows = get('radio-track-rows');
const listInfo = get('list-info');
const tracks = get('track-table');
const rows = get('track-rows');
const empty = get('empty-state');
const emptyMessage = get('empty-message');
const retry = get('retry-page');
const loginLink = get('songloft-login');
const feedback = get('feedback');
const dialog = get('login-dialog');
const code = get('login-code');
const loginStatus = get('login-status');
const newCode = get('new-code');
const tabs = [...document.querySelectorAll('[role="tab"]')];
const searchForm = get('cloud-search');
const searchLibrary = get('search-library');
const searchToggle = get('search-toggle');
const searchPopover = get('search-popover');
const searchKeyword = get('search-keyword');
const searchButton = get('search-button');
const searchFeedback = get('search-feedback');
const searchResults = get('search-results');
const webPlayer = get('web-player');
const webAudio = get('web-audio');
const nowPlaying = get('now-playing');
const playlistsSelect = get('own-playlists');
const playlistFeedback = get('playlist-feedback');
const playlistTracks = get('playlist-tracks');
const ownRows = get('playlist-track-rows');
const playlistTracksInfo = get('playlist-tracks-info');
const moreTracksButton = get('show-more-tracks');

let data;
let source = 'netease';
let busy = false;
let loginAttempt = 0;
let pollTimer;
let searchBusy = false;
let loadingPlaylists = false;
let loadingRadio = false;
let playingPlaylist = false;
let trackRequest = 0;
let selectedTracks = [];
let visibleTracks = 0;
let displayedPlaylistId = 0;
let availablePlaylists = [];
let playlistLoadError = '';
let playlistSession = 0;
const selectedPlaylists = new Map();
const firstPlaylistCaches = new Map();

const isPlaylistSource = () => source === 'own' || source === 'favorites';
let radioLoadedAt = 0;
let radioRequest = 0;
const playlistFreshness = 4 * 60 * 1000;
const radioFreshness = 60 * 1000;

function setTheme(theme) {
  document.documentElement.dataset.dailyTheme = theme === 'light' ? 'light' : 'dark';
}

function alertStatus(message = '', state = '') {
  feedback.dataset.state = state;
  feedback.hidden = !message;
  feedback.textContent = message;
}

function formatDay(day) {
  return day.replace(/^(\d{4})-(\d{2})-(\d{2})$/, (_, year, month, date) => `${year} 年 ${Number(month)} 月 ${Number(date)} 日`);
}

function formatTime(value) {
  if (!(value > 0)) return '—';
  const seconds = Math.floor(value);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

function songloftResource(path) {
  const basePath = new URL(document.baseURI).pathname.match(/^(.*?)\/api\/v1\/jsplugin\//)?.[1] || '';
  const url = new URL(basePath + path, document.baseURI);
  const token = host.getAuthToken();
  if (token) url.searchParams.set('access_token', token);
  return url.href;
}

function coverThumbnail(cover, className) {
  const art = document.createElement('span');
  art.className = 'cover-art ' + className;
  art.setAttribute('aria-hidden', 'true');
  if (!cover) return art;

  let src = cover;
  if (/^\/api\/v1\/songs\/\d+\/cover(?:\?|$)/.test(cover)) {
    const url = new URL(songloftResource(cover));
    url.searchParams.set('w', '96');
    src = url.href;
  } else if (!/^https?:\/\//i.test(cover)) {
    return art;
  }

  const image = document.createElement('img');
  image.alt = '';
  image.loading = 'lazy';
  image.decoding = 'async';
  image.referrerPolicy = 'no-referrer';
  image.addEventListener('error', () => image.remove(), { once: true });
  image.src = src;
  art.append(image);
  return art;
}

function trackRow(song, index, playOnSpeaker, catalogTrack = false) {
  const row = document.createElement('tr');
  const position = row.insertCell();
  position.className = 'track-order';
  position.textContent = index + 1;
  const songCell = row.insertCell();
  const identity = document.createElement('div');
  identity.className = 'track-identity';
  const text = document.createElement('div');
  const title = document.createElement('div');
  title.className = 'track-title';
  title.textContent = song.title || '未命名歌曲';
  title.title = title.textContent;
  const artist = document.createElement('div');
  artist.className = 'track-artist';
  artist.textContent = song.artist || '未知艺术家';
  artist.title = artist.textContent;
  const durationText = formatTime(song.duration);
  const compactMeta = document.createElement('div');
  compactMeta.className = 'track-meta-compact';
  if (song.album) {
    const compactAlbum = document.createElement('span');
    compactAlbum.className = 'track-album-compact';
    compactAlbum.textContent = song.album;
    compactAlbum.title = song.album;
    compactMeta.append(compactAlbum);
  }
  const compactDuration = document.createElement('span');
  compactDuration.className = 'track-duration-compact';
  compactDuration.textContent = durationText;
  compactMeta.append(compactDuration);
  text.append(title, artist, compactMeta);
  identity.append(coverThumbnail(song.cover, 'track-cover'), text);
  songCell.append(identity);
  const album = row.insertCell();
  album.className = 'album-column';
  album.textContent = song.album || '—';
  if (song.album) album.title = song.album;
  const duration = row.insertCell();
  duration.className = 'time-column';
  duration.textContent = durationText;
  const control = row.insertCell();
  control.className = 'track-action';
  const actions = document.createElement('div');
  actions.className = 'actions';
  for (const [label, play] of [['本地播放', () => playLibraryInBrowser(song, catalogTrack)], ['音箱播放', playOnSpeaker]]) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'action';
    button.textContent = label;
    button.setAttribute('aria-label', label + '《' + song.title + '》');
    button.addEventListener('click', play);
    actions.append(button);
  }
  control.append(actions);
  return row;
}

function renderTracks() {
  panel.hidden = isPlaylistSource() || source === 'radio';
  ownPanel.hidden = !isPlaylistSource();
  radioPanel.hidden = source !== 'radio';
  if (panel.hidden) {
    updateButtons();
    return;
  }
  const list = data?.[source];
  const songs = list?.songs ?? [];
  tracks.hidden = !songs.length;
  empty.hidden = songs.length > 0;
  listInfo.hidden = !list?.date || !songs.length;
  if (!listInfo.hidden) {
    listInfo.textContent = (list.date === data.day ? '今日歌单' : `上次更新于 ${formatDay(list.date)}`) + ` · ${songs.length} 首`
      + (source === 'netease' ? ' · 播完接私人漫游' : '');
  }
  if (list) {
    emptyMessage.textContent = source === 'nas' ? '本地日推还在准备，请稍后重新加载。'
      : list.authorized ? '还没有可播的每日推荐。请试试「更新网易云」。'
      : '先扫码登录网易云，再读取个人日推。';
    retry.hidden = source !== 'nas';
  }
  const fragment = document.createDocumentFragment();
  for (const [index, song] of songs.entries()) {
    fragment.append(trackRow(song, index, () => playRecommended(source, song.id), true));
  }
  rows.replaceChildren(fragment);
  updateButtons();
}

function render() {
  const online = data.netease;
  dateHeading.textContent = formatDay(data.day);
  cloudText.textContent = !online.authorized ? '网易云未登录'
    : online.issue ? '每日推荐暂不可用'
    : online.songs.length && online.date === data.day ? '网易云已连接' : '网易云已登录';
  signal.dataset.state = online.issue ? 'issue' : online.authorized ? 'active' : '';
  voiceText.textContent = data.voiceConnected ? '说「小爱同学，放歌」播放每日推荐，开启一天精彩。'
    : '语音监听暂未连接。歌单就绪后，可从这里直接投放到音箱。';
  loginButton.textContent = online.authorized ? '重新扫码' : '扫码登录';
  loginLink.hidden = true;
  retry.hidden = true;
  renderTracks();
}

function updateButtons() {
  loginButton.disabled = !data || busy;
  refreshButton.disabled = !data?.netease.authorized || busy;
  playButton.disabled = busy || (isPlaylistSource()
    ? playlistsSelect.disabled || loadingPlaylists || playingPlaylist
    : source === 'radio' ? !data?.netease.authorized || loadingRadio
      : !data?.[source]?.songs.length || (source === 'netease' && !data.netease.authorized));
  const unavailable = !data?.netease.authorized;
  searchKeyword.disabled = unavailable;
  searchButton.disabled = unavailable || searchBusy;
}

function showSearchStatus(message, isError = false) {
  searchFeedback.hidden = !message;
  searchFeedback.textContent = message;
  searchFeedback.dataset.state = isError ? 'error' : '';
}

function setSearchExpanded(expanded) {
  searchPopover.hidden = !expanded;
  searchToggle.setAttribute('aria-expanded', String(expanded));
  searchToggle.textContent = expanded ? '收起结果' : '展开结果';
}

searchToggle.addEventListener('click', () => setSearchExpanded(searchPopover.hidden));
searchLibrary.addEventListener('keydown', event => {
  if (event.key !== 'Escape' || searchPopover.hidden) return;
  event.preventDefault();
  setSearchExpanded(false);
  searchToggle.focus();
});
document.addEventListener('pointerdown', event => {
  if (!searchPopover.hidden && !searchLibrary.contains(event.target)) setSearchExpanded(false);
});

function renderSearchResults(songs) {
  const fragment = document.createDocumentFragment();
  for (const song of songs) {
    const row = document.createElement('li');
    row.className = 'search-result';
    const cover = coverThumbnail(song.cover, 'search-cover');
    const text = document.createElement('div');
    const title = document.createElement('p');
    title.className = 'search-title';
    title.textContent = song.title;
    const detail = document.createElement('p');
    detail.className = 'search-meta';
    detail.textContent = [song.artist, song.album, song.vip ? 'VIP' : ''].filter(Boolean).join(' · ');
    text.append(title, detail);

    const actions = document.createElement('div');
    actions.className = 'actions';
    for (const [target, label] of [['browser', '本地播放'], ['speaker', '音箱播放']]) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'action';
      button.textContent = label;
      button.setAttribute('aria-label', target === 'speaker' ? '在音箱播放' + song.title : '播放' + song.title);
      button.addEventListener('click', () => playSearchResult(song, target, button));
      actions.append(button);
    }
    row.append(cover, text, actions);
    fragment.append(row);
  }
  searchResults.replaceChildren(fragment);
  searchResults.hidden = !songs.length;
}

function searchFailure(error, fallback) {
  const message = String(error?.message || '');
  if (/login_required|401|301/.test(message)) return '请重新扫码登录网易云。';
  if (message.includes('full_stream_unavailable')) return '网易云未返回完整音频，请选择另一个版本。';
  if (message.includes('speaker_missing')) return '没有找到已接管的小米音箱。';
  if (message.includes('speaker_ambiguous')) return '有多台已接管音箱，请先在智能音箱设置里选定设备。';
  return fallback;
}

function closeWebPlayer() {
  webAudio.pause();
  webPlayer.hidden = true;
}

async function playInBrowser(song, catalogTrack = false) {
  const useHostPlayer = host.host?.isAvailable() && typeof host.player?.setQueue === 'function';
  const target = useHostPlayer ? 'player' : 'browser';
  const result = catalogTrack
    ? { songId: song.id, url: useHostPlayer ? '' : songloftResource('/api/v1/songs/' + song.id + '/play') }
    : await host.apiPost('/netease/play', { id: song.id, target, ...(useHostPlayer && { track: song }) });
  if (useHostPlayer) {
    if (!result.songId) throw new Error(result.error);
    closeWebPlayer();
    await host.player.setQueue([result.songId], { startIndex: 0 });
    return true;
  }
  if (!result.url) throw new Error(result.error);
  webAudio.src = result.url;
  nowPlaying.textContent = [song.title, song.artist].filter(Boolean).join(' · ');
  webPlayer.hidden = false;
  try {
    await webAudio.play();
    return true;
  } catch (error) {
    if (error.name === 'NotAllowedError') return false;
    throw error;
  }
}

function playLibraryInBrowser(song, catalogTrack) {
  void operation('正在准备《' + song.title + '》…', async () => {
    const started = await playInBrowser(song, catalogTrack);
    alertStatus(started ? '' : '点击本地播放器上的播放按钮继续。');
  }, error => searchFailure(error, '本地播放失败，请稍后重试。'));
}

get('close-web-player').addEventListener('click', closeWebPlayer);
webAudio.addEventListener('error', () => {
  if (!webPlayer.hidden) nowPlaying.textContent = '网页音频加载失败，请重新点播。';
});

let playRequestRunning = false;
async function playSearchResult(song, target, button) {
  if (playRequestRunning) return;
  playRequestRunning = true;
  button.disabled = true;
  showSearchStatus('正在准备《' + song.title + '》…');
  try {
    if (target === 'browser') {
      const started = await playInBrowser(song);
      showSearchStatus(started ? '正在本地播放《' + song.title + '》。' : '点击本地播放器上的播放按钮继续。');
      return;
    }
    const result = await host.apiPost('/netease/play', { id: song.id, target, track: song });
    if (!result.accepted) throw new Error(result.error);
    closeWebPlayer();
    showSearchStatus((result.speaker || '小米音箱') + '正在播放《' + result.currentSong.title + '》。');
  } catch (error) {
    showSearchStatus(searchFailure(error, '播放失败，请稍后重试。'), true);
  } finally {
    button.disabled = false;
    playRequestRunning = false;
  }
}

searchForm.addEventListener('submit', async event => {
  event.preventDefault();
  const keyword = searchKeyword.value.trim();
  if (searchBusy || !data?.netease.authorized || !keyword) return;
  searchBusy = true;
  updateButtons();
  renderSearchResults([]);
  showSearchStatus('正在搜索…');
  searchToggle.hidden = false;
  setSearchExpanded(true);
  try {
    const { songs } = await host.apiPost('/netease/search', { keyword });
    if (!Array.isArray(songs)) throw new Error('search_unavailable');
    renderSearchResults(songs);
    showSearchStatus(songs.length ? '' : '没有找到歌曲，试试歌名加歌手。');
  } catch (error) {
    showSearchStatus(searchFailure(error, '搜索失败，请稍后重试。'), true);
  } finally {
    searchBusy = false;
    updateButtons();
  }
});

async function load() {
  const result = await host.apiGet('/manage');
  if (!result?.netease || !result?.nas) throw new Error('manage_unavailable');
  data = result;
  render();
  void loadPlaylists();
  if (source === 'radio') void loadRadioTracks();
}

function showPlaylistStatus(message, error = false) {
  playlistFeedback.hidden = !message;
  playlistFeedback.textContent = message;
  playlistFeedback.dataset.state = error ? 'error' : '';
}

function renderPlaylistSelect() {
  if (!isPlaylistSource()) return;
  const lists = availablePlaylists.filter(list => (list.kind ?? 'own') === source);
  const selected = selectedPlaylists.get(source);
  playlistsSelect.setAttribute('aria-label', source === 'own' ? '我的网易云歌单' : '收藏的网易云歌单');
  playlistsSelect.replaceChildren(...lists.map(list => new Option(list.name + ' · ' + list.count + ' 首', list.id)));
  playlistsSelect.disabled = !lists.length;
  if (lists.some(list => String(list.id) === selected)) playlistsSelect.value = selected;
  if (!lists.length) {
    const empty = source === 'own' ? '你的账号没有自建歌单' : '暂无收藏的歌单';
    const message = !data?.netease.authorized ? '扫码登录后显示歌单'
      : loadingPlaylists ? '正在读取歌单…' : playlistLoadError ? '无法读取歌单' : empty;
    playlistsSelect.append(new Option(message, ''));
  }
  showPlaylistStatus(playlistLoadError, Boolean(playlistLoadError));
  updateButtons();
  void loadPlaylistTracks();
}

async function loadPlaylists() {
  if (loadingPlaylists) return;
  const session = playlistSession;
  loadingPlaylists = true;
  updateButtons();
  try {
    const { playlists } = data?.netease.authorized ? await host.apiGet('/netease/playlists') : { playlists: [] };
    if (session !== playlistSession) return;
    availablePlaylists = playlists;
    playlistLoadError = '';
    if (!isPlaylistSource()) {
      const first = playlists.find(list => (list.kind ?? 'own') === 'own');
      if (first) void playlistDetails(first.id, 'own').catch(() => {});
    }
  } catch (error) {
    if (session === playlistSession) playlistLoadError = searchFailure(error, '暂时无法读取歌单，请稍后重试。');
  } finally {
    if (session === playlistSession) {
      loadingPlaylists = false;
      updateButtons();
      renderPlaylistSelect();
    }
  }
}

function renderPlaylistTracks() {
  const next = Math.min(visibleTracks + 60, selectedTracks.length);
  const fragment = document.createDocumentFragment();
  for (let i = visibleTracks; i < next; i++) {
    const song = selectedTracks[i];
    fragment.append(trackRow(song, i, () => playOwnPlaylist(song.id)));
  }
  ownRows.append(fragment);
  visibleTracks = next;
  playlistTracks.hidden = !next;
  moreTracksButton.hidden = next >= selectedTracks.length;
  playlistTracksInfo.textContent = selectedTracks.length ? selectedTracks.length + ' 首歌曲' : '这个歌单没有歌曲。';
}

function playlistDetails(id, kind = source) {
  const fetchDetails = () => host.apiGet('/netease/playlists/detail?id=' + id).then(detail => {
    if (!Array.isArray(detail.songs)) throw new Error('playlist_unavailable');
    return detail;
  });
  const first = availablePlaylists.find(list => (list.kind ?? 'own') === kind);
  if (id !== first?.id) return fetchDetails();
  const previous = firstPlaylistCaches.get(kind);
  if (previous?.id === id && previous.count === first.count && Date.now() - previous.at < playlistFreshness) {
    return previous.details;
  }
  const cache = { id, count: first.count, at: Date.now(), details: fetchDetails() };
  firstPlaylistCaches.set(kind, cache);
  void cache.details.catch(() => { if (firstPlaylistCaches.get(kind) === cache) firstPlaylistCaches.delete(kind); });
  return cache.details;
}

async function loadPlaylistTracks() {
  const id = playlistsSelect.disabled ? 0 : Number(playlistsSelect.value);
  const request = ++trackRequest;
  if (id !== displayedPlaylistId || !id) {
    selectedTracks = [];
    visibleTracks = 0;
    displayedPlaylistId = 0;
    ownRows.replaceChildren();
    playlistTracks.hidden = true;
    moreTracksButton.hidden = true;
  }
  playlistTracksInfo.hidden = !id;
  if (!id) return;
  if (!displayedPlaylistId) playlistTracksInfo.textContent = '正在读取曲目…';
  try {
    const detail = await playlistDetails(id);
    if (request !== trackRequest) return;
    if (displayedPlaylistId === id && selectedTracks === detail.songs) return;
    selectedTracks = detail.songs;
    displayedPlaylistId = id;
    visibleTracks = 0;
    ownRows.replaceChildren();
    renderPlaylistTracks();
  } catch (error) {
    if (request === trackRequest) playlistTracksInfo.textContent = searchFailure(error, '暂时无法读取这个歌单。');
  }
}

playlistsSelect.addEventListener('change', () => {
  selectedPlaylists.set(source, playlistsSelect.value);
  void loadPlaylistTracks();
});
moreTracksButton.addEventListener('click', renderPlaylistTracks);

async function playOwnPlaylist(songId) {
  const id = Number(playlistsSelect.value);
  if (!id || playingPlaylist) return;
  playingPlaylist = true;
  updateButtons();
  showPlaylistStatus('正在准备歌单…');
  try {
    const result = await host.apiPost('/netease/playlists/play', { id, songId });
    if (!result.accepted) throw new Error(result.error);
    closeWebPlayer();
    showPlaylistStatus(result.currentSong?.title
      ? (result.speaker || '音箱') + '正在播放《' + result.currentSong.title + '》。'
      : '已将歌单发送到音箱。');
  } catch (error) {
    const message = String(error?.message || '');
    const reason = message.includes('playlist_track_unavailable') ? '这首歌暂时无法完整播放。'
      : message.includes('playlist_no_playable_tracks') ? '这个歌单暂时没有可完整播放的歌曲。'
      : searchFailure(error, '播放歌单失败，请稍后重试。');
    showPlaylistStatus(reason, true);
  } finally {
    playingPlaylist = false;
    updateButtons();
  }
}

function selectTab(tab) {
  source = tab.dataset.source;
  for (const item of tabs) {
    item.setAttribute('aria-selected', String(item === tab));
    item.tabIndex = item === tab ? 0 : -1;
  }
  if (source === 'netease' || source === 'nas') panel.setAttribute('aria-labelledby', tab.id);
  alertStatus();
  renderTracks();
  if (isPlaylistSource()) {
    ownPanel.setAttribute('aria-labelledby', tab.id);
    renderPlaylistSelect();
  }
  if (source === 'radio') void loadRadioTracks();
}

for (const [index, tab] of tabs.entries()) {
  tab.addEventListener('click', () => selectTab(tab));
  tab.addEventListener('keydown', event => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const offset = event.key === 'ArrowLeft' ? -1 : 1;
    const other = event.key === 'Home' ? tabs[0] : event.key === 'End' ? tabs.at(-1) :
      tabs[(index + offset + tabs.length) % tabs.length];
    selectTab(other);
    other.focus();
  });
}

async function openPage() {
  emptyMessage.textContent = '正在加载歌单…';
  retry.hidden = true;
  loginLink.hidden = true;
  try {
    await load();
  } catch (error) {
    const needsLogin = !host?.getAuthToken() || /401|403/.test(error.message);
    cloudText.textContent = needsLogin ? '需要登录 SongLoft' : '歌单服务暂时不可用';
    emptyMessage.textContent = needsLogin ? '请先登录 SongLoft，再从「导航与插件」打开网易云音乐。' : '加载歌单失败，请重新加载。';
    retry.hidden = needsLogin;
    loginLink.hidden = !needsLogin;
  }
}

async function operation(message, fn, errorText) {
  if (busy) return;
  busy = true;
  updateButtons();
  alertStatus(message);
  try {
    await fn();
  } catch (error) {
    alertStatus(errorText(error), 'error');
  } finally {
    busy = false;
    updateButtons();
  }
}

async function refreshCloud(fromScan = false) {
  await operation(fromScan ? '扫码成功，正在读取网易云歌单…' : '正在更新网易云歌单…', async () => {
    if (fromScan) {
      ++trackRequest;
      ++radioRequest;
      ++playlistSession;
      loadingPlaylists = false;
      availablePlaylists = [];
      selectedPlaylists.clear();
      firstPlaylistCaches.clear();
      displayedPlaylistId = 0;
      radioLoadedAt = 0;
      loadingRadio = false;
      radioRows.replaceChildren();
      radioTracks.hidden = true;
      ownRows.replaceChildren();
      playlistTracks.hidden = true;
    }
    const state = await host.apiPost('/netease/refresh', {});
    await load();
    if (state.issue || !state.tracks) {
      alertStatus('暂时没有取到可播的每日推荐，可以先播放本地日推。', 'error');
      return;
    }
    alertStatus(`每日推荐已更新，${state.tracks} 首可播。`);
  }, () => '更新失败，请稍后重试。');
}

refreshButton.addEventListener('click', () => refreshCloud());

async function loadRadioTracks(force = false) {
  if (loadingRadio) return;
  if (!data?.netease.authorized) {
    radioRows.replaceChildren();
    radioTracks.hidden = true;
    radioLoadedAt = 0;
    radioInfo.textContent = '扫码登录后即可播放私人漫游。';
    return;
  }
  if (!force && Date.now() - radioLoadedAt < radioFreshness) return;
  if (radioTracks.hidden) radioInfo.textContent = '正在读取私人漫游…';
  const request = ++radioRequest;
  loadingRadio = true;
  updateButtons();
  try {
    const { songs } = await host.apiGet('/netease/radio');
    if (request !== radioRequest) return;
    if (!Array.isArray(songs)) throw new Error('radio_unavailable');
    radioRows.replaceChildren(...songs.map((song, index) => trackRow(song, index, () => playRadio(song.id))));
    radioTracks.hidden = !songs.length;
    radioInfo.textContent = songs.length ? `接下来 · ${songs.length} 首 · 播完自动更新`
      : '私人漫游暂时没有可播歌曲。';
    radioLoadedAt = Date.now();
  } catch (error) {
    if (request === radioRequest) radioInfo.textContent = searchFailure(error, '暂时无法读取私人漫游。');
  } finally {
    if (request === radioRequest) {
      loadingRadio = false;
      updateButtons();
    }
  }
}

function playRadio(songId) {
  void operation('正在准备私人漫游…', async () => {
    const result = await host.apiPost('/netease/radio/play', { songId });
    if (!result.accepted) throw new Error(result.error);
    closeWebPlayer();
    const current = result.currentSong;
    alertStatus(current?.title ? '私人漫游正在播放《' + current.title + '》。' : '私人漫游已发送到音箱。');
  }, error => error.message.includes('radio_track_changed') ? '漫游队列已更新，请重新选择歌曲。'
    : searchFailure(error, '私人漫游暂不可播放，请稍后重试。')).then(() => loadRadioTracks(true));
}
function playRecommended(selected, songId) {
  const name = selected === 'nas' ? '本地日推' : '每日推荐';
  void operation(`正在投放${name}…`, async () => {
    const result = await host.apiPost('/manage/play', { source: selected, songId });
    if (!result.accepted) throw new Error(result.error);
    closeWebPlayer();
    const current = result.currentSong;
    alertStatus(current?.title ? (result.speaker || '音箱') + '正在播放《' + current.title + '》。'
      : '已将' + name + '发送到' + (result.speaker || '音箱') + '。');
  }, error => {
    const messages = {
      speaker_missing: '没有找到已接管的智能音箱。请在 SongLoft 的智能音箱设置中确认设备。',
      speaker_ambiguous: '有多台已接管的音箱，请先在智能音箱设置中确认要使用的设备。',
      netease_unavailable: '每日推荐暂不可播放。你可以更新推荐，或切换到本地日推。',
      playlist_track_changed: '歌单已更新，请刷新页面再选择歌曲。',
    };
    return Object.entries(messages).find(([key]) => error.message.includes(key))?.[1] || '投放失败，请查看智能音箱是否在线，再重试。';
  });
}
playButton.addEventListener('click', () => {
  if (isPlaylistSource()) return playOwnPlaylist();
  if (source === 'radio') return playRadio();
  return playRecommended(source);
});

function drawQr(matrix) {
  const border = 4;
  const scale = 6;
  code.width = code.height = (matrix.length + border * 2) * scale;
  const context = code.getContext('2d');
  context.fillStyle = '#fff';
  context.fillRect(0, 0, code.width, code.height);
  context.fillStyle = '#141414';
  matrix.forEach((row, y) => [...row].forEach((cell, x) => {
    if (cell === '1') context.fillRect((x + border) * scale, (y + border) * scale, scale, scale);
  }));
  code.hidden = false;
}

function requireNewCode(message) {
  code.hidden = true;
  loginStatus.textContent = message;
  newCode.hidden = false;
}

async function startLogin() {
  clearTimeout(pollTimer);
  const attempt = ++loginAttempt;
  const current = () => dialog.open && attempt === loginAttempt;
  code.hidden = true;
  newCode.hidden = true;
  loginStatus.textContent = '正在生成二维码…';
  try {
    const challenge = await host.apiPost('/netease/login/start', {});
    if (!current()) return;
    if (!challenge.matrix?.length) throw new Error('missing_qr');
    drawQr(challenge.matrix);
    loginStatus.textContent = '等待扫码';
    let failures = 0;
    const poll = async () => {
      if (!current()) return;
      if (Date.now() >= challenge.expiresAt) {
        requireNewCode('二维码已过期，请重新生成。');
        return;
      }
      try {
        const { state } = await host.apiPost('/netease/login/check', {});
        if (!current()) return;
        failures = 0;
        if (state === 'expired') {
          requireNewCode('二维码已过期，请重新生成。');
          return;
        }
        if (state === 'authorized') {
          dialog.close();
          await refreshCloud(true);
          return;
        }
        loginStatus.textContent = state === 'scanned' ? '已扫码，请在手机上确认。' : '等待扫码';
      } catch {
        if (!current()) return;
        if (++failures >= 3) {
          requireNewCode('查询扫码状态失败，请重试。');
          return;
        }
      }
      pollTimer = setTimeout(poll, 3000);
    };
    pollTimer = setTimeout(poll, 3000);
  } catch {
    if (current()) requireNewCode('生成二维码失败，请重试。');
  }
}

loginButton.addEventListener('click', () => {
  dialog.showModal();
  void startLogin();
});
newCode.addEventListener('click', startLogin);
dialog.addEventListener('close', () => {
  loginAttempt++;
  clearTimeout(pollTimer);
  code.hidden = true;
  code.width = 0;
});
retry.addEventListener('click', openPage);

setTheme(host?.getTheme() ?? (matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark'));
host?.onThemeChange(setTheme);
void openPage();
