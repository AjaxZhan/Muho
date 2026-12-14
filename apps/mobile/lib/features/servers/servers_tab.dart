import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../../core/app_state.dart';
import '../../core/dialogs.dart';
import '../../core/models.dart';
import '../../core/storage.dart';
import '../../core/theme.dart';

class ServersTab extends StatelessWidget {
  final MuhoAppController controller;

  const ServersTab({super.key, required this.controller});

  Future<void> _openAddServerSheet(BuildContext context) async {
    await showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      backgroundColor: MuhoColors.surface,
      shape: const RoundedRectangleBorder(
        borderRadius: BorderRadius.vertical(top: Radius.circular(18)),
      ),
      builder: (_) => _AddServerSheet(controller: controller),
    );
  }

  Future<void> _showDiagLogs(BuildContext context) async {
    final logs = await controller.backend.exportDiagLogs();
    if (!context.mounted) return;
    await showDialog<void>(
      context: context,
      builder: (ctx) => AlertDialog(
        backgroundColor: MuhoColors.surface,
        title: const Text('脱敏诊断日志'),
        content: SizedBox(
          width: double.maxFinite,
          height: 320,
          child: SingleChildScrollView(
            child: SelectableText(
              logs.trim().isEmpty ? '暂无诊断日志' : logs,
              style: const TextStyle(fontSize: 11, fontFamily: 'monospace'),
            ),
          ),
        ),
        actions: [
          TextButton(
            onPressed: () async {
              await controller.backend.clearDiagLogs();
              if (ctx.mounted) Navigator.of(ctx).pop();
            },
            child: const Text('清空'),
          ),
          FilledButton.icon(
            onPressed: () async {
              await Clipboard.setData(ClipboardData(text: logs));
              if (ctx.mounted) {
                Navigator.of(ctx).pop();
                ScaffoldMessenger.of(context).showSnackBar(
                  const SnackBar(content: Text('已复制脱敏诊断日志')),
                );
              }
            },
            icon: const Icon(Icons.copy, size: 16),
            label: const Text('复制'),
          ),
        ],
      ),
    );
  }

  Future<void> _showDefaultSshKeyDialog(BuildContext context) async {
    try {
      final kp = await controller.getOrCreateDefaultSshKey();
      if (!context.mounted) return;
      await showDialog<void>(
        context: context,
        builder: (ctx) => AlertDialog(
          backgroundColor: MuhoColors.surface,
          title: const Text('本机 Ed25519 公钥'),
          content: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              const Text(
                '将下方公钥追加到目标主机 ~/.ssh/authorized_keys 即可免密使用 SSH 隧道连接：',
                style: TextStyle(fontSize: 12.5, color: MuhoColors.textSecondary),
              ),
              const SizedBox(height: 10),
              Container(
                width: double.infinity,
                padding: const EdgeInsets.all(10),
                decoration: BoxDecoration(
                  color: MuhoColors.surfaceElevated,
                  borderRadius: BorderRadius.circular(8),
                  border: Border.all(color: MuhoColors.border),
                ),
                child: SelectableText(
                  kp.publicKey,
                  style: const TextStyle(fontSize: 11, fontFamily: 'monospace'),
                ),
              ),
            ],
          ),
          actions: [
            TextButton(
              onPressed: () => Navigator.of(ctx).pop(),
              child: const Text('关闭'),
            ),
            FilledButton.icon(
              onPressed: () async {
                await Clipboard.setData(ClipboardData(text: kp.publicKey));
                if (ctx.mounted) {
                  Navigator.of(ctx).pop();
                  ScaffoldMessenger.of(context).showSnackBar(
                    const SnackBar(content: Text('已复制本机 Ed25519 公钥')),
                  );
                }
              },
              icon: const Icon(Icons.copy, size: 16),
              label: const Text('复制公钥'),
            ),
          ],
        ),
      );
    } catch (e) {
      if (context.mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text('读取或生成公钥失败: $e')),
        );
      }
    }
  }

  Future<void> _confirmDeleteProfile(
      BuildContext context, ServerProfileModel profile) async {
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        backgroundColor: MuhoColors.surface,
        title: Text('删除 Server「${profile.name}」？'),
        content: const Text('将移除此配置及其本地保存的 Client Token / SSH 凭据。'),
        actions: [
          TextButton(
            onPressed: () => Navigator.of(ctx).pop(false),
            child: const Text('取消'),
          ),
          FilledButton(
            style: FilledButton.styleFrom(
                backgroundColor: MuhoColors.statusError),
            onPressed: () => Navigator.of(ctx).pop(true),
            child: const Text('删除'),
          ),
        ],
      ),
    );
    if (confirmed == true) {
      try {
        await controller.removeProfile(profile.id);
      } catch (e) {
        if (context.mounted) {
          ScaffoldMessenger.of(context).showSnackBar(
            SnackBar(content: Text('$e')),
          );
        }
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      backgroundColor: Colors.transparent,
      floatingActionButton: FloatingActionButton.extended(
        heroTag: 'add_server_fab',
        onPressed: () => _openAddServerSheet(context),
        icon: const Icon(Icons.add),
        label: const Text('添加 Server'),
      ),
      body: ListView(
        padding: const EdgeInsets.fromLTRB(14, 14, 14, 92),
        children: [
          if (controller.profiles.isEmpty)
            Card(
              child: Padding(
                padding: const EdgeInsets.all(20),
                child: Column(
                  children: [
                    const Icon(Icons.dns_outlined,
                        size: 40, color: MuhoColors.accent),
                    const SizedBox(height: 10),
                    const Text(
                      '连接你的第一台 Muho Server',
                      style:
                          TextStyle(fontSize: 15.5, fontWeight: FontWeight.w600),
                    ),
                    const SizedBox(height: 6),
                    const Text(
                      '支持纯 Rust 进程内 SSH 隧道（连家里 22 端口直达 127.0.0.1:3721，零端口暴露）或 Direct 配对串（muho-pair://）。',
                      textAlign: TextAlign.center,
                      style: TextStyle(
                          fontSize: 12.5, color: MuhoColors.textSecondary),
                    ),
                    const SizedBox(height: 14),
                    FilledButton.icon(
                      onPressed: () => _openAddServerSheet(context),
                      icon: const Icon(Icons.add),
                      label: const Text('添加 Muho Server'),
                    ),
                  ],
                ),
              ),
            )
          else
            for (final p in controller.profiles) ...[
              Card(
                shape: RoundedRectangleBorder(
                  borderRadius: BorderRadius.circular(12),
                  side: BorderSide(
                    color: p.id == controller.activeProfileId
                        ? MuhoColors.accent
                        : MuhoColors.border,
                  ),
                ),
                child: ListTile(
                  leading: Icon(
                    p.mode == TransportMode.sshTunnel
                        ? Icons.vpn_key_outlined
                        : Icons.lan_outlined,
                    color: p.id == controller.activeProfileId
                        ? MuhoColors.accent
                        : MuhoColors.textSecondary,
                  ),
                  title: Text(
                    p.name,
                    style: const TextStyle(fontWeight: FontWeight.w600),
                  ),
                  subtitle: Text(
                    p.subtitle,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: const TextStyle(
                      fontSize: 12,
                      color: MuhoColors.textSecondary,
                    ),
                  ),
                  trailing: PopupMenuButton<String>(
                    onSelected: (act) async {
                      if (act == 'connect') {
                        await controller.selectServer(p.id);
                      } else if (act == 'delete') {
                        await _confirmDeleteProfile(context, p);
                      }
                    },
                    itemBuilder: (_) => const [
                      PopupMenuItem(value: 'connect', child: Text('连接 / 切换')),
                      PopupMenuItem(
                        value: 'delete',
                        child: Text(
                          '删除',
                          style: TextStyle(color: MuhoColors.statusError),
                        ),
                      ),
                    ],
                  ),
                  onTap: () => unawaited(controller.selectServer(p.id)),
                ),
              ),
              const SizedBox(height: 10),
            ],
          const SizedBox(height: 8),
          Card(
            child: ListTile(
              leading: const Icon(Icons.key_outlined,
                  color: MuhoColors.textSecondary),
              title: const Text('本机 Ed25519 公钥'),
              subtitle: const Text(
                '查看或复制用于 SSH 隧道免密登录的手机公钥',
                style: TextStyle(fontSize: 12, color: MuhoColors.textSecondary),
              ),
              trailing: const Icon(Icons.chevron_right),
              onTap: () => _showDefaultSshKeyDialog(context),
            ),
          ),
          const SizedBox(height: 10),
          Card(
            child: ListTile(
              leading: const Icon(Icons.bug_report_outlined,
                  color: MuhoColors.textSecondary),
              title: const Text('连接诊断日志'),
              subtitle: const Text(
                '已自动脱敏所有 Token 与私钥，便于排查地铁切网问题',
                style: TextStyle(fontSize: 12, color: MuhoColors.textSecondary),
              ),
              trailing: const Icon(Icons.chevron_right),
              onTap: () => _showDiagLogs(context),
            ),
          ),
        ],
      ),
    );
  }
}

