# AGENTS.md

Kettu 插件「AI 朗读」（清单名 `voice-reader`）。改代码前先读 `README.md` 和 `plugin.json`；Kettu 插件 API 以本目录 `index.d.ts` 为准（沙盒里只有全局 `kettu`，没有 Node API）。

## 目录

- `plugin.json`：清单，权限保持最小（`network:api.xiaomimimo.com`、`process.run`、`sessions.summary`、`sessions.content`、`prompt.attach`），不要加 `files.*`。
- `sh.kettu/main.js`：全部插件逻辑（纯函数在上，事件接线在下）。
- `test/main.test.mjs`：`node --test`，用假 `kettu`、假 SSE 与假进程，不联网、不真正播放。
- `sh.kettu/speaker.svg`、`sh.kettu/stop.svg`、`assets/icon.png`：消息朗读按钮图标、朗读时的状态栏停止图标与插件图标。
- `.kettu/listing.json`：Marketplace 发布用的英文兜底名称/简介、中文 locale、标签与示例文案；`CHANGELOG.md`：发布说明。
- `index.d.ts`、`manifest.check.ts`、`tsconfig.json`：类型与清单结构检查。

## 命令

```sh
npm test
npm run typecheck
```

## 约定

- 不要提交真实 API Key。Key 是 `secret` 设置，只存在系统钥匙串，脚本用 `settings.secret` 读取。
- 不要打印 / toast / 日志 / 命令行参数里带回复正文或 API Key。回复文本只发往 `api.xiaomimimo.com`；播放命令是固定字符串，数据走 stdin。
- MiMo TTS 目前限时免费，文案（manifest、README、设置说明）要如实说明，不要写「永久免费」。
- 分段上限 2000 字是 MiMo TTS 跑偏的实测操作点；改分段逻辑要补/跑测试。
- 新增设置项或视图时同步改 `plugin.json`，`npm run typecheck` 会检查清单结构。
- 插件脚本不能改设置（设置是用户的），「声音」视图只提供试听，音色选择在设置页。
- 停止逻辑必须同时：递增 `generation`（含 `invalidate()`）、清空 `waiting`、`network.close` 活动句柄、`process.kill` 当前播放进程。新任务开始前也要 `invalidate()`，避免并发点击共享同一个 token。
- 发送新消息自动停止由 `session.beforeSend` 触发，默认开启（`stopOnSend` 缺省/为 null 也按开启），用户明确设为 `false` 才不打断；该 hook 只有 0.5 秒，不要在里面做耗时操作。启用后递增 `sendEpoch`，`session.turnEnded` 启动/排队前要重新检查，避免收尾中的旧回复在用户发送后突然开读。
- 自动朗读只读 `session.output` 中 `kind === 'reply'` 的最终回复分片（`tool` 会重置连续回复，`thinking` 忽略）；不要用 `sessions.read` 的 `assistant` 直接朗读，其中会包含工具/命令步骤。
- 自动朗读默认先播报会话标题（`announceTitle` 缺省/null 都按开启）；标题与回复一起作为 `assistant` 文本发给 TTS。会话标题为空时用「未命名会话」代替。
- Kettu 0.1.109 不支持动态改 `message.action` 按钮图标；朗读态用 `statusbar.item`（id `speaking`，图标 `stop.svg`、文案「停止朗读」）提示并可点击停止。
- AI 等待回复时朗读由 `session.needsUser` 触发（默认开启 `readWhenWaiting`）；需等 300ms 让 `session.output` 刷出，再用 `sessions.read({ limit: 1, tools: true })` 从 pending 工具的 `input.questions`／`title` 提取问题卡；选项带 `1.` 编号；普通工具权限审批必须忽略，避免误读命令。有 `input.questions` 时只取它，忽略同卡的 `pi-ui-*` 标题占位工具（否则同一问题会被拼成两段：先问题+选项、再只有问题）。用 `lastWaitingRead`（pending 工具 id 或问题文本）和 `waitingInFlight` 会话锁去重，避免重复或并发的 `needsUser` 事件反复朗读；`turnEnded` 和 `beforeSend` 时清掉该会话记录。
- 同一时间只允许一个播放任务（`playingJob` / `currentRun`）；已有朗读时其他会话的 `session.turnEnded` 自动回复只进 `waiting` 队列，不启动第二个进程，不能改成并行播放。
- 第一版只换音色，不做 LLM 改写；未来接其他 TTS 时复用清洗/分段/队列骨架，新增 `synthXxx` 返回 PCM 字节。
