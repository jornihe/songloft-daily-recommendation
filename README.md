# SongLoft 每日推荐

音箱识别到「放歌」时，优先按网易云账号个人日推的顺序播放可用的完整歌曲。未授权、无法读取日推、当天没有可完整播放的歌曲，或网易云歌单起播失败时，自动播放 NAS 的「每日推荐」歌单。指定歌曲的点播仍由智能音箱插件处理。

本地歌单每天北京时间 06:00 左右更新，最多 30 首。选曲参考本机收藏、近期听完或跳过的记录，并降低近两期选中歌曲的权重。刷新歌单本身不会触发播放。

需要 SongLoft 2.13.13 或以上版本，以及启用语音监听的官方「智能音箱」插件。运行 `npm ci`、`npm test` 和 `npm run build`，在 SongLoft 插件管理中上传 `dist/daily-recommendation.jsplugin.zip`。

在 SongLoft 插件管理中打开「每日推荐」，可查看网易云与 NAS 歌单、更新网易云推荐、重新扫码登录，以及通过智能音箱播放所选歌单。也可为插件开启「显示在导航栏」。插件页面及其管理接口使用 SongLoft 的登录状态。接口 `GET /api/v1/jsplugin/daily-recommendation/status` 提供生成和监听状态。

在登录 SongLoft 的前提下，向插件的 `/netease/login/start` 发送 POST 会取得网易云官方二维码地址，通过 `/netease/login/check` 查询扫码状态，`/netease/refresh` 可核验当天歌单。完整接口前缀为 `/api/v1/jsplugin/daily-recommendation`。当前使用网易云扫码及播放接口，连接可能受上游服务变更影响。

扫码会话和播放记录保存在 NAS 的插件私有存储。音箱事件通过 SongLoft 自身的监听连接接收。插件不保存语音文本和音频文件。