class _AddServerSheet extends StatefulWidget {
  final MuhoAppController controller;

  const _AddServerSheet({required this.controller});

  @override
  State<_AddServerSheet> createState() => _AddServerSheetState();
}

class _AddServerSheetState extends State<_AddServerSheet> {
  TransportMode _mode = TransportMode.sshTunnel;
  SshAuthKind _sshAuth = SshAuthKind.key;
  bool _submitting = false;
  String? _error;

  // SSH fields
  final _nameCtrl = TextEditingController();
  final _hostCtrl = TextEditingController();
  final _sshPortCtrl = TextEditingController(text: '22');
  final _userCtrl = TextEditingController();
  final _remotePortCtrl = TextEditingController(text: '3721');
  final _passwordCtrl = TextEditingController();
  String? _defaultPubKey;
  String? _defaultPrivPem;
  bool _copiedPubKey = false;
  Timer? _copiedResetTimer;

  // Direct pairing fields
  final _pairUriCtrl = TextEditingController();
  String? _pairPreview;

  @override
  void initState() {
    super.initState();
    unawaited(_loadKey());
  }

  Future<void> _loadKey() async {
    try {
      final kp = await widget.controller.getOrCreateDefaultSshKey();
      if (!mounted) return;
      setState(() {
        _defaultPrivPem = kp.privatePem;
        _defaultPubKey = kp.publicKey;
      });
    } catch (e) {
      if (!mounted) return;
      setState(() => _error = '生成本机 SSH 密钥失败: $e');
    }
  }

