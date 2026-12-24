# Muho Mobile (`apps/mobile`)

> [!NOTE]
> **Early Beta**：移动端 App 目前尚不成熟，日常使用推荐优先使用 **Muho Desktop**（或 CLI + Web 工作台）。

Muho 移动端客户端（[ADR-0013](../../docs/adr/0013-mobile-app-flutter-rust-core.md)），基于 **Flutter + `flutter_rust_bridge` v2 + 共享 Rust Core（[`crates/muho-client-core`](../../crates/muho-client-core)）**。

## Phase 1 MVP 范围
- **服务端（Servers）**：多 `Muho Server` 切换，支持纯 Rust 进程内 **`ssh-tunnel`（`russh` + Ed25519/密码 + TOFU 主机指纹确认 + SSH 一键签发令牌）** 与 **`direct`（`muho-pair://` 配对串 + `tls_sha256` Pinning）**，内置脱敏诊断日志；
- **设备（Machines）**：查看执行机状态、实时硬件遥测（CPU/内存/GPU）与一键重连；
- **任务（Missions）**：Mission 列表与新建、循环安全 Node 树、Reconcile 对齐、30 秒单手「创建节点 + 首条任务一步派活」抽屉；
- **终端与发任务（Node Terminal）**：`xterm.dart` 实时 PTY（默认 `observe=true` 虚拟宽屏保护桌面排版），底部双模式切换（默认原生中文多行「发任务」+ 紧急 ⚡ Steer + 断网草稿保护，按需切换「直敲终端」+ `Esc/Tab/Ctrl/方向键` 快捷键条）。

## 本地构建（Android）
```bash
# 1. 生成 FRB v2 绑定（改动 rust/src/api/muho.rs 后执行）
cd apps/mobile
flutter_rust_bridge_codegen generate

# 2. 编译 Rust 核心到 Android jniLibs (arm64-v8a + x86_64)
chmod +x scripts/build_android_rust.sh
./scripts/build_android_rust.sh debug

# 3. 运行测试与静态分析
flutter test
flutter analyze

# 4. 构建 Android Debug / Release APK
flutter build apk --debug
# 或 release：
./scripts/build_android_rust.sh release
flutter build apk --release
```

## Release 按需编译 APK（GitHub Actions）
为避免常规发版被 Android 编译拖慢，[`.github/workflows/release.yml`](../../.github/workflows/release.yml) 默认推送 `v*.*.*` tag 时仅构建 **Standalone + Desktop**；需要构建并发布 Android APK 时可通过以下任一方式触发：
- **手动按需触发（推荐）**：在 GitHub Actions 的 `Release Muho -> Run workflow` 中填写目标 `tag`（如 `v1.1.4`），勾选 `build_mobile`（可单独取消 `build_standalone` / `build_desktop` 仅追加 APK，并自动合并更新原 Release 的 `SHA256SUMS.txt`）；`mobile_abis` 默认仅编译真机架构 `arm64-v8a`（可选 `arm64-v8a,x86_64`）。
- **Tag 触发**：推送带 `-mobile` 后缀的 tag（如 `v1.1.4-mobile.1`）。
- **全局常开**：待 Mobile 稳定后，在仓库 `Settings -> Secrets and variables -> Actions -> Variables` 添加 `ENABLE_MOBILE_RELEASE=true`，后续普通 `v*.*.*` tag 将自动包含 Android APK。

### 可选：配置持久化 Release 签名 Keystore
未配置签名 Secrets 时，CI 会自动回退为 Debug Key 签名（可正常安装；但跨构建覆盖安装需要固定签名）。建议在 GitHub 仓库 `Settings -> Secrets and variables -> Actions` 中配置以下 4 个 Secrets（全部配置后自动启用 Release 签名）：
- `ANDROID_KEYSTORE_BASE64`：`base64 -i release-keystore.jks | tr -d '\n'` 的结果
- `ANDROID_KEYSTORE_PASSWORD`：Keystore 密码
- `ANDROID_KEY_ALIAS`：Key Alias
- `ANDROID_KEY_PASSWORD`：Key 密码

本地发布签名也可在 `apps/mobile/android/key.properties`（已被 `.gitignore` 忽略）中填写 `storeFile` / `storePassword` / `keyAlias` / `keyPassword`。
