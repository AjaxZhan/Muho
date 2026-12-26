import 'dart:async';

import 'package:connectivity_plus/connectivity_plus.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';

import '../../core/app_state.dart';
import '../../core/components.dart';
import '../../core/dialogs.dart';
import '../../core/models.dart';
import '../../core/strings.dart';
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
    WidgetsBinding.instance
        .addPostFrameCallback((_) => _maybeShowPendingTofu());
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
        title: Text(ctx.strings.resetTitle),
        content: Text(
          ctx.strings.resetInfo,
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.of(ctx).pop(false),
            child: Text(ctx.strings.cancel),
          ),
          FilledButton(
            style:
                FilledButton.styleFrom(backgroundColor: MuhoColors.statusError),
            onPressed: () => Navigator.of(ctx).pop(true),
            child: Text(ctx.strings.confirmReset),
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

  bool _savingLanguage = false;

  Future<void> _changeLanguage(AppLanguage language) async {
    setState(() => _savingLanguage = true);
    try {
      await widget.controller.language.save(language);
    } catch (_) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text(context.strings.languageSaveFailed)),
        );
      }
    } finally {
      if (mounted) setState(() => _savingLanguage = false);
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
      useSafeArea: true,
      builder: (ctx) {
        return SafeArea(
          child: Padding(
            padding: const EdgeInsets.symmetric(vertical: 12),
            child: ListView(
              shrinkWrap: true,
              children: [
                Padding(
                  padding:
                      const EdgeInsets.symmetric(horizontal: 16, vertical: 6),
                  child: Text(
                    ctx.strings.switchServer,
                    style: const TextStyle(
                        fontSize: 16, fontWeight: FontWeight.w600),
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
                      ctx.strings.serverSubtitle(p),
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
                  title: Text(ctx.strings.manageServers),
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
            toolbarHeight: 70,
            titleSpacing: 14,
            title: InkWell(
              onTap: _showServerSwitcher,
              borderRadius: BorderRadius.circular(14),
              child: Row(mainAxisSize: MainAxisSize.min, children: [
                const MuhoMark(size: 46),
                const SizedBox(width: 7),
                Flexible(
                    child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    const Text('Muho',
                        style: TextStyle(
                          fontSize: 20,
                          fontWeight: FontWeight.w800,
                          letterSpacing: -0.6,
                        )),
                    Row(mainAxisSize: MainAxisSize.min, children: [
                      Container(
                          width: 7,
                          height: 7,
                          decoration: BoxDecoration(
                            color: statusColor,
                            shape: BoxShape.circle,
                          )),
                      const SizedBox(width: 5),
                      Flexible(
                          child: Text(
                        active != null
                            ? '${active.name} (${active.mode == TransportMode.sshTunnel ? "SSH" : context.strings.direct})'
                            : context.strings.disconnected,
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: const TextStyle(
                          fontSize: 12,
                          fontWeight: FontWeight.w500,
                          color: MuhoColors.textSecondary,
                        ),
                      )),
                      const Icon(Icons.expand_more, size: 16),
                    ]),
                  ],
                )),
              ]),
            ),
            actions: [
              PopupMenuButton<AppLanguage>(
                icon: const Icon(Icons.translate, size: 21),
                tooltip: context.strings.language,
                enabled: !_savingLanguage,
                initialValue: ctrl.language.value,
                onSelected: _changeLanguage,
                itemBuilder: (context) => [
                  PopupMenuItem(
                    value: AppLanguage.system,
                    child: Text(context.strings.systemLanguage),
                  ),
                  const PopupMenuItem(
                      value: AppLanguage.en, child: Text('English')),
                  const PopupMenuItem(
                      value: AppLanguage.zh, child: Text('简体中文')),
                ],
              ),
              if (active != null)
                IconButton(
                  tooltip: context.strings.refreshOrReconnect,
                  icon: ctrl.reconnecting
                      ? const SizedBox(
                          width: 18,
                          height: 18,
                          child: CircularProgressIndicator(strokeWidth: 2),
                        )
                      : const Icon(Icons.refresh, size: 22),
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
              const SizedBox(width: 8),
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
                    ctrl.storageCorruptionError!(context.strings),
                    style: const TextStyle(fontSize: 12),
                  ),
                  actions: [
                    TextButton(
                      onPressed: _confirmResetCorruptStorage,
                      child: Text(
                        context.strings.resetSettings,
                        style: const TextStyle(color: MuhoColors.statusError),
                      ),
                    ),
                  ],
                ),
              Expanded(
                child: IndexedStack(
                  index: _tabIndex,
                  children: [
                    MissionsTab(
                      key: ValueKey(ctrl.activeProfileId),
                      controller: ctrl,
                      onGoServers: () => showAddServerSheet(context, ctrl),
                    ),
                    MachinesTab(
                      controller: ctrl,
                      onGoServers: () => showAddServerSheet(context, ctrl),
                    ),
                    ServersTab(controller: ctrl),
                  ],
                ),
              ),
            ],
          ),
          bottomNavigationBar: SafeArea(
            top: false,
            minimum: const EdgeInsets.fromLTRB(16, 4, 16, 12),
            child: Card(
              child: NavigationBar(
                selectedIndex: _tabIndex,
                onDestinationSelected: (i) => setState(() => _tabIndex = i),
                destinations: [
                  NavigationDestination(
                    icon: const Icon(Icons.dashboard_outlined),
                    selectedIcon: const Icon(Icons.dashboard),
                    label: context.strings.missions,
                  ),
                  NavigationDestination(
                    icon: const Icon(Icons.computer_outlined),
                    selectedIcon: const Icon(Icons.laptop_mac),
                    label: context.strings.machines,
                  ),
                  NavigationDestination(
                    icon: const Icon(Icons.cloud_outlined),
                    selectedIcon: const Icon(Icons.cloud),
                    label: context.strings.servers,
                  ),
                ],
              ),
            ),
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
        child: Row(
          children: [
            const SizedBox(
              width: 12,
              height: 12,
              child: CircularProgressIndicator(strokeWidth: 1.8),
            ),
            const SizedBox(width: 8),
            Expanded(
                child: Text(context.strings.connecting,
                    style: const TextStyle(fontSize: 12))),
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
                ctrl.bannerError?.call(context.strings) ??
                    context.strings.invalidToken,
                style: const TextStyle(fontSize: 12),
              ),
            ),
            TextButton(
              onPressed: _openServersTab,
              child: Text(context.strings.pairAgain,
                  style: const TextStyle(fontSize: 12)),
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
              ctrl.bannerError?.call(context.strings) ??
                  context.strings.offline,
              maxLines: 2,
              overflow: TextOverflow.ellipsis,
              style: const TextStyle(fontSize: 12),
            ),
          ),
          TextButton(
            onPressed: ctrl.reconnecting ? null : () => ctrl.pokeReconnect(),
            child: Text(context.strings.reconnectNow,
                style: const TextStyle(fontSize: 12)),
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
