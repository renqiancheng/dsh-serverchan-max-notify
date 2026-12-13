# 发布流程（RELEASING）

本插件通过 GitHub Actions + npm trusted publishing（OIDC）自动发布，
不需要 npm token，也不需要手动输入 OTP。打一个版本 tag，剩下的自动完成。

## 日常发版（标准流程）

1. 改代码 / 文档，本地跑通测试：

   ```bash
   npm install
   npm run check   # 语法检查 + 全部 mock 测试
   ```

2. bump 版本号，并写 CHANGELOG：

   - `package.json` 与 `package-lock.json` 的 `version` 改为新版本
     （遵循 semver：功能 `0.x.0`、修复/文档 `0.0.x`）；
   - `CHANGELOG.md` 顶部加对应版本条目。

3. 提交并推送到 `main`，确认 CI 工作流通过。

4. 打 tag 并推送（tag 名必须与 `package.json` 版本一致，带 `v` 前缀）：

   ```bash
   git pull
   git tag v0.1.3        # 换成实际版本号
   git push origin v0.1.3
   ```

5. `.github/workflows/publish.yml` 自动执行：校验 tag 与版本号一致 →
   安装依赖 → 跑测试 → `npm publish --access public --provenance`
   （trusted publishing，OIDC 换取短期凭证）。

6. 验证发布结果：

   ```bash
   npm view dsh-serverchan-max-notify version
   ```

   npm 上出现新版本即发布成功（registry 同步可能有几十秒延迟）。
   也可以在仓库 Actions 页看 *Publish to npm* 运行是否成功。

7. （可选）在 GitHub Releases 建对应版本说明，附件可放
   `npm pack` 生成的 `.tgz` 与其 `.sha256` 校验文件；
   源码 zip/tar.gz 由 GitHub 自动附上，不用手动上传。

## 一次性配置（已完成，仅供参考/重建时使用）

- npm 账号开启 2FA；首次发布需手动执行一次
  `npm publish --access public` 并完成 2FA 验证
  （本地先 `npm install`，否则 prepack 测试缺 devDependencies 会失败）。
- npm 包 Settings → Trusted publishing 添加 GitHub Actions publisher：
  - Organization or user：`renqiancheng`
  - Repository：`dsh-serverchan-max-notify`
  - Workflow filename：`publish.yml`（只填文件名）
  - Environment：留空
  - Allowed actions：勾选 **Allow npm publish**
- 配置完成后显示 *Pending validation* 是正常状态，
  第一次自动发布成功后自动变为已验证（需在提示的截止时间前完成一次发布）。

## 注意事项 / 踩过的坑

- **工作流必须用 Node 24**（自带 npm 11）。trusted publishing 要求
  npm ≥ 11.5.1；Node 22 自带的 npm 10.x 拿不到 OIDC 凭证，
  发布会被 npm 以 `404 Not Found - PUT ...` 拒绝（不会明说原因）。
- **重跑失败的 Publish 运行用的是 tag 那个提交里的工作流**，
  之后在 `main` 上改工作流不会影响重跑。改了工作流后要重新发布，
  把 tag 移到最新提交再推送：

  ```bash
  git pull
  git tag -d v0.1.3
  git push origin :refs/tags/v0.1.3
  git tag v0.1.3
  git push origin v0.1.3
  ```

  注意：删远程 tag 会让绑定的 GitHub Release 变为草稿，
  之后编辑该 Release、重新选 tag 再发布即可。
  如果 tag 指向的提交版本号与 tag 不一致，工作流的版本校验会直接失败——
  先确认 `package.json` 版本与 tag 一致再打 tag。
- **tag 不能重复**：建 GitHub Release 时选的新 tag 会被创建并占用，
  之后本地再打同名 tag 不会生效。发版前先确认目标 tag 不存在。
- npm 上出现 `0.0.0-stage` 占位版本是 staged publishing 的正常现象，
  正式版本发布后 `latest` 会指向正式版，占位版可忽略。
- 发布包内容由 `package.json` 的 `files` 字段限定
  （`lib/`、`cordis.patch.yml`、README、LICENSE、CHANGELOG、SECURITY），
  `node_modules` 与测试文件不会进包。仓库直接提交构建好的 `lib/`，
  GitHub 直装不需要构建脚本。
- 任何 token / OTP / SendKey 都不要写进仓库或发到聊天里；
  trusted publishing 全程无长期凭证。
