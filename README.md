# SongLoft 网易云音乐

音箱识别到「放歌」时，优先按网易云账号个人日推的顺序播放可用的完整歌曲。未授权、无法读取日推、当天没有可完整播放的歌曲，或网易云歌单起播失败时，自动播放 NAS 的「每日推荐」歌单。指定歌曲的点播仍由智能音箱插件处理。

本地歌单每天北京时间 06:00 左右更新，最多 30 首。选曲参考本机收藏、近期听完或跳过的记录，并降低近两期选中歌曲的权重。刷新歌单本身不会触发播放。

「网易云搜歌」使用同一次扫码授权。输入歌名或歌手后，可以在网页播放单曲，也可以通过「网易云点播」队列在已接管的小米音箱播放。队列仅保留最近点播的曲目，播放状态和红心使用智能音箱插件的原生接口。能否完整播放取决于当前网易云账号对该版本的权限。搜索和播放不创建本地音乐文件。

插件会注册为智能音箱的外部搜索源「网易云音乐」。在智能音箱中启用外部搜索并将它排在洛雪之前，即可在曲库未命中后优先用已登录的网易云账号点歌。搜索会核对歌名和指定歌手，只采用网易云返回的完整音频。

「我的歌单」显示账号自建歌单和「我喜欢的音乐」，「收藏的歌单」显示账号订阅的歌单。插件在登录后把歌单按原顺序同步到 SongLoft，之后每 30 分钟检查更新。收藏歌单同步曲目信息，实际播放时检查当前账号的播放权限。播放时优先使用已同步的歌单。日推、我的歌单和私人漫游都可从指定歌曲开始播。使用兼容的智能音箱插件时，网易云日推顺序播完便续播私人漫游。私人漫游列出当前可播的一批曲目，播放期间自动获取下一批。音箱点播和漫游均可用智能音箱的红心加入 SongLoft 收藏。

需要 SongLoft 2.13.13 或以上版本。可在支持 GitHub 发现的客户端中打开「插件商店 → GitHub 发现」搜索本插件，也可从 [GitHub Releases](https://github.com/jornihe/songloft-daily-recommendation/releases/latest) 下载 `daily-recommendation.jsplugin.zip`，在 SongLoft 插件管理中上传。使用音箱语音功能还需要安装「智能音箱」插件并启用语音监听。

从源码构建可运行 `npm ci`、`npm test` 和 `npm run build`，产物在 `dist/daily-recommendation.jsplugin.zip`。本项目是社区插件，与网易云音乐官方无隶属关系。

桌面客户端可通过 `POST /music-source/roam` 获取下一批私人漫游歌曲。接口返回 SongLoft 歌曲 ID，由桌面客户端播放。

桌面端查找艺术家头像时，优先从不同发行版本取样，用曲名、专辑和艺人署名核对 Apple Music 艺人页。合唱、客串和合辑会读取单曲正式署名，查找对应演唱者自己的艺人页。遇到地区目录差异时，客户端可从同一发行的明确署名与目录中唯一的同名艺人匹配头像。发行版本不同的情况下，可通过至少两首同名且时长吻合的录音核实同一艺人。资料不足时使用歌手剪影。曲目匹配使用 [OpenCC](https://github.com/nk2028/opencc-js) 对齐简繁写法。

陈升优先使用 Apple Music 的艺人照，Spotify 的已核实头像可备用。痛仰乐队使用巡演主办方公开的合照，李志在曲库唱片匹配时使用发行平台的艺人头像。[Apple Music 的陈升艺人页](https://music.apple.com/tw/artist/42053233) · [Spotify 的陈升艺人页](https://open.spotify.com/artist/1KkuALrf8T61dUSezl80Y4) · [PANDA RECORD 的痛仰乐队简介](https://panda-record.com/?p=1522) · [Apple Music 的李志艺人页](https://music.apple.com/us/artist/li-zhi/855182890)

宋冬野的艺人照来自 Apple Music，Spotify 的已核实头像可备用。《白银饭店》的合唱署名可关联张玮玮的艺人照。[Apple Music 的宋冬野艺人页](https://music.apple.com/us/artist/song-dongye/701344136) · [Spotify 的宋冬野艺人页](https://open.spotify.com/artist/5aJFmaCc09jEz9ghzppUxo) · [Apple Music 的《白银饭店》发行页](https://music.apple.com/us/album/%E7%99%BD%E9%93%B6%E9%A5%AD%E5%BA%97/1707829774) · [Apple Music 的张玮玮艺人页](https://music.apple.com/us/artist/zhang-wei-wei/1031128317)

曲库中《家在北极村》的合唱署名可关联左小祖咒的黑白肖像。[Chinese New Art 的左小祖咒资料页](https://www.chinesenewart.com/chinese-artists17/zuoxiaozuzhou.htm)

Apple Music 的艺人页缺少肖像时，可通过 Wikidata 的平台艺人编号或 MusicBrainz 的同一录音、发行版本和艺人编号，验证对应的 Spotify 艺人页后使用肖像。黄品源的编号已通过《无言的山丘》的发行记录核实。[Apple Music 的黄品源艺人页](https://music.apple.com/cn/artist/152329909) · [Spotify 的《无言的山丘》](https://open.spotify.com/track/0pVkrCXb8XJ2AU7UN0tIO4)

在 SongLoft 插件管理中打开「网易云音乐」，可查看网易云与 NAS 歌单、更新网易云推荐、重新扫码登录，以及通过智能音箱播放所选歌单。有多台已接管音箱时，网页点播会优先使用智能音箱插件明确选中的设备。也可为插件开启「显示在导航栏」。插件页面及其管理接口使用 SongLoft 的登录状态。接口 `GET /api/v1/jsplugin/daily-recommendation/status` 提供生成和监听状态。

在登录 SongLoft 的前提下，向插件的 `/netease/login/start` 发送 POST 会取得网易云官方二维码地址，通过 `/netease/login/check` 查询扫码状态，`/netease/refresh` 可核验当天歌单。完整接口前缀为 `/api/v1/jsplugin/daily-recommendation`。当前使用网易云扫码及播放接口，连接可能受上游服务变更影响。

扫码会话和播放记录保存在 NAS 的插件私有存储。音箱事件通过 SongLoft 自身的监听连接接收。插件不保存语音文本和音频文件。

圆形品牌图标使用 [Simple Icons 的网易云音乐矢量标志](https://github.com/simple-icons/simple-icons/blob/develop/icons/neteasecloudmusic.svg)。
