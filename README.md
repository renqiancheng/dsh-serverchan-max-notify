# 🔔 dsh-serverchan-max-notify

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![GitHub stars](https://img.shields.io/github/stars/renqiancheng/dsh-serverchan-max-notify?style=social)](https://github.com/renqiancheng/dsh-serverchan-max-notify/stargazers)
[![DSH plugin](https://img.shields.io/badge/DSH-plugin-4c8dff)](https://github.com/topics/dsh-plugin)
[![npm](https://img.shields.io/npm/v/dsh-serverchan-max-notify.svg)](https://www.npmjs.com/package/dsh-serverchan-max-notify)

DeepSeek Harness（DSH）插件：把 **回合完成、模型报错、需要你确认** 三类时刻通过
[Server酱 Max（SCMax）](https://doc.max.ft07.com/) 推送到手机。

![DSH 设置页的 Server酱通知设置](docs/images/settings-page.png)

> 在 DSH「设置 > Server酱通知」里填写 SendKey 与标题前缀/后缀，并可发送测试通知。

![手机 SCMax App 收到的 DSH 完成与待确认通知](docs/images/phone-notifications.png)

> 手机 SCMax App 的消息列表：回合完成、待确认等通知一目了然。

> **English summary:** A DeepSeek Harness (DSH) plugin that pushes ServerChan Max
> notifications to your phone when a turn completes, when a model call fails
> (classified: rate limits, API key/auth failures, quota, timeout, network,
> provider 5xx, context overflow), and when the agent is waiting for your
> confirmation, choice, input, plan review, or tool approval. Secrets are
> redacted from every notification and log; duplicate errors are deduped.
> Install: the desktop plugin manager can also install it by package name
> `dsh-serverchan-max-notify`
> （桌面端插件管理器也可按包名 dsh-serverchan-max-notify 安装）。

它解决两个常见漏报场景：

1. **报错没人知道** —— 调用 OpenRouter 免费模型触发速率超限（429）、API 密钥错误
   （401/403）、网络/超时、额度不足等，都会发一条带**错误类别、错误码、HTTP 状态、
   原因摘要、发生时间与建议处理方式**的通知，而不是只说「出错」。
2. **卡在等你确认没人知道** —— agent 提问让你选择/填写、工具需要批准、计划需要评审时，
   立刻推送问题与选项摘要，提醒你回到 DSH 处理。

> 🔐 本仓库不含任何 SendKey。密钥只从环境变量、插件配置或密钥文件读取，
> 并在所有通知与日志中脱敏。

## 功能一览

| 时机 | 触发机制（DSH 官方事件） | 默认 |
| --- | --- | --- |
| 回合完成 / 阻塞 / 超出输出上限 / 中断 | `session/event` 的 `turn/end` | ✅ |
| 回合以错误结束（含结构化 `LlmFailure`） | `turn/end` reason `error` | ✅ |
| 模型请求失败（最早时机，含将被重试的失败） | `agent/request-error` waterfall（只观察，始终 `next()` 放行） | ✅ |
| 模型请求失败后已安排重试 | `llm/retry` session 事件 | ✅ |
| agent 提问：确认 / 选择 / 填写 | `tool/call` 的 `ask_user_question` | ✅ |
| 其他插件直接发起的用户提问 | `user-questions/request` waterfall（只观察，始终 `next()` 放行；与上一行按内容去重） | ✅ |
| 工具权限批准 | `approval/asked` session 事件（附工具名、原因、参数摘要） | ✅ |
| 计划评审 | `tool/call` 的 `exit_plan_mode` | ✅ |
| 工具执行错误 | `tool/result` 的 `isError` | ❌（`notifyToolErrors: true` 开启，可能较吵） |

其他特性：

- **错误分类**：速率超限（429）、额度/余额不足、API 密钥/鉴权（401/403）、超时、
  网络、服务商 5xx、上下文超限、空响应等，附针对性的建议处理方式。
- **去重限流**：同一会话同一类错误在去重窗口（默认 600 秒）内只推一次，
  重试风暴不会刷屏；同一提问经两条通道到达也只推一次。
- **不阻塞 agent**：推送是 fire-and-forget，发送失败只写一条脱敏日志，
  绝不影响回合；观察型 waterfall 监听始终调用 `next()`，不改变重试/回答流程。
- **默认跳过子代理会话**，避免内部子任务刷屏（`notifySubagents: true` 可开）。
- **脱敏**：SendKey、API key、`Bearer …`、`api_key=…` 等形态在通知正文与日志中
  一律替换为 `<redacted>`。
- 通知带对话标题、模型、项目目录、Git 分支、会话 ID 与最新回复摘录
  （可用 `includeContext` / `includeReplyExcerpt` 关闭）。
- **多机标识**：多台电脑共用一个 SendKey 时，可给每台机器配不同的
  `titlePrefix` / `titleSuffix`（如 `[家用机]`、`@办公室`），手机上看标题
  就知道是哪台机器发的；不配则标题与默认完全一致。
- **可视化设置页**：「设置 > Server酱通知」可直接填写 Token（存入 DSH
  凭据存储、不写配置文件、保存后即时生效）与标题前缀/后缀，并可发送
  测试通知验证连通性，不必改 YAML（详见「在设置页配置」）。

## 前置条件

- DeepSeek Harness（DSH）。本插件按官方 bundle 规范打包
  （`package.json` 的 `dsh.bundle` + `cordis.patch.yml`，入口导出
  `name` / `Config` schema / `apply(ctx, config)`），`engines.dsh` 声明为
  `>=0.1.1 <0.3.0`。核心的 `turn/end` 与 `ask_user_question` 路径与社区参照插件
  验证过的事件形状一致；`agent/request-error`、`approval/asked`、
  `user-questions/request` 等钩子在宿主发出对应事件时自动生效，旧宿主没有这些
  事件时其余通知不受影响。DSH 仍在 developer preview，升级前请留意其变更说明。
- Node.js ≥ 18（宿主 DSH 的 Node 要求优先）。
- 一个 Server酱 Max 账号与 SendKey（形如 `scx-<uid>-<24 位 base62>`，
  在 [Max 控制台](https://max.ft07.com/) 获取，手机装 SCMax App 接收）。

## 快速开始

三步就能用：

1. **安装插件**（npm 或 GitHub 二选一，见下方「安装」）；
2. **放好 SendKey**：在 [Server酱 Max 控制台](https://max.ft07.com/) 拿到
   形如 `scx-<uid>-<24 位 base62>` 的 SendKey，写入
   `~/.dsh/secrets/serverchan_sendkey` 并 `chmod 600`（其他配置方式见
   「配置 SendKey」）；
3. **重启 DSH**，随便跑一个短回合，手机 SCMax App 收到「回合完成」
   通知即配置成功。

之后 agent 报错（速率超限、API 密钥错误等）或停下来等你确认/选择/批准时，
都会自动推送，不需要再做任何设置。默认配置适合大多数人；想关掉某类通知、
调整去重窗口或标签时，再看「插件配置」。

## 安装

从 npm 安装（推荐，桌面端插件管理器也可按包名 `dsh-serverchan-max-notify` 安装）：

```bash
dsh plugin --profile web add dsh-serverchan-max-notify
```

也可以从 GitHub 直接安装：

```bash
dsh plugin --profile web add github:renqiancheng/dsh-serverchan-max-notify
```

仓库直接提交了构建好的 `lib/`，GitHub 安装不需要构建脚本，也不需要
pnpm build 许可。`@deepseek-ai/cordis` 与 `@deepseek-ai/schemastery`
按官方约定声明为 peerDependencies，由宿主 DSH 提供同一份实例。

本地开发安装：

```bash
git clone https://github.com/renqiancheng/dsh-serverchan-max-notify.git
dsh plugin --profile web add "$PWD/dsh-serverchan-max-notify"
```

## 配置 SendKey

每次发送时按以下顺序取第一个非空值（设置页保存的 Token 优先轮换后即时
生效，其余来源变更后重启 DSH 生效）：

| # | 来源 | 示例 |
| --- | --- | --- |
| 1 | 设置页保存的 Token（DSH 凭据存储） | 「设置 > Server酱通知」页填写保存，见下节 |
| 2 | 环境变量 `SERVERCHAN_SENDKEY` | 在启动 DSH 的环境里 `export SERVERCHAN_SENDKEY='scx-…'` |
| 3 | 插件配置 `sendkey` | 见下方配置示例（注意别把真实 key 提交进 Git） |
| 4 | 环境变量 `SERVERCHAN_SENDKEY_FILE` | 指向 key 文件路径 |
| 5 | 插件配置 `sendkeyFile` | 支持 `~/` 开头 |
| 6 | 默认文件 `$DSH_HOME/secrets/serverchan_sendkey` | 默认 `~/.dsh/secrets/serverchan_sendkey` |

推荐用设置页保存（或用默认文件，与旧版 Server酱通知插件同一路径，
迁移时替换文件内容即可）：

```bash
mkdir -p ~/.dsh/secrets
echo '你的Server酱Max SendKey' > ~/.dsh/secrets/serverchan_sendkey
chmod 600 ~/.dsh/secrets/serverchan_sendkey
```

没有找到 key、或 key 不是 Max 格式时，插件只打印一条警告并暂不发送
（监听保持注册），之后在设置页补填/修正 Token 保存即可即时恢复，
不会让 DSH 启动失败。

## 在设置页配置（推荐）

桌面端/Web 界面打开「设置」，在设置导航里点「Server酱通知」：

- **Server酱 Token**：填入 `scx-<uid>-<24 位>` 后点「保存 Token」。
  Token 存入 DSH 凭据存储，不写入任何配置文件，页面只显示「已配置 +
  来源/掩码」永不回显明文；保存后即时生效、无需重启（含轮换旧 Token）。
  「清除已存 Token」只清除凭据存储里的值；若环境变量或密钥文件里还有
  SendKey，仍会按上表继续生效。无凭据服务的纯命令行环境下此页保存
  会提示不可用，改用环境变量/密钥文件即可。
- **标题前缀 / 标题后缀**：如填 `[家用机]`、`@办公室`，点「保存标题设置」。
  经 DSH 设置服务写回插件配置（等价于下方 YAML 的 `titlePrefix` /
  `titleSuffix`），保存时插件会自动重载一次配置，随后通知标题即带标识。
- **发送测试通知**：用当前生效的 Token 真发一条测试通知，手机 SCMax
  App 收到即说明 Token 与标题设置都通了。

## 插件配置

bundle 自带的 `cordis.patch.yml` 以全默认配置插入 id 为
`serverchan-max-notify` 的行。要改选项，在你的 profile 或 home patch 层
（`$DSH_HOME/profiles/<name>/cordis.patch.yml` 或 `$DSH_HOME/cordis.patch.yml`）
按 id 覆盖。注意官方规则：patch 覆盖整行 `config`，不做深合并，
所以要把需要的键写全。

```yaml
- id: serverchan-max-notify
  config:
    sendkeyFile: '~/.dsh/secrets/serverchan_sendkey'
    notifyToolErrors: true
    errorDedupeSeconds: 900
    tags: ['DSH', '工作站']
    titlePrefix: '[工作站]'
```

多台电脑共用一个 SendKey 时，在每台机器的 patch 层写不同的标题前缀/后缀，
例如家用机配 `titlePrefix: '[家用机]'`、办公室笔记本配 `titleSuffix: '@办公室'`，
收到的通知标题就会变成 `[家用机] DSH 完成：整理发布说明` 或
`DSH 完成：整理发布说明 @办公室`。不配（默认值为空字符串）时标题保持原样，
装上就能用。注意 patch 覆盖整行 `config`，要把需要的键写全。

| 配置项 | 默认 | 说明 |
| --- | --- | --- |
| `sendkey` | — | 内联 SendKey（环境变量优先） |
| `sendkeyFile` | `$DSH_HOME/secrets/serverchan_sendkey` | key 文件路径，支持 `~` |
| `disabled` | `false` | 不删行临时停用 |
| `reasons` | `[completed, blocked, error, max-tokens, aborted]` | 哪些 `turn/end` 原因推送（`interrupted`/`forked` 是恢复/种子标记，永不推送） |
| `notifyQuestions` | `true` | agent 提问（确认/选择/填写）时推送 |
| `notifyApprovals` | `true` | 工具权限批准时推送（审批策略为 `never` 的会话自动拒绝，不推送） |
| `notifyPlanReview` | `true` | 计划评审时推送 |
| `notifyRequestErrors` | `true` | `agent/request-error` 模型失败时推送 |
| `notifyRetryErrors` | `true` | `llm/retry` 安排重试时推送 |
| `notifyToolErrors` | `false` | 工具执行错误时推送 |
| `notifySubagents` | `false` | 子代理会话也推送 |
| `includeContext` | `true` | 通知带标题/模型/目录/分支/会话 ID |
| `includeReplyExcerpt` | `true` | 回合结束通知带最新回复摘录 |
| `timeoutMs` | `10000` | 推送 HTTP 超时 |
| `maxRetries` | `2` | 瞬时失败（网络/5xx）的重试次数；400/401/403 永不重试 |
| `retryOn429` | `false` | SCMax 返回 429 时是否按 `Retry-After` 退避重试 |
| `maxResponseChars` | `8000` | 回复/提问摘录截断长度 |
| `errorDedupeSeconds` | `600` | 同类错误去重窗口（秒），0 表示不去重 |
| `questionDedupeSeconds` | `120` | 同一提问/批准去重窗口（秒） |
| `tags` | `['DSH']` | SCMax 标签（自动附加「完成/错误/待确认」等分类标签） |
| `titlePrefix` | `''`（空） | 标题前缀，如 `[工作站]`，用于多台电脑共用 SendKey 时区分机器；空则不加。同理 `titleSuffix` 为标题后缀。空格自动折叠/修剪，与正文一起拼到 100 字上限内、前后缀优先保留。YAML 改完重启 DSH 生效；也可直接在「设置 > Server酱通知」页填写保存（自动重载配置） |

## 通知长什么样

报错时（标题：`DSH 出错：速率超限（429 / rate limit）`）：

> - **对话标题**：整理发布说明
> - **模型**：openrouter / some-free-model
> - **项目目录**：`/home/you/project`
> - **发生时间**：2026-12-13T10:00:00.000Z
>
> ## 错误详情
> - **错误类别**：速率超限（429 / rate limit）
> - **HTTP 状态**：429
> - **错误码**：`rate_limited`
> - **原因摘要**：Rate limit exceeded…
> - **服务商建议等待**：约 60 秒
> - **建议处理**：稍等片刻再重试；免费模型额度紧张时可切换模型或降低并发……

需要你确认时（标题：`DSH 待确认：整理发布说明`），正文列出每个问题、
选项与说明，并注明需要批准/选择/填写；权限批准则附工具名、原因与
（脱敏后的）调用参数摘要。

## 与旧版 Server酱（Turbo / Server酱³）的区别

| | 旧版 | Server酱 Max（本插件） |
| --- | --- | --- |
| SendKey 格式 | `SCT…` / `sctp<uid>t…` | `scx-<uid>-<24 位 base62>`，区分大小写 |
| 发送入口 | `sctapi.ftqq.com/<key>.send` 或 `<uid>.push.ft07.com/send/<key>.send`（key 在 URL 里） | `POST https://<uid>.max.ft07.com/v1/send`，`Authorization: Bearer <key>`，key 不进 URL |
| 请求体 | form 编码 `title`/`desp` | JSON：`title`（必填，>100 字截断）、`desp`（GFM Markdown，最大 32KB）、`short`（通知栏摘要，>200 字截断）、`tags`（最多 10 个） |
| 成功响应 | `code == 0` | HTTP 200 + `{pushid, message_id}` |
| 错误 | — | 400 `invalid_title`/`invalid_body`、401 `invalid_key`、403 `host_mismatch`/`key_disabled`、429 `rate_limited`（带 `Retry-After`），响应带 `X-Request-ID` 便于排查 |

旧 key 不能直接用在本插件上：启动时会明确警告并保持未启用，
请到 Max 控制台换取 `scx-` 开头的新 key。Max 也提供 SCT/SC3 兼容入口，
但本插件按官方推荐走新版 `/v1/send`。

## 隐私与脱敏

- 通知内容会发送到 Server酱 Max 服务并推送到你的手机。默认包含对话标题、
  模型、项目目录、Git 分支、会话 ID、最新回复摘录、提问/批准内容摘要与
  错误摘要。介意的话关掉 `includeContext` / `includeReplyExcerpt`，
  或调小 `maxResponseChars`。
- SendKey 与常见密钥形态（`sk-…`、`Bearer …`、`api_key=…` 等）在正文与
  日志中自动脱敏；批准通知里的工具参数摘要同样脱敏并截断。
- 推送失败只记日志（含 HTTP 状态、错误码与 `X-Request-ID`），不打印 key 与正文。

## 卸载

```bash
dsh plugin --profile web remove dsh-serverchan-max-notify
```

卸载只移除插件与配置层，不会删除你的 SendKey 文件；如需清理，
手动删除 `~/.dsh/secrets/serverchan_sendkey`。

## 常见问题

**装了插件但收不到通知？**
按顺序排查：① SendKey 是否为 Max 格式（`scx-` 开头，旧版 `sctp`/`SCT`
key 不可用，插件会警告并保持未启用）；② key 文件路径与权限是否正确
（默认 `~/.dsh/secrets/serverchan_sendkey`，建议 `chmod 600`）；
③ 改完配置后是否重启了 DSH（插件只在启动时解析配置）；
④ 手机 SCMax App 是否登录了同一个 Server酱 Max 账号、系统通知权限是否开启；
⑤ DSH 日志里是否有推送失败记录（含 HTTP 状态与错误码，key 已脱敏）。

**为什么同一种错误只收到一条？**
同类错误在去重窗口（默认 600 秒）内只推送一次，避免重试风暴刷屏。
想每条都收，把 `errorDedupeSeconds` 设为 `0`；想更安静就调大它。

**子代理/内部任务会不会刷屏？**
默认跳过子代理会话，只推送主会话。需要时把 `notifySubagents` 设为 `true`。

**能在手机上直接回复确认吗？**
不能。通知是单向提醒，确认/选择/填写仍需回到 DSH 界面完成；
通知的作用是让你第一时间知道「它在等你」。

**SendKey 会不会泄露到通知或日志里？**
不会。SendKey、API key、`Bearer …` 等形态在通知正文与日志中都会被
替换为 `<redacted>`；key 本身只通过 HTTPS 请求头发送给 Server酱 Max，
不出现在 URL 里。详见「隐私与脱敏」。

**从旧版 Server酱插件迁移要注意什么？**
key 文件路径与旧插件相同，但文件内容必须换成 Max 的 `scx-` key；
旧 key 会被识别并警告、插件保持未启用，不会误发到旧接口。

## 已知限制

- 通知是单向提醒：在 SCMax 里点按不会把回答回传给 DSH，确认/选择/填写
  仍需回到 DSH 界面完成。
- 只覆盖走 DSH 官方接缝的确认：`ask_user_question`、`exit_plan_mode`、
  `approval/asked`、`user-questions/request`。某个插件若用自己的 UI 直接弹窗、
  不经这些接缝，本插件感知不到。
- 审批策略为 `never` 的会话不会推送批准提醒（动作已被自动拒绝，无需人工处理）。
- 错误去重意味着：同一类错误在窗口内只提醒一次，包括最终失败那次——
  先收到「报错」提醒后，请回到 DSH 确认回合最终结果。
- 本插件未经真实 SendKey 的在线推送验证（开发与测试全程 mock HTTP）；
  首次使用建议先跑一个短回合确认手机能收到。
- DSH 处于 developer preview，事件形状可能随版本变化；插件对所有事件读取
  都做了防御式处理，形状变化时最坏是某类通知内容降级，不会拖垮 agent。

## 开发

```bash
npm install   # 安装 devDependencies（cordis / schemastery）供测试导入
npm test      # node:test，全部 mock fetch，不发真实推送、不需要真实 key
npm run check # 语法检查 + 测试
```

仓库结构：

```
lib/index.js       插件入口：事件订阅、错误分类、消息组装、SCMax 发送、设置页路由
client.js          浏览器半侧设置页（设置 > Server酱通知：Token / 标题前缀 / 测试通知）
lib/index.d.ts     类型声明
cordis.patch.yml   bundle 插入行
test/plugin.test.mjs  mock 测试
package.json       包元数据 + dsh.bundle 声明
```

发版流程（打 tag 自动发布到 npm，含 trusted publishing 配置与注意事项）
见 [RELEASING.md](RELEASING.md)。

## 致谢与参考

- DSH 官方插件规范：[Package and install a plugin](https://deepseek-harness.github.io/deepseek-harness/en/develop/basic/publish)、
  [Plugin configuration](https://deepseek-harness.github.io/deepseek-harness/en/develop/basic/config)、
  [Sessions](https://deepseek-harness.github.io/deepseek-harness/en/reference/subsystems/session)、
  [User Approval](https://deepseek-harness.github.io/deepseek-harness/en/reference/subsystems/approval)、
  [User Interaction](https://deepseek-harness.github.io/deepseek-harness/en/reference/subsystems/user-questions)
- Server酱 Max 官方文档：[API 总览](https://doc.max.ft07.com/api/)、
  [POST /v1/send](https://doc.max.ft07.com/api/send/)、
  [发送消息与 Markdown](https://doc.max.ft07.com/guide/send-markdown/)
- 灵感来源：社区插件
  [nickhelion/dsh-plugins 的 dsh-serverchan-notify](https://github.com/nickhelion/dsh-plugins/blob/main/packages/serverchan-notify/README.md)
  （MIT）。本插件为独立实现，未复制其源码；在此基础上增加了 Max 接口、
  错误分类与去重、批准/计划评审/直接提问等确认通道。

## 许可证

[MIT](LICENSE)
