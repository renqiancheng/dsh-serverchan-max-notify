# Changelog

## 0.1.7

- 修复设置页保存标题前缀/后缀报 `Plugin entry "serverchan-max-notify"
  has no volatile fields（HTTP 500）`：`titlePrefix`/`titleSuffix` 改为
  `.volatile()` 字段，`settings.update` 可持久化并热更新、保存后即时
  生效无需重启（`settings` 不可用时回退 `configEditor` 同步本地镜像）。
  同时服务端校验空 patch，避免误传空值覆盖已保存配置。
- 设置页拆分为独立保存：「标题前缀」后加「保存前缀」按钮、
  「标题后缀」后加「保存后缀」按钮，各自单行只提交自己字段、互不影响；
  「发送测试通知」单独成行。

## 0.1.6

- 修复设置导航图标仍显示齿轮：除包图标 `icon.svg`（插件页用）外，
  再经 `settings.section.icon` 插槽注册铃铛小图标（按分区 id 匹配、
  `currentColor` 随导航状态着色），不再回退默认齿轮字形。
- 设置页文案统一为官方名称 Key：「Server酱 Key」状态行、「Key」
  输入标签、「保存 Key / 清除已存 Key」及相关提示与宿主报错；
  内部标识（环境变量 `SERVERCHAN_SENDKEY`、配置 `sendkey`）不变，
  已保存的 Key 与配置方式不受影响。

## 0.1.5

- 修复 DSH 0.3 下设置页一直“读取中…/宿主未连通”：宿主路由改为经
  `ctx.inject(["webServer"], …)` 等 webServer 就绪后再注册（与内置插件
  一致），不再在 `apply` 时一次性 `ctx.get("webServer")` 取不到就静默
  放弃；注册成败现在都会记日志。设置页请求加 10 秒超时与同源凭据，
  读取失败时进入独立错误态（不再误报“未配置”）、操作禁用防误写空值，
  并显示真实错误（含 HTTP 状态）与“重试读取”。
  `engines.dsh` 放宽到 `<0.4.0`（已在 0.3.0-rc.2 运行版验证）。
- 设置导航图标改为铃铛（`icon.svg`，声明包 `icon` 与 `./icon` 导出，
  不再显示默认齿轮）；设置页字号统一、Token 行不再换行。

## 0.1.4

- 新增可视化设置页：DSH「设置 > Server酱通知」，可直接填写/清除
  Server酱 Max Token（存入 DSH 凭据存储，不写入配置文件、不回显明文，
  保存后即时生效、无需重启）与通知标题前缀/后缀（经设置服务写回插件
  配置保存时自动重载），并可一键发送测试通知。
- SendKey 改为每次发送时解析：凭据存储 > 环境变量 > 配置 > 密钥文件；
  未配置或格式不对时插件保持监听（仅警告并暂不发送），在设置页补填
  Token 后即时恢复，不再需要重启 DSH。
- 无界面环境（无 webServer）下设置页不可用，环境变量/配置文件方式不变。

## 0.1.3

- 新增标题前后缀配置 `titlePrefix` / `titleSuffix`（默认空，不配时标题
  与之前完全一致、装上就能用）：多台电脑共用一个 SendKey 时，可给每台
  机器配不同标识（如 `[工作站]`、`@家用机`），所有通知类型的标题都会
  自动带上。空格折叠修剪；正文标题过长时截断正文、前后缀优先保留在
  SCMax 的 100 字标题上限内；前后缀同样脱敏。

## 0.1.2

- README 完善：新增「快速开始」三步上手与「常见问题」（收不到通知排查、
  错误去重、子代理、单向提醒、密钥脱敏、旧版迁移）。
- 无功能变更；本版本经 GitHub Actions trusted publishing 发布到 npm。

## 0.1.1

- 文档与发布流程完善：README 增加 npm 安装方式与版本徽章、英文简介、
  卸载说明；新增 CI 与 npm trusted publishing 发布工作流。
- 本版本通过 GitHub Actions 以 trusted publishing（OIDC）发布到 npm，
  无功能变更。

## 0.1.0

- 首个版本：DSH bundle 插件（`dsh.bundle` + `cordis.patch.yml`，
  入口导出 `name` / `Config` schema / `apply`）。
- Server酱 Max 新版接口 `POST https://<uid>.max.ft07.com/v1/send`
  （Bearer 鉴权、JSON、title/desp/short/tags 限长、错误码与
  `X-Request-ID` 日志、瞬时失败重试、429 默认不重试）。
- 回合结束通知（completed / blocked / error / max-tokens / aborted）。
- 模型报错通知：`agent/request-error`、`llm/retry`、`turn/end` error
  三路汇合，分类为速率超限 / 额度不足 / 鉴权 / 超时 / 网络 / 服务商 /
  上下文超限等，附建议处理方式，去重窗口防刷屏。
- 待确认通知：`ask_user_question` 提问、`exit_plan_mode` 计划评审、
  `approval/asked` 权限批准、`user-questions/request` 直接提问，
  跨通道按内容去重。
- 全面脱敏（SendKey / API key / Bearer / 凭据赋值），推送
  fire-and-forget，失败不影响 agent。
