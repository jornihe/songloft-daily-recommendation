# SongLoft 网易云音乐

把网易云音乐账号接入 SongLoft。扫码后可以搜歌、同步歌单、收听每日推荐和私人漫游，也可以通过智能音箱插件在小爱音箱点播。

## 主要功能

- **歌单同步**。把自建歌单、「我喜欢的音乐」和订阅的歌单按原顺序同步到 SongLoft。登录后自动同步，之后每 30 分钟检查更新。
- **搜歌和播放**。按歌名或歌手搜索，可在插件页面试听完整曲目，或将歌曲送到已接管的音箱。曲目能否完整播放取决于账号对该版本的权限。
- **每日推荐和私人漫游**。查看网易云日推，从所选歌曲开始播放。私人漫游会按批获取推荐，支持漫游的 SongLoft Desktop 可接续取歌。
- **小爱音箱语音点播**。启用智能音箱插件的监听和外部搜索后，可用语音点歌。说「放歌」时优先播放网易云日推，无法起播时切换到本地「每日推荐」。兼容的智能音箱插件可在日推播完后自动续播私人漫游。
- **桌面艺人头像**。用曲名、发行信息和演唱署名匹配艺人资料，也处理合唱、客串和简繁别名。优先获取 Apple Music 肖像，核实身份后可用 Spotify 肖像补充。
- **本地推荐歌单**。每天北京时间 06:00 左右更新，参考收藏和近期播放记录选出最多 30 首。

## 界面预览

下图使用示例曲目和歌单。

**每日推荐** · 浏览当天的推荐，从任意一首开始播放。

![网易云音乐插件的每日推荐界面](docs/screenshots/daily-recommendations.webp)

**网易云搜歌** · 按歌名或歌手搜索，选择本地播放或音箱播放。

![按歌手搜索并展开结果的界面](docs/screenshots/track-search.webp)

**我的歌单** · 切换已同步的个人歌单，浏览其中的曲目。

![个人歌单选择和曲目列表](docs/screenshots/personal-playlist.webp)

**私人漫游** · 看接下来会播放哪些歌，也可以从列表中选一首开始。

![私人漫游推荐曲目列表](docs/screenshots/personal-radio.webp)

## 安装与使用

1. 使用 SongLoft **2.13.13 或以上版本**。在支持 GitHub 发现的客户端中搜索「网易云音乐」，或下载 `songloft-netease-music.jsplugin.zip` 后在插件管理中上传。[下载页](https://github.com/jornihe/songloft-netease-music/releases/latest)
2. 打开「网易云音乐」并扫码登录，随后可在「我的歌单」「收藏的歌单」和「网易云搜歌」中浏览或播放。
3. 使用小爱音箱时，另行启用「智能音箱」插件并接管设备。需要语音点播时，在该插件中启用语音监听和「网易云音乐」外部搜索源。

## 源码构建

```sh
npm ci
npm test
npm run build
```

安装包生成在 `dist/songloft-netease-music.jsplugin.zip`。

这是 SongLoft 的社区插件。插件图标使用 Simple Icons 的网易云音乐标志。[图标来源](https://github.com/simple-icons/simple-icons/blob/develop/icons/neteasecloudmusic.svg)
