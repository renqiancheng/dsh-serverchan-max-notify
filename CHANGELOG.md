# Changelog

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
