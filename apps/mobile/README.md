# Muho Mobile (`apps/mobile`)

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

# 4. 构建 Android Debug APK
flutter build apk --debug
```
