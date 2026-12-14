import 'dart:async';

import 'package:connectivity_plus/connectivity_plus.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';

import '../../core/app_state.dart';
import '../../core/dialogs.dart';
import '../../core/models.dart';
import '../../core/theme.dart';
import '../machines/machines_tab.dart';
import '../missions/missions_tab.dart';
import '../servers/servers_tab.dart';

/// Top-level 3-Tab MVP Shell (`Missions` / `Machines` / `Servers`)
/// with permanent Server Switcher, Subway Connectivity listener, and Foreground lifecycle probe.
class HomeShell extends StatefulWidget {
  final MuhoAppController controller;
  final bool enableConnectivityListener;

  const HomeShell({
    super.key,
    required this.controller,
    this.enableConnectivityListener = true,
  });

  @override
  State<HomeShell> createState() => _HomeShellState();
}

class _HomeShellState extends State<HomeShell> with WidgetsBindingObserver {
  int _tabIndex = 0;
  StreamSubscription<List<ConnectivityResult>>? _connSub;
  bool _hadOffline = false;
  Set<ConnectivityResult>? _lastActiveTransports;
  bool _showingTofuDialog = false;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    widget.controller.addListener(_onControllerChanged);
    WidgetsBinding.instance.addPostFrameCallback((_) => _maybeShowPendingTofu());
    if (widget.enableConnectivityListener) {
      _connSub = Connectivity().onConnectivityChanged.listen((results) {
        final active =
            results.where((r) => r != ConnectivityResult.none).toSet();
        if (active.isEmpty) {
          _hadOffline = true;
          _lastActiveTransports = const {};
        } else {
          final transportChanged = _lastActiveTransports != null &&
              !setEquals(_lastActiveTransports, active);
          _lastActiveTransports = active;
          if (_hadOffline ||
              transportChanged ||
              widget.controller.connectionState ==
                  ConnectionBannerState.reconnecting) {
            _hadOffline = false;
            unawaited(widget.controller.pokeReconnect());
          }
        }
      });
    }
  }

  @override
  void dispose() {
    widget.controller.removeListener(_onControllerChanged);
    WidgetsBinding.instance.removeObserver(this);
    _connSub?.cancel();
    super.dispose();
  }

  void _onControllerChanged() {
    _maybeShowPendingTofu();
  }

  void _maybeShowPendingTofu() {
    if (!mounted || _showingTofuDialog) return;
    final prompt = widget.controller.pendingHostKeyPrompt;
    final profileId = widget.controller.pendingHostKeyProfileId;
    if (prompt == null || profileId == null) return;
    _showingTofuDialog = true;
    widget.controller.clearPendingHostKeyPrompt();
    unawaited(() async {
      try {
        final trusted = await showSshTofuDialog(context, prompt);
        if (trusted == true && mounted) {
          await widget.controller.updateProfileHostKey(
            profileId,
            prompt.fingerprintSha256,
          );
          await widget.controller.selectServer(profileId);
        }
      } finally {
        _showingTofuDialog = false;
      }
    }());
  }

  Future<void> _confirmResetCorruptStorage() async {
    final ok = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        backgroundColor: MuhoColors.surface,
        title: const Text('重置损坏的本地配置？'),
        content: const Text(
          '这将清空本机已保存的 Server 列表、Client Token 和默认 SSH 密钥，清空后需重新配对 Server。',
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.of(ctx).pop(false),
            child: const Text('取消'),
          ),
          FilledButton(
            style: FilledButton.styleFrom(
                backgroundColor: MuhoColors.statusError),
            onPressed: () => Navigator.of(ctx).pop(true),
            child: const Text('确认重置'),
          ),
        ],
      ),
    );
    if (ok == true && mounted) {
      await widget.controller.resetCorruptStorage();
    }
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed) {
      if (widget.controller.activeProfile != null &&
          widget.controller.connectionState !=
              ConnectionBannerState.authRevoked) {
        unawaited(widget.controller.pokeReconnect());
      }
    }
  }

  void _openServersTab() {
    setState(() => _tabIndex = 2);
  }

  Future<void> _showServerSwitcher() async {
    final ctrl = widget.controller;
    if (ctrl.profiles.isEmpty) {
      _openServersTab();
      return;
    }
    await showModalBottomSheet<void>(
      context: context,
      backgroundColor: MuhoColors.surface,
      shape: const RoundedRectangleBorder(
        borderRadius: BorderRadius.vertical(top: Radius.circular(16)),
      ),
      builder: (ctx) {
        return SafeArea(
          child: Padding(
            padding: const EdgeInsets.symmetric(vertical: 12),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                const Padding(
                  padding: EdgeInsets.symmetric(horizontal: 16, vertical: 6),
                  child: Text(
                    '切换 Muho Server',
                    style: TextStyle(fontSize: 16, fontWeight: FontWeight.w600),
                  ),
                ),
                const Divider(height: 1),
                for (final p in ctrl.profiles)
                  ListTile(
                    leading: Icon(
                      p.mode == TransportMode.sshTunnel
                          ? Icons.vpn_key_outlined
                          : Icons.lan_outlined,
                      color: p.id == ctrl.activeProfileId
                          ? MuhoColors.accent
                          : MuhoColors.textSecondary,
                    ),
                    title: Text(p.name),
                    subtitle: Text(
                      p.subtitle,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: const TextStyle(
                        fontSize: 12,
                        color: MuhoColors.textSecondary,
                      ),
                    ),
                    trailing: p.id == ctrl.activeProfileId
                        ? const Icon(Icons.check_circle,
                            color: MuhoColors.accent)
                        : null,
                    onTap: () {
                      Navigator.of(ctx).pop();
                      unawaited(ctrl.selectServer(p.id));
                    },
                  ),
                const Divider(height: 1),
                ListTile(
                  leading: const Icon(Icons.add_circle_outline,
                      color: MuhoColors.accent),
                  title: const Text('管理 / 添加 Server'),
                  onTap: () {
                    Navigator.of(ctx).pop();
                    _openServersTab();
                  },
                ),
              ],
            ),
          ),
        );
      },
    );
  }

  @override
  Widget build(BuildContext context) {
    return AnimatedBuilder(
      animation: widget.controller,
      builder: (context, _) {
        final ctrl = widget.controller;
        final active = ctrl.activeProfile;
        final statusColor = _connectionColor(ctrl.connectionState);

        return Scaffold(
          appBar: AppBar(
            titleSpacing: 12,
            title: InkWell(
              onTap: _showServerSwitcher,
              borderRadius: BorderRadius.circular(8),
              child: Padding(
                padding:
                    const EdgeInsets.symmetric(horizontal: 6, vertical: 4),
                child: Row(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    Container(
                      width: 9,
                      height: 9,
                      decoration: BoxDecoration(
                        color: statusColor,
                        shape: BoxShape.circle,
                      ),
                    ),
                    const SizedBox(width: 8),
                    Flexible(
                      child: Text(
                        active != null
                            ? '${active.name} (${active.mode == TransportMode.sshTunnel ? "SSH" : "Direct"})'
                            : '未连接 Muho Server',
                        overflow: TextOverflow.ellipsis,
                        style: const TextStyle(
                          fontSize: 15,
                          fontWeight: FontWeight.w600,
                        ),
                      ),
                    ),
                    const SizedBox(width: 4),
                    const Icon(Icons.keyboard_arrow_down, size: 18),
                  ],
                ),
              ),
            ),
            actions: [
              if (active != null)
                IconButton(
                  tooltip: '刷新 / 重连',
                  icon: ctrl.reconnecting
                      ? const SizedBox(
                          width: 18,
                          height: 18,
                          child: CircularProgressIndicator(strokeWidth: 2),
                        )
                      : const Icon(Icons.refresh),
                  onPressed: ctrl.reconnecting
                      ? null
                      : () {
                          if (ctrl.connectionState ==
                              ConnectionBannerState.connected) {
                            unawaited(ctrl.refreshAll(refreshMachines: true));
                          } else {
                            unawaited(ctrl.pokeReconnect());
                          }
                        },
                ),
            ],
          ),
          body: Column(
            children: [
              _buildConnectionBanner(ctrl),
              if (ctrl.storageCorruptionError != null)
                MaterialBanner(
                  backgroundColor:
                      MuhoColors.statusError.withValues(alpha: 0.16),
                  content: Text(
                    ctrl.storageCorruptionError!,
                    style: const TextStyle(fontSize: 12),
                  ),
                  actions: [
                    TextButton(
                      onPressed: _confirmResetCorruptStorage,
                      child: const Text(
                        '重置损坏配置',
                        style: TextStyle(color: MuhoColors.statusError),
                      ),
                    ),
                  ],
                ),
              Expanded(
                child: IndexedStack(
                  index: _tabIndex,
                  children: [
                    MissionsTab(
                      controller: ctrl,
                      onGoServers: _openServersTab,
                    ),
                    MachinesTab(
                      controller: ctrl,
                      onGoServers: _openServersTab,
                    ),
                    ServersTab(controller: ctrl),
                  ],
                ),
              ),
            ],
          ),
          bottomNavigationBar: NavigationBar(
            selectedIndex: _tabIndex,
            onDestinationSelected: (i) => setState(() => _tabIndex = i),
            destinations: const [
              NavigationDestination(
                icon: Icon(Icons.workspaces_outline),
                selectedIcon: Icon(Icons.workspaces),
                label: '任务',
              ),
              NavigationDestination(
                icon: Icon(Icons.dns_outlined),
                selectedIcon: Icon(Icons.dns),
                label: '设备',
              ),
              NavigationDestination(
                icon: Icon(Icons.cloud_outlined),
                selectedIcon: Icon(Icons.cloud),
                label: '服务端',
              ),
            ],
          ),
        );
      },
    );
  }

  Widget _buildConnectionBanner(MuhoAppController ctrl) {
    if (ctrl.activeProfile == null) return const SizedBox.shrink();
    if (ctrl.connectionState == ConnectionBannerState.connected) {
      return const SizedBox.shrink();
    }
    if (ctrl.connectionState == ConnectionBannerState.connecting) {
      return Container(
        width: double.infinity,
        color: MuhoColors.accent.withValues(alpha: 0.14),
        padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 6),
        child: const Row(
          children: [
            SizedBox(
              width: 12,
              height: 12,
              child: CircularProgressIndicator(strokeWidth: 1.8),
            ),
            SizedBox(width: 8),
            Text('正在连接 Muho Server…', style: TextStyle(fontSize: 12)),
          ],
        ),
      );
    }
    if (ctrl.connectionState == ConnectionBannerState.authRevoked) {
      return Container(
        width: double.infinity,
        color: MuhoColors.statusError.withValues(alpha: 0.18),
        padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 8),
        child: Row(
          children: [
            const Icon(Icons.lock_outline,
                size: 16, color: MuhoColors.statusError),
            const SizedBox(width: 8),
            Expanded(
              child: Text(
                ctrl.bannerError ?? '客户端令牌已失效，请重新配对',
                style: const TextStyle(fontSize: 12),
              ),
            ),
            TextButton(
              onPressed: _openServersTab,
              child: const Text('去配对', style: TextStyle(fontSize: 12)),
            ),
          ],
        ),
      );
    }

    return Container(
      width: double.infinity,
      color: MuhoColors.statusBlocked.withValues(alpha: 0.16),
      padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 6),
      child: Row(
        children: [
          const Icon(Icons.wifi_off,
              size: 15, color: MuhoColors.statusBlocked),
          const SizedBox(width: 8),
          Expanded(
            child: Text(
              ctrl.bannerError ?? '连接中断，信号恢复后将自动重连',
              maxLines: 2,
              overflow: TextOverflow.ellipsis,
              style: const TextStyle(fontSize: 12),
            ),
          ),
          TextButton(
            onPressed: ctrl.reconnecting ? null : () => ctrl.pokeReconnect(),
            child: const Text('立即重连', style: TextStyle(fontSize: 12)),
          ),
        ],
      ),
    );
  }

  Color _connectionColor(ConnectionBannerState st) {
    switch (st) {
      case ConnectionBannerState.connected:
        return MuhoColors.statusIdle;
      case ConnectionBannerState.connecting:
        return MuhoColors.accent;
      case ConnectionBannerState.reconnecting:
        return MuhoColors.statusBlocked;
      case ConnectionBannerState.authRevoked:
        return MuhoColors.statusError;
      case ConnectionBannerState.disconnected:
        return MuhoColors.statusOffline;
    }
  }
}
