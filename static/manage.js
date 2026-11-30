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
const searchKeyword = get('search-keyword');
const searchButton = get('search-button');
const searchFeedback = get('search-feedback');
const searchResults = get('search-results');
const searchAudio = get('search-audio');

let data;
let source = 'netease';
let busy = false;
let loginAttempt = 0;
let pollTimer;
let searchBusy = false;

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

function renderTracks() {
  const list = data?.[source];
  const songs = list?.songs ?? [];
  tracks.hidden = !songs.length;
  empty.hidden = songs.length > 0;
  listInfo.hidden = !list?.date || !songs.length;
  if (!listInfo.hidden) {
    listInfo.textContent = (list.date === data.day ? '今日歌单' : `上次更新于 ${formatDay(list.date)}`) + ` · ${songs.length} 首`;
  }
  if (list) {
    emptyMessage.textContent = source === 'nas' ? 'NAS 歌单还在准备，请稍后重新加载。'
      : list.authorized ? '还没有可播的网易云日推。请试试「更新网易云」。'
      : '先扫码登录网易云，再读取个人日推。';
    retry.hidden = source !== 'nas';
  }
  const fragment = document.createDocumentFragment();
  for (const [index, song] of songs.entries()) {
    const row = document.createElement('tr');
    const position = row.insertCell();
    position.className = 'track-order';
    position.textContent = index + 1;
    const songCell = row.insertCell();
    const title = document.createElement('div');
    title.className = 'track-title';
    title.textContent = song.title || '未命名歌曲';
    const artist = document.createElement('div');
    artist.className = 'track-artist';
    artist.textContent = song.artist || '未知艺术家';
    songCell.append(title, artist);
    const album = row.insertCell();
    album.className = 'album-column';
    album.textContent = song.album || '—';
    const duration = row.insertCell();
    duration.className = 'time-column';
    duration.textContent = formatTime(song.duration);
    fragment.append(row);
  }
  rows.replaceChildren(fragment);
  updateButtons();
}

function render() {
  const online = data.netease;
  dateHeading.textContent = formatDay(data.day);
  cloudText.textContent = !online.authorized ? '网易云未登录'
    : online.issue ? '网易云日推暂不可用'
    : online.songs.length && online.date === data.day ? '网易云已连接 · 日推已就绪' : '网易云已登录';
  signal.dataset.state = online.issue ? 'issue' : online.authorized ? 'active' : '';
  voiceText.textContent = data.voiceConnected ? '说「小爱同学，放歌」优先播网易云，连不上就播 NAS。'
    : '语音监听暂未连接。歌单就绪后，可从这里直接投放到音箱。';
  loginButton.textContent = online.authorized ? '重新扫码' : '扫码登录';
  for (const key of ['netease', 'nas']) get(`count-${key}`).textContent = data[key].songs.length;
  loginLink.hidden = true;
  retry.hidden = true;
  renderTracks();
}

function updateButtons() {
  loginButton.disabled = !data || busy;
  refreshButton.disabled = !data?.netease.authorized || busy;
  playButton.disabled = !data?.[source]?.songs.length || busy ||
    (source === 'netease' && !data.netease.authorized);
  const unavailable = !data?.netease.authorized;
  searchKeyword.disabled = unavailable;
  searchButton.disabled = unavailable || searchBusy;
}

function showSearchStatus(message, isError = false) {
  searchFeedback.hidden = !message;
  searchFeedback.textContent = message;
  searchFeedback.dataset.state = isError ? 'error' : '';
}

function renderSearchResults(songs) {
  const fragment = document.createDocumentFragment();
  for (const song of songs) {
    const row = document.createElement('li');
    row.className = 'search-result';
    const cover = document.createElement(song.cover ? 'img' : 'div');
    cover.className = 'search-cover';
    if (song.cover) {
      cover.src = song.cover;
      cover.alt = '';
      cover.loading = 'lazy';
    }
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
    for (const [target, label] of [['browser', '播放'], ['speaker', '音箱']]) {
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

let playRequestRunning = false;
async function playSearchResult(song, target, button) {
  if (playRequestRunning) return;
  playRequestRunning = true;
  button.disabled = true;
  showSearchStatus('正在准备《' + song.title + '》…');
  try {
    const result = await host.apiPost('/netease/play', { id: song.id, target });
    if (target === 'speaker' && result.accepted) {
      searchAudio.pause();
      showSearchStatus('已发送到' + (result.speaker || '小米音箱') + '。');
      return;
    }
    if (!result.url) throw new Error(result.error);
    searchAudio.src = result.url;
    get('now-playing').textContent = [song.title, song.artist].filter(Boolean).join(' · ');
    get('search-player').hidden = false;
    showSearchStatus();
    await searchAudio.play().catch(() => showSearchStatus('点击播放器上的播放按钮继续。'));
  } catch (error) {
    showSearchStatus(searchFailure(error, '播放失败，请稍后重试。'), true);
  } finally {
    button.disabled = false;
    playRequestRunning = false;
  }
}

searchAudio.addEventListener('error', () => {
  showSearchStatus('音频加载失败，请重新点播放获取地址。', true);
});

searchForm.addEventListener('submit', async event => {
  event.preventDefault();
  const keyword = searchKeyword.value.trim();
  if (searchBusy || !data?.netease.authorized || !keyword) return;
  searchBusy = true;
  updateButtons();
  renderSearchResults([]);
  showSearchStatus('正在搜索…');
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
}

function selectTab(tab) {
  source = tab.dataset.source;
  for (const item of tabs) {
    item.setAttribute('aria-selected', String(item === tab));
    item.tabIndex = item === tab ? 0 : -1;
  }
  panel.setAttribute('aria-labelledby', tab.id);
  alertStatus();
  renderTracks();
}

for (const [index, tab] of tabs.entries()) {
  tab.addEventListener('click', () => selectTab(tab));
  tab.addEventListener('keydown', event => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const other = event.key === 'Home' ? tabs[0] : event.key === 'End' ? tabs.at(-1) : tabs[1 - index];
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
    emptyMessage.textContent = needsLogin ? '请先登录 SongLoft，再从「导航与插件」打开每日推荐。' : '加载歌单失败，请重新加载。';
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
    const state = await host.apiPost('/netease/refresh', {});
    await load();
    if (state.issue || !state.tracks) {
      alertStatus('暂时没有取到可播的网易云日推，可以先播放 NAS 日推。', 'error');
      return;
    }
    alertStatus(`网易云日推已更新，${state.tracks} 首可播。`);
  }, () => '更新失败，请稍后重试。');
}

refreshButton.addEventListener('click', () => refreshCloud());
playButton.addEventListener('click', () => {
  const selected = source;
  const name = selected === 'nas' ? 'NAS 日推' : '网易云日推';
  void operation(`正在投放${name}…`, async () => {
    const result = await host.apiPost('/manage/play', { source: selected });
    if (!result.accepted) throw new Error(result.error);
    alertStatus(`已将${name}发送到${result.speaker || '音箱'}。`);
  }, error => {
    const messages = {
      speaker_missing: '没有找到已接管的智能音箱。请在 SongLoft 的智能音箱设置中确认设备。',
      speaker_ambiguous: '有多台已接管的音箱，请先在智能音箱设置中确认要使用的设备。',
      netease_unavailable: '网易云日推暂不可播放。你可以更新推荐，或切换到 NAS 日推。',
    };
    return Object.entries(messages).find(([key]) => error.message.includes(key))?.[1] || '投放失败，请查看智能音箱是否在线，再重试。';
  });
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
