# SongLoft 每日推荐

每天北京时间 06:00 从本地音乐重新选出最多 30 首，保存在固定的「每日推荐」歌单里。选曲使用本机收藏、近期听完或跳过的记录，并降低近两期选中歌曲的权重。只有音箱识别到「放歌」时才自动投放。已有歌曲点播规则由智能音箱插件继续执行。

需要 SongLoft 2.13.13 或以上版本，以及启用语音监听的官方「智能音箱」插件。运行 `npm ci`、`npm test` 和 `npm run build`，在 SongLoft 插件管理中上传 `dist/daily-recommendation.jsplugin.zip`。在歌单生成之后，通常可以直接从曲库播放。接口 `GET /api/v1/jsplugin/daily-recommendation/status` 提供生成和监听状态，需要 SongLoft 登录。

播放记录只存于插件的本地存储，包含歌曲 ID、播放或跳过次数和最近时间。音箱消息经由 SongLoft 自身的监听连接接收，插件不会保存语音文本。
