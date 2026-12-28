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
   - `bun run test`
   - `bun run typecheck` 和 `bun run --cwd apps/web build`
   - `cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml --offline`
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
  - Linux x64：`muho-desktop-<ver>-linux-x64.AppImage` 和 `.deb`
  - Windows x64：`muho-desktop-<ver>-windows-x64-setup.exe`（NSIS，安装到当前用户）
- **独立 CLI / Daemon 二进制包**：
  - `muho-<ver>-{darwin-arm64,darwin-x64,linux-x64,linux-arm64}.tar.gz`
  - `muho-<ver>-windows-x64.zip`（完整解压，保留 `muho.exe` 同目录下的 `web-dist`）
- **完整性校验清单**：
  - `SHA256SUMS.txt`（覆盖全部产物，客户端安装前强制校验）

发布完成后，已安装的 Muho 桌面端会在「设置 → 更新」中检测新版本。在 Windows 上，点击「下载并安装」后由 Server 校验文件，点击「立即重启 Muho」时桌面端再次核验，启动安装向导并退出。

### Linux x64

桌面版发布与 Rust 缓存预热共用 Ubuntu 22.04 容器（glibc 2.35）。升级宿主机时仍需在容器内编译并打包，避免把新版系统的 GTK、WebKitGTK 等依赖带入 AppImage。安装脚本和已发布的桌面更新器依赖 `-linux-x64.AppImage` 后缀。

上传前，发布任务以普通用户在 Xvfb 中启动实际 AppImage，等待主窗口可见且本机工作台完成加载。启动失败或 60 秒内未通过检查会中止发布。

### Windows x64

在 Windows 10/11 x64 上，先安装 [Herdr Core](https://herdr.dev/core/) 和 Git for Windows（含 Git Bash），重新打开 PowerShell。使用 SSH 时还需安装 Windows OpenSSH 客户端。本机执行使用 Windows 版编程 CLI 和盘符路径，Git 仓库、工作树和部分 npm 启动脚本使用 Git Bash。通过 SSH 下发薄客户端和同步远端 Hook 仍要求目标执行机提供 POSIX shell。

从仓库根目录执行以下命令，任选一种安装方式。脚本默认下载最新稳定版，传入 `-Tag vX.Y.Z` 可指定版本。两种方式都会核对同一 Release 的 `SHA256SUMS.txt`。

```powershell
.\scripts\install.ps1 -Desktop -Open
.\scripts\install.ps1
```

桌面版使用 `-Desktop -Open` 自动安装并启动，单独使用 `-Desktop` 打开安装向导。

独立版按版本安装在 `%LOCALAPPDATA%\Programs\Muho-CLI\<tag>`。运行脚本输出的启动命令，在浏览器打开一次性登录地址。升级时先退出当前 Server，再运行新版。用户数据默认在 `%USERPROFILE%\.muho`，可用 `MUHO_HOME` 指定目录。

本地构建需要 Bun、Rust stable MSVC、Visual Studio C++ 桌面开发工具、Windows SDK 和 WebView2。运行 `bun install --frozen-lockfile` 和 `bun run build:desktop`，在 `apps/desktop/src-tauri/target/release/bundle/nsis/` 取得安装包。CI 和 Release 均在 Windows 上将安装包静默安装到含空格和中文的临时路径，检查桌面程序、内置 Server、Web 资源及版本。Release 还解压独立 ZIP 并执行同类检查。

## 4. 构建中转与重试

每次发布先解析目标标签的提交，再创建仅供该次运行使用的临时 Release 草稿。各平台将安装包上传到草稿，所有选中的构建成功后，发布任务下载这些文件、生成校验清单并发布正式版本，最后删除本次草稿。中转文件使用 Release 附件存储。

构建失败时可在 Actions 中重试失败的任务，已成功的平台包保留在草稿中。如果需要用修复后的工作流发布已有标签，在 `main` 上手动运行 `Release Muho` 并填写原标签。各平台检出该标签对应的提交，发布版本与二进制内的提交号均来自该标签。彻底放弃一次运行后，可按运行 ID 核对并清理对应的 `muho-build-<run_id>-<attempt>` 草稿。