  @override
  void dispose() {
    _copiedResetTimer?.cancel();
    _nameCtrl.dispose();
    _hostCtrl.dispose();
    _sshPortCtrl.dispose();
    _userCtrl.dispose();
    _remotePortCtrl.dispose();
    _passwordCtrl.dispose();
    _pairUriCtrl.dispose();
    super.dispose();
  }

  Future<void> _previewPairUri(String raw) async {
    if (!raw.trim().startsWith('muho-pair://')) {
      setState(() => _pairPreview = null);
      return;
    }
    try {
      final p = await widget.controller.backend.parsePairingCode(raw.trim());
      if (!mounted) return;
      setState(() {
        _pairPreview = '${p.displayName ?? p.serverId} · ${p.url}';
        _error = null;
      });
    } catch (e) {
      if (!mounted) return;
      setState(() => _pairPreview = null);
    }
  }

  Future<void> _submitSsh({String? trustedHostKey}) async {
    final host = _hostCtrl.text.trim();
    final user = _userCtrl.text.trim();
    final sshPort = int.tryParse(_sshPortCtrl.text.trim());
    final remotePort = int.tryParse(_remotePortCtrl.text.trim());
    if (host.isEmpty || user.isEmpty) {
      setState(() => _error = '请填写 SSH 主机地址与用户名');
      return;
    }
    if (sshPort == null || sshPort < 1 || sshPort > 65535) {
      setState(() => _error = 'SSH 端口必须是 1-65535 之间的数字');
      return;
    }
    if (remotePort == null || remotePort < 1 || remotePort > 65535) {
      setState(() => _error = 'Muho 端口必须是 1-65535 之间的数字');
      return;
    }
    if (_sshAuth == SshAuthKind.key &&
        (_defaultPrivPem == null || _defaultPrivPem!.trim().isEmpty)) {
      setState(() => _error = '本机 Ed25519 密钥尚未就绪，请稍候重试');
      return;
    }
    if (_sshAuth == SshAuthKind.password && _passwordCtrl.text.isEmpty) {
      setState(() => _error = '请输入 SSH 密码');
      return;
    }

    setState(() {
      _submitting = true;
      _error = null;
    });

    try {
      final outcome = await widget.controller.backend.pairSshServer(
        host: host,
        port: sshPort,
        username: user,
        remotePort: remotePort,
        authKind: _sshAuth,
        privatePem: _sshAuth == SshAuthKind.key ? _defaultPrivPem : null,
        password: _sshAuth == SshAuthKind.password ? _passwordCtrl.text : null,
        hostKeySha256: trustedHostKey,
        clientName: 'Muho Mobile',
        clientMachineId: widget.controller.clientMachineId,
      );

      if (!mounted) return;
      if (outcome.untrustedHostKey != null) {
        setState(() => _submitting = false);
        final ok = await showSshTofuDialog(context, outcome.untrustedHostKey!);
        if (ok == true) {
          await _submitSsh(
              trustedHostKey: outcome.untrustedHostKey!.fingerprintSha256);
        }
        return;
      }

      final paired = outcome.paired!;
      final id = generateRandomId('srv');
      final displayName =
          paired.displayName ?? (_nameCtrl.text.trim().isNotEmpty ? _nameCtrl.text.trim() : host);
      final profile = ServerProfileModel(
        id: id,
        name: _nameCtrl.text.trim().isNotEmpty ? _nameCtrl.text.trim() : displayName,
        mode: TransportMode.sshTunnel,
        sshHost: host,
        sshPort: sshPort,
        sshUsername: user,
        remotePort: remotePort,
        sshAuthKind: _sshAuth,
        hostKeySha256: trustedHostKey ?? paired.hostKeySha256,
        serverId: paired.serverId,
        displayName: paired.displayName,
        credentialRef: id,
      );
      await widget.controller.addAndSelectProfile(
        profile: profile,
        clientToken: paired.clientToken,
        sshPrivatePem: _sshAuth == SshAuthKind.key ? _defaultPrivPem : null,
        sshPassword:
            _sshAuth == SshAuthKind.password ? _passwordCtrl.text : null,
      );
      if (mounted) Navigator.of(context).pop();
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _submitting = false;
        _error = e.toString();
      });
    }
  }

  Future<void> _submitDirect() async {
    final uri = _pairUriCtrl.text.trim();
    if (uri.isEmpty) {
      setState(() => _error = '请粘贴 muho-pair:// 配对串');
      return;
    }
    setState(() {
      _submitting = true;
      _error = null;
    });
    try {
      final paired = await widget.controller.backend.pairDirectServer(
        pairingUri: uri,
        clientName: 'Muho Mobile',
        clientMachineId: widget.controller.clientMachineId,
      );
      final id = generateRandomId('srv');
      final displayName = paired.displayName ?? paired.serverId ?? 'Muho Server';
      final profile = ServerProfileModel(
        id: id,
        name: _nameCtrl.text.trim().isNotEmpty ? _nameCtrl.text.trim() : displayName,
        mode: TransportMode.direct,
        url: paired.url,
        tlsSha256: paired.tlsSha256,
        serverId: paired.serverId,
        displayName: paired.displayName,
        credentialRef: id,
      );
      await widget.controller.addAndSelectProfile(
        profile: profile,
        clientToken: paired.clientToken,
      );
      if (mounted) Navigator.of(context).pop();
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _submitting = false;
        _error = e.toString();
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    final bottomInset = MediaQuery.of(context).viewInsets.bottom;
    return SafeArea(
      child: Padding(
        padding: EdgeInsets.fromLTRB(16, 14, 16, 16 + bottomInset),
        child: SingleChildScrollView(
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Row(
                children: [
                  const Expanded(
                    child: Text(
                      '添加 Muho Server',
                      style:
                          TextStyle(fontSize: 17, fontWeight: FontWeight.w700),
                    ),
                  ),
                  IconButton(
                    onPressed:
                        _submitting ? null : () => Navigator.of(context).pop(),
                    icon: const Icon(Icons.close),
                  ),
                ],
              ),
              const SizedBox(height: 8),
              SegmentedButton<TransportMode>(
                segments: const [
                  ButtonSegment(
                    value: TransportMode.sshTunnel,
                    label: Text('SSH 隧道'),
                    icon: Icon(Icons.vpn_key_outlined, size: 16),
                  ),
                  ButtonSegment(
                    value: TransportMode.direct,
                    label: Text('Direct 配对串'),
                    icon: Icon(Icons.lan_outlined, size: 16),
                  ),
                ],
                selected: {_mode},
                onSelectionChanged: (s) => setState(() {
                  _mode = s.first;
                  _error = null;
                }),
              ),
              const SizedBox(height: 12),
              TextField(
                controller: _nameCtrl,
                decoration: const InputDecoration(
                  labelText: '备注名称（可选）',
                  hintText: '如 家里 Mac Mini',
                ),
              ),
              const SizedBox(height: 10),
              if (_mode == TransportMode.sshTunnel) ...[
                TextField(
                  controller: _hostCtrl,
                  decoration: const InputDecoration(
                    labelText: 'SSH 主机 / Tailscale IP *',
                    hintText: '如 100.64.0.12 或 mac-mini.tailnet.ts.net',
                  ),
                ),
                const SizedBox(height: 10),
                Row(
                  children: [
                    Expanded(
                      flex: 2,
                      child: TextField(
                        controller: _userCtrl,
                        decoration: const InputDecoration(
                          labelText: 'SSH 用户名 *',
                          hintText: '如 zhan-mini',
                        ),
                      ),
                    ),
                    const SizedBox(width: 8),
                    Expanded(
                      child: TextField(
                        controller: _sshPortCtrl,
                        keyboardType: TextInputType.number,
                        decoration: const InputDecoration(labelText: 'SSH 端口'),
                      ),
                    ),
                    const SizedBox(width: 8),
                    Expanded(
                      child: TextField(
                        controller: _remotePortCtrl,
                        keyboardType: TextInputType.number,
                        decoration: const InputDecoration(labelText: 'Muho 端口'),
                      ),
                    ),
                  ],
                ),
                const SizedBox(height: 10),
                SegmentedButton<SshAuthKind>(
                  segments: const [
                    ButtonSegment(value: SshAuthKind.key, label: Text('本机 Ed25519 公钥')),
                    ButtonSegment(value: SshAuthKind.password, label: Text('密码认证')),
                  ],
                  selected: {_sshAuth},
                  onSelectionChanged: (s) =>
                      setState(() => _sshAuth = s.first),
                ),
                const SizedBox(height: 10),
                if (_sshAuth == SshAuthKind.key)
                  Container(
                    padding: const EdgeInsets.all(10),
                    decoration: BoxDecoration(
                      color: MuhoColors.surfaceElevated,
                      borderRadius: BorderRadius.circular(8),
                      border: Border.all(color: MuhoColors.border),
                    ),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Row(
                          children: [
                            const Expanded(
                              child: Text(
                                '将下方公钥加入家里电脑 ~/.ssh/authorized_keys',
                                style: TextStyle(
                                    fontSize: 11.5,
                                    color: MuhoColors.textSecondary),
                              ),
                            ),
                            TextButton.icon(
                              onPressed: _defaultPubKey == null
                                  ? null
                                  : () async {
                                      await Clipboard.setData(
                                          ClipboardData(text: _defaultPubKey!));
                                      if (!mounted) return;
                                      setState(() => _copiedPubKey = true);
                                      _copiedResetTimer?.cancel();
                                      _copiedResetTimer = Timer(
                                        const Duration(seconds: 2),
                                        () {
                                          if (mounted) {
                                            setState(
                                                () => _copiedPubKey = false);
                                          }
                                        },
                                      );
                                    },
                              icon: Icon(
                                _copiedPubKey ? Icons.check : Icons.copy,
                                size: 14,
                                color: _copiedPubKey
                                    ? MuhoColors.statusIdle
                                    : null,
                              ),
                              label: Text(_copiedPubKey ? '已复制' : '复制'),
                            ),
                          ],
                        ),
                        Text(
                          _defaultPubKey ?? '正在生成 Ed25519 密钥…',
                          maxLines: 2,
                          overflow: TextOverflow.ellipsis,
                          style: const TextStyle(
                            fontSize: 11,
                            fontFamily: 'monospace',
                          ),
                        ),
                      ],
                    ),
                  )
                else
                  TextField(
                    controller: _passwordCtrl,
                    obscureText: true,
                    decoration: const InputDecoration(labelText: 'SSH 密码 *'),
                  ),
              ] else ...[
                TextField(
                  controller: _pairUriCtrl,
                  minLines: 2,
                  maxLines: 4,
                  onChanged: _previewPairUri,
                  decoration: const InputDecoration(
                    labelText: '粘贴 muho-pair:// 配对串 *',
                    hintText: '在电脑终端执行 muho server pair 获取',
                  ),
                ),
                if (_pairPreview != null) ...[
                  const SizedBox(height: 6),
                  Text(
                    '目标: $_pairPreview',
                    style: const TextStyle(
                      fontSize: 12,
                      color: MuhoColors.statusIdle,
                    ),
                  ),
                ],
              ],
              if (_error != null) ...[
                const SizedBox(height: 8),
                Text(
                  _error!,
                  style: const TextStyle(
                    color: MuhoColors.statusError,
                    fontSize: 12,
                  ),
                ),
              ],
              const SizedBox(height: 14),
              FilledButton(
                onPressed: (_submitting ||
                        (_mode == TransportMode.sshTunnel &&
                            _sshAuth == SshAuthKind.key &&
                            _defaultPrivPem == null))
                    ? null
                    : () => _mode == TransportMode.sshTunnel
                        ? _submitSsh()
                        : _submitDirect(),
                child: _submitting
                    ? const SizedBox(
                        width: 18,
                        height: 18,
                        child: CircularProgressIndicator(strokeWidth: 2),
                      )
                    : Text(_mode == TransportMode.sshTunnel
                        ? 'SSH 一键配对并连接'
                        : '验证配对并连接'),
              ),
            ],
          ),
        ),
      ),
    );
  }
}
