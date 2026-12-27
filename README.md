# kettu-plugin-voice-reader

Kettu 插件「AI 朗读」（清单名 `voice-reader`）：把 AI 回复交给语音合成模型朗读出来，替代系统朗读的生硬音色。

首个接入的 TTS 是**小米 MiMo TTS**（`mimo-v2.5-tts`），沿用官方「朗读」插件的骨架（Markdown 清洗、消息按钮、自动朗读、排队、状态栏停止），把发声从系统 `say` 换成「MiMo 流式合成 PCM + 本地拼 WAV + `afplay` 播放」。也可以一键切回系统 `say` 做离线兜底。

> **已上架 Kettu Marketplace（审核通过）**：[AI 朗读 · @mlosun/voice-reader](https://kettu.sh/marketplace/@mlosun/voice-reader)。
>
> **重要：MiMo TTS 目前是限时免费，不是永久免费**；免费期限、额度和价格以小米官方为准，可能随时调整或收费。
>
> **MiMo API Key 申请地址**：<https://mimo.mi.com/platform/console/api-keys>（需小米账号登录；注册/登录入口：<https://mimo.mi.com/platform/console/balance>，账号注册：<https://id.mi.com/>）。本插件使用 OpenAI 兼容地址 `https://api.xiaomimimo.com/v1`，请申请**按量付费 API Key**（`sk-` 开头），不要填 Token Plan 的 `tp-` Key（它的 Base URL 不同）。官方文档：[首次调用 API](https://mimo.mi.com/docs/zh-CN/quick-start/summary/first-api-call) / [MiMo TTS 文档](https://mimo.mi.com/docs/zh-CN/quick-start/usage-guide/audio/speech-synthesis-v2.5)。
>
> 非官方插件。回复文本会发送给小米 MiMo API。

## 功能

- 每条 AI 回复的工具栏上有「朗读 / 停止」按钮（也可配合选中文字使用）；朗读时再点一次即可停止。
- 可开启「自动朗读新回复」：每轮结束后自动朗读最后一条回复，多个会话依次排队；同一时间只播放一条，其他会话的新回复只排队等待，不会叠音。自动朗读开头会先播报会话标题（如「来自 会话A。」），多个会话同时工作时也能听出是哪条会话；可在设置关闭「自动朗读时播报会话标题」。
- 自动朗读只读最终回复：只取 `session.output` 里 `kind === 'reply'` 的流式分片，忽略思考过程（`thinking`）和工具/命令步骤（`tool`）。
- AI 等待我回复时朗读：默认开启。AI 弹出提问/选题卡停住等你回答时，会先朗读它此前写出的说明以及问题卡的问题和带编号的选项（普通工具权限审批不会误读），且同一张问题卡不会重复朗读；可在设置关闭「AI 等待我回复时朗读」。
- 朗读时 composer 下方状态栏出现方形停止按钮和「停止朗读」，副标题显示正在朗读 / 第几段 / 排队数量（自动排队时会带会话标题），点击即可停止；开始朗读的提示也会说明再点一次喇叭可停。
- 发送新消息自动停止：默认开启。你在朗读期间发送下一条消息时，会立即停止当前朗读并清空待播队列；可在设置里关闭「发送新消息时停止朗读」。
- 停止会立即打断当前 `afplay`，清空待播队列，并关闭还在下载的音频流。
- Markdown 清洗：代码块、表格、链接地址、行内代码、加粗/斜体/删除线等标记不会读出来；只有代码的回复手动点按钮会给提示，自动朗读时读一句提示。
- 分段：按段落切分，每段最多 2000 字；超长段落按句子再切，仍超长则按字符硬切。MiMo TTS 是 LLM 驱动的，长文本会跑偏。
- 边播边合成下一段，减少段与段之间的等待。
- 插件页下方「声音」视图：显示引擎、API Key 是否填写、当前音色、自动朗读 / 播报会话标题 / 等待回复朗读 / 发送新消息停止状态，并可逐个试听 MiMo 预置音色或系统声音。
- 可切回系统朗读（macOS `say`）离线兜底；没填 API Key 时不会发任何网络请求。

## 安装

### 从 Kettu Marketplace 安装（推荐）

1. 打开 [AI 朗读 · @mlosun/voice-reader](https://kettu.sh/marketplace/@mlosun/voice-reader)，或在 Kettu 的插件市场搜索「AI 朗读」。
2. 在 Kettu 中同意权限卡片：`network:api.xiaomimimo.com`、`process.run`、`sessions.summary`、`sessions.content`、`prompt.attach`。
3. 在插件「AI 朗读」的设置页填写 **MiMo API Key**（申请地址：<https://mimo.mi.com/platform/console/api-keys>，详见下方「获取 MiMo API Key」）。Key 是 `secret` 设置，只保存在系统钥匙串里，只有插件脚本可读，Kettu 不回显、不写日志、不同步、不给 agent。

### 从本目录安装（本地开发 / 自用）

1. 打开 Kettu → **设置 → 插件**（或插件市场里的本地/开发入口）。
2. 选择从文件夹安装，指向本目录 `~/CNB/kettu-plugin-voice-reader`。
3. 同意权限卡片，然后按上面的第 3 步填写 MiMo API Key（或把朗读引擎切到「系统朗读」离线兜底）。

安装后入口：

- **消息工具栏**：每条 AI 回复上的「朗读 / 停止」按钮。
- **状态栏**：朗读时 composer 下方出现方形停止图标和「停止朗读」，点击停止。
- **插件页**：设置 → 插件 → AI 朗读，下方是「声音」视图（状态与试听）。
- **Search**：搜索「停止朗读」可执行停止 action。

## 获取 MiMo API Key（限时免费）

1. 打开小米 MiMo API 开放平台的 **API Keys 页面**：<https://mimo.mi.com/platform/console/api-keys>。
   - 没有小米账号可在 <https://id.mi.com/> 注册，或从控制台 <https://mimo.mi.com/platform/console/balance> 登录。
2. 在「API Keys」页面创建一个**按量付费 API Key**（`sk-` 开头）。本插件走 OpenAI 兼容地址 `https://api.xiaomimimo.com/v1`；不要使用 Token Plan 的 `tp-` Key，它的 Base URL 是另一个域名（`token-plan-cn.xiaomimimo.com`）。
3. 回到 Kettu：**设置 → 插件 → AI 朗读 → MiMo API Key**，粘贴并按回车/点输入框外保存（Kettu 没有保存按钮）。Key 只存系统钥匙串，不会回显。

**注意：MiMo TTS 目前是限时免费，不是永久免费。** 小米官方以后可能调整价格、额度或结束免费期；如果不再免费或服务不可用，请把「朗读引擎」切到「系统朗读（say）」离线兜底，或停用本插件。参考文档：[首次调用 API](https://mimo.mi.com/docs/zh-CN/quick-start/summary/first-api-call)、[语音合成（MiMo-V2.5-TTS 系列）](https://mimo.mi.com/docs/zh-CN/quick-start/usage-guide/audio/speech-synthesis-v2.5)。

## 设置项

| 设置 | 说明 |
| --- | --- |
| 朗读引擎 `engine` | 默认「小米 MiMo TTS（限时免费）」；可切到「系统朗读（say，离线兜底）」。 |
| MiMo API Key `apiKey` | `secret`，存系统钥匙串，仅脚本可读；在 <https://mimo.mi.com/platform/console/api-keys> 申请；选择系统朗读时隐藏且不需要。 |
| 音色 `voice` | 预置音色：中文 冰糖（女）、茉莉（女）、苏打（男）、白桦（男）；英文 Mia（女）、Chloe（女）、Milo（男）、Dean（男）。默认冰糖。 |
| 朗读风格 `style` | 可选的一句自然语言（如「语速稍慢，语气温柔」），作为 `user` 消息传给 MiMo，不会被朗读；留空用默认风格。 |
| 自动朗读新回复 `auto` | 默认关闭。开启后每轮结束自动朗读最后一条回复（只读最终回复，不读思考与工具步骤），多会话排队。 |
| 自动朗读时播报会话标题 `announceTitle` | 默认开启。自动朗读开头先读「来自 会话标题。」，便于多个会话同时工作时分辨声音来源；关掉后不带标题。 |
| AI 等待我回复时朗读 `readWhenWaiting` | 默认开启。AI 弹出提问/选题卡等你回答时，先朗读它此前的说明和问题卡文本（选项带 1、2… 编号）；同一张问题卡只读一次，普通工具权限审批不会误读；关掉后跳过。 |
| 发送新消息时停止朗读 `stopOnSend` | 默认开启。你发送下一条消息时立即停止当前朗读并清空待播队列；关掉后发送消息不打断正在朗读的内容。 |

音色在设置里选择；「声音」视图只负责查看与试听（Kettu 的设置只能由用户改，脚本不能代改）。

## 权限与数据去向

| 权限 | 用途 |
| --- | --- |
| `network:api.xiaomimimo.com` | 只访问 `https://api.xiaomimimo.com/v1/chat/completions`，流式请求 MiMo TTS。 |
| `process.run` | 启动本地播放：`/bin/sh` 跑固定脚本（`mktemp` → `cat` 写入临时 WAV → `afplay` → 删除），以及系统兜底的 `say -f -`。命令参数固定，不含回复文本、不含 API Key。 |
| `sessions.summary` | 监听 `session.turnEnded`、`session.needsUser`，知道哪个会话回合结束或等待用户回复。 |
| `sessions.content` | 监听 `session.output` 流式事件，只保留 `kind === 'reply'` 的最终回复分片；等待提问时用 `sessions.read({ limit: 1, tools: true })` 读取 pending 问题工具的标题/input 以提取问题卡文本；`thinking` 与 `tool` 内容不朗读、不保存。 |
| `prompt.attach` | 监听 `session.beforeSend`，在用户发送下一条消息时停止当前朗读。监听不返回附加内容、不改写也不扣留消息，不查看消息文本；若关闭 `stopOnSend` 则不做任何事。 |

**数据去向**：只有选择 MiMo 引擎并点击朗读 / 开启自动朗读时，清洗后的回复文本（自动朗读时含会话标题前缀、可选风格指令；等待回复朗读时含问题卡文本与选项）会 POST 到 `api.xiaomimimo.com`。API Key 只放在请求头 `api-key` 中，不写进命令、日志、状态栏或错误提示。MiMo TTS 目前限时免费（非永久免费）。

**本地音频**：播放用系统临时目录的 WAV 文件，文件名随机（`kettu-voice-reader.XXXXXX`），播完、停止或进程退出时由 `trap` 删除。插件不读取也不写入项目文件，不需要 `files.read` / `files.write` / `files.anywhere` 权限。

**系统朗读兜底**：引擎切到「系统朗读」后完全离线，不联网、不读取 API Key，只调用 macOS 自带的 `say`。如果 MiMo 以后收费、限免结束或服务不可用，直接切这个引擎即可。

**隐私说明**：自动朗读会把回复正文发给小米 MiMo API；不想发送时请把引擎切到系统朗读或关闭自动朗读。

## 停止 / 停用 / 卸载

- 朗读过程中：点状态栏方形停止按钮「停止朗读」、再点一次该消息的「朗读 / 停止」、或搜索 action「停止朗读」。
- 临时停用：把「自动朗读新回复」关掉（只影响之后的新回复；正在播或已排队的请点停止），或把引擎切到「系统朗读」。
- 彻底停用：Kettu 插件页关闭或卸载「AI 朗读」；卸载后系统钥匙串里的 API Key 也不会再被读取。

## 工作原理

1. `session.output` 按 entry 暂存每个会话的 `reply` 分片，`tool` 之后的连续 `reply` 才是最终回复，`thinking` 自动忽略；`slot.run`（消息按钮）、`action.run`（停止）、`session.turnEnded`（自动朗读）、`session.needsUser`（等待提问卡）进入同一套队列/播放流程；`session.beforeSend`（用户发送新消息）在 `stopOnSend` 开启时触发停止，并递增 `sendEpoch` 跳过于收尾中的旧自动朗读。
2. 等待提问时（`session.needsUser` 且 `readWhenWaiting` 开启）等 300ms 让 `session.output` 批处理刷出，再用 `sessions.read({ limit: 1, tools: true })` 从 pending 工具的 `input.questions`（有 input 时忽略同卡 `pi-ui` 标题占位，避免重复读一遍只有问题的段落；没有 input 时才用 `kind === 'other'` 标题兑底）提取问题卡文本，选项格式化为 `1. xx；2. xx`，按 pending 工具 id 去重（同一张卡不重复读），拼接提问前的回复一起朗读；普通工具权限审批不会触发。
3. 自动朗读在 `session.turnEnded` 取走并清空捕获的最终回复；开启 `announceTitle` 时先拼接「来自 会话标题。」；`readable()` 按官方 read-aloud 的规则清洗 Markdown。
4. `splitChunks()` 分段（每段 ≤ 2000 字）；MiMo 的 `buildRequest()` 把正文放在 `role: assistant`，可选风格放 `role: user`，`audio: { format: 'pcm16', voice }`，`stream: true`。
5. 用 `network.open` + `network.read` 读 SSE（`choices[0].delta.audio.data` 的 base64 PCM16），纯 JS 解码拼接，按 24kHz 单声道 16 位加 WAV 头。
6. 通过 `process.start` 启动固定的 `/bin/sh` 脚本，`process.write` 分块送 base64 WAV 到标准输入，shell 写入随机临时文件后 `afplay` 播放；出错时 `process.output` / `process.exit` 把 stderr 最后一行显示成 toast。
7. 停止、新任务开始或播放失败时会递增 generation、关闭网络句柄、清空待播队列，并对当前播放进程发 `process.kill`；旧任务的异步流程看到 token 变化会安静退出。

### 以后扩展

`main.js` 中 `engine` 分支负责选择引擎，`synthMimo` / `playJob` / `playPcm` 分开：以后接其他 TTS 厂商时，保留清洗、分段、队列、状态栏骨架，新增一个 `synthXxx` 返回 PCM 字节即可。第一版不做 LLM 口语化改写；如以后要加，可在 `readable()` 与 `splitChunks()` 之间加一层改写，`style` 设置只是传给 TTS 的发音风格指令，不是改写。

## 开发与验证

```sh
npm test          # node --test test/，用假 kettu + 假 SSE/进程测逻辑
npm run typecheck # tsc --noEmit，检查 main.js 与 plugin.json 结构
```

- `index.d.ts` 是 Kettu 本机的插件 API 类型（API 1）；升级 Kettu 后可换成本机安装目录里的最新版本。
- `manifest.check.ts` 用类型检查校验 `plugin.json` 的字段与层级。
- 测试不会访问网络、不启动真实 `afplay`；真实 MiMo 调用需要用户在插件设置里填自己的 API Key 后手动验证。
- 实机检查插件：安装后可在 Kettu 里用 Reload 重载插件，检查各 view / action。

## 发布状态与检查

- 当前仓库版本 `0.3.0`（待发布）；已上架版本为 `0.2.0`：<https://kettu.sh/marketplace/@mlosun/voice-reader>。
- 发布新版本前用 `marketplace_check` 检查本目录：结构、文件大小、权限、图标、敏感信息与 `.kettu/listing.json` 文案长度。
- `.kettu/listing.json` 提供英文兜底名称/一句话简介、中文 locale、标签与示例；截图未附（可选），可在发布页补。
- 版本变更时保持 README、权限说明、限免说明与 `CHANGELOG.md` 准确；发布说明可直接用 `CHANGELOG.md` 对应版本段落。
- 0.3.0 新增 `session.needsUser` 事件与 `readWhenWaiting` 设置：AI 等待回复的提问卡也会自动朗读（问题文本 + 选项）。
- 0.2.0 新增 `prompt.attach` 权限与 `session.beforeSend` 事件：默认在用户发送新消息时停止朗读（可在设置关闭 `stopOnSend`）。
- 0.2.0 新增 `session.output` 事件读取最终回复（忽略思考与工具步骤），并在朗读时显示方形停止按钮。
- 0.2.0 新增 `announceTitle` 设置（默认开启）：自动朗读前先播报会话标题，便于分辨多会话声音来源。
- 仓库不含真实 API Key；测试只用假 key。

## 已知限制

- 目前只在 macOS 上播放（`afplay` / `say`）；其他系统会被播放进程报错提示。
- MiMo TTS **限时免费（不是永久免费）**，价格、额度与免费期以小米官方为准；本插件不做用量统计。
- 超长回复会拆成多段，每段一次 TTS 请求，耗时与额度消耗相应增加。
- 系统朗读兜底使用 macOS 默认系统声音，不提供系统语音选择。
- Kettu 0.1.109 的插件 API 不能动态切换 `message.action` 按钮的图标（按钮只在 `slot.run` 未返回时显示忙碌态且不能再点）；所以朗读时改为在 composer 下方显示方形停止图标 +「停止朗读」按钮，同时原喇叭按钮再点一次仍可停止。
- `stopOnSend` 使用 `prompt.attach` 监听 `session.beforeSend`；向一个正在运行的回合追加/注入消息时，Kettu 只把这个事件发给有 `prompt.rewrite` 权限的插件，所以该特殊场景不会打断无关会话的手动朗读。普通的发送下一条消息会正常停止。
- 等待回复朗读的问题卡文本依赖 Kettu 暴露的 pending 工具调用（`input.questions` 或 `title`）；如果某种 agent 用纯非工具卡片（如 genui/decision）提问且没有对应 pending 工具文本，则只能读到提问前的说明，读不到卡片正文。

## English summary

Unofficial Kettu plugin **AI Read Aloud** (`voice-reader`), available on the Kettu Marketplace at <https://kettu.sh/marketplace/@mlosun/voice-reader>. It reads AI replies through Xiaomi MiMo TTS (`mimo-v2.5-tts`) and plays the resulting 24kHz PCM16 stream locally with macOS `afplay`; it can fall back to the system `say` voice. Auto-reading uses only `kind === 'reply'` chunks from `session.output`, ignoring thinking and tool/command steps. Auto-reads announce the session title first (setting `announceTitle`, on by default) so you can tell which session is speaking. When AI pauses on a question card waiting for your reply, it also reads the preceding text plus the question and numbered options (setting `readWhenWaiting`, on by default; plain tool approvals are ignored; the same card is read once). While reading, the composer status row shows a square Stop button labelled Stop reading aloud; clicking the speaker action again also stops (Kettu 0.1.109 cannot dynamically change a `message.action` icon). Sending a new message stops the current reading by default (setting `stopOnSend`). Reply text is sent to `api.xiaomimimo.com` when MiMo is selected. **MiMo TTS is free for a limited time only, not permanently**; create a pay-as-you-go API key at <https://mimo.mi.com/platform/console/api-keys> (the `sk-` key, not the `tp-` Token Plan key). Requires `network:api.xiaomimimo.com`, `process.run`, `sessions.summary`, `sessions.content` and `prompt.attach`; the API key is kept in the system key store as a secret setting. See the Chinese sections above for setup, privacy and fallback details. MIT.

## License

MIT
