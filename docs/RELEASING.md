# Muho 发版流程（Releasing）

Muho 采用 **单命令版本同步 + Git Annotated Tag + GitHub Actions 自动构建发布** 的标准化发版流程。

## 1. 一键发版命令

确保本地工作区干净（`git status` 无未提交改动）后执行：

```bash
# 先预览本次发版会改哪些文件、打什么 tag（不修改任何文件）
bun run release patch --dry-run

# 正式发版并直接推送到 GitHub 触发 CI 自动打包发布：
bun run release patch --push     # 1.0.0 -> 1.0.1（修订版）
bun run release minor --push     # 1.0.0 -> 1.1.0（功能版）
bun run release major --push     # 1.0.0 -> 2.0.0（大版本）
bun run release 1.0.0 --push     # 指定具体版本号（也支持 1.1.0-beta.1 预发布版）
```

> 不加 `--push` 时只会在本地完成版本号同步、提交 `chore(release): vX.Y.Z` 与打本地 tag，方便你确认后再手动执行 `git push origin main && git push origin vX.Y.Z`。

## 2. 脚本自动完成的步骤（[scripts/release.ts](../scripts/release.ts)）

1. 校验 Git 工作区干净，且目标 tag（`vX.Y.Z`）在本地与 `origin` 均不存在；
2. 自动执行发版前检查：
   - `bun test packages/core/test/`
   - `bunx tsc -b apps/web && bun run --cwd apps/web build`
   - `cargo check --manifest-path apps/desktop/src-tauri/Cargo.toml --offline`
3. 原子同步全仓库所有版本文件：
   - `package.json`
   - `packages/{shared,hc-client,core,cli}/package.json`
   - `apps/web/package.json`
   - `apps/desktop/package.json`
   - `apps/desktop/src-tauri/tauri.conf.json`
   - `apps/desktop/src-tauri/Cargo.toml` & `Cargo.lock`
4. 自动提交 `chore(release): vX.Y.Z` 并创建附注标签 `vX.Y.Z`；
5. 带 `--push` 时推送当前分支与 tag 到 `origin`。

## 3. GitHub Actions 自动构建产物（[.github/workflows/release.yml](../.github/workflows/release.yml)）

推送 `v*.*.*` tag 后，CI 自动构建并发布到 `AjaxZhan/muho` GitHub Releases：

- **桌面端应用包**（支持应用内一键升级）：
  - macOS Apple Silicon：`muho-desktop-<ver>-darwin-arm64.app.tar.gz` + `.dmg`
  - macOS Intel：`muho-desktop-<ver>-darwin-x64.app.tar.gz` + `.dmg`
  - Linux x64：`muho-desktop-<ver>-linux-x64.AppImage`
- **独立 CLI / Daemon 二进制包**：
  - `muho-<ver>-{darwin-arm64,darwin-x64,linux-x64,linux-arm64}.tar.gz`
- **完整性校验清单**：
  - `SHA256SUMS.txt`（覆盖全部产物，客户端安装前强制校验）

发布完成后，已安装的 Muho 桌面端会在「设置 → 更新」中自动检测到新版本，点击 **下载并安装 → 立即重启 Muho** 即可无感升级（运行中的 `hc` 终端与 Agent 会话不中断）。
