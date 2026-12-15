# AGENTS.md — 本仓库的 Agent 工作约定

本文件给在本仓库工作的 AI agent 与贡献者看。完整发版流程以
[RELEASING.md](RELEASING.md) 为准；本文件只把 agent 最容易漏掉的规则写在前面。

## 发布规则（重要）

**发版提交后必须打 tag 标签并推送 tag，才能自动 npm 发版；只提交并推送
`main` 不会发布到 npm。**

- 唯一触发自动发布的是推送符合 `v*` 的 tag：
  `.github/workflows/publish.yml` 以 `on.push.tags: ["v*"]` 触发
  GitHub Actions，经 npm trusted publishing（OIDC，无 token、无 OTP）
  自动 `npm publish`。
- 标准发版顺序：
  1. 改代码/文档，跑通 `npm install` 与 `npm run check`；
  2. bump 版本号：`package.json` 与 `package-lock.json` 的 `version`
     改为新版本（遵循 semver），并在 `CHANGELOG.md` 顶部加对应条目；
  3. 提交并推送到 `main`，确认 CI 通过；
  4. 打 tag 并推送（tag 名必须与 `package.json` 版本一致，带 `v` 前缀，
     例如版本 `0.1.5` 对应 tag `v0.1.5`）：

     ```bash
     git tag v0.1.5        # 换成实际版本号
     git push origin v0.1.5
     ```

  5. 等 *Publish to npm* 工作流成功，并用
     `npm view dsh-serverchan-max-notify version` 验证新版本已上线。
- tag 与 `package.json` 版本不一致时，工作流的版本校验会直接失败，不会发版。
- tag 不能重复：发版前先确认目标 tag 不存在（本地 `git tag -l`、
  远端已占用时本地同名 tag 不会生效）；在 GitHub 新建 Release 时选的新 tag
  也会占用同名 tag。
- 没有 bump 版本号的普通提交（例如只改文档、截图）不要顺手打 release tag；
  只有明确要发版时才按上面顺序打 tag。
- 不要手动 `npm publish` 代替上述流程（首次发布的一次性手动配置除外，
  见 RELEASING.md）；任何 token / OTP / SendKey 都不要写进仓库或发到聊天里。

## 常用命令

```bash
npm install     # 安装 devDependencies（cordis / schemastery）供测试导入
npm test        # node:test，全部 mock fetch，不发真实推送、不需要真实 key
npm run check   # 语法检查 + 测试
```

## 仓库要点

- `lib/index.js`：插件入口（事件订阅、错误分类、消息组装、SCMax 发送、设置页路由）。
- `client.js`：设置页（设置 > Server酱通知：Token / 标题前缀后缀 / 测试通知）。
- `cordis.patch.yml`：bundle 插入行；`package.json` 的 `dsh.bundle` 声明插件形态。
- 密钥只从设置页 Token、环境变量或密钥文件读取，通知与日志里一律脱敏。
