import 'dart:convert';

enum TransportMode { sshTunnel, direct }

enum SshAuthKind { key, password }

enum ConnectionBannerState {
  disconnected,
  connecting,
  connected,
  reconnecting,
  authRevoked,
}

ConnectionBannerState parseConnectionState(String raw) {
  switch (raw) {
    case 'connecting':
      return ConnectionBannerState.connecting;
    case 'connected':
      return ConnectionBannerState.connected;
    case 'reconnecting':
      return ConnectionBannerState.reconnecting;
    case 'auth_revoked':
      return ConnectionBannerState.authRevoked;
    default:
      return ConnectionBannerState.disconnected;
  }
}

class ServerProfileModel {
  final String id;
  final String name;
  final TransportMode mode;
  // Direct fields
  final String? url;
  final String? tlsSha256;
  // SSH Tunnel fields
  final String? sshHost;
  final int sshPort;
  final String? sshUsername;
  final int remotePort;
  final SshAuthKind sshAuthKind;
  final String? hostKeySha256;
  // Metadata
  final String? serverId;
  final String? displayName;
  final String credentialRef;

  const ServerProfileModel({
    required this.id,
    required this.name,
    required this.mode,
    this.url,
    this.tlsSha256,
    this.sshHost,
    this.sshPort = 22,
    this.sshUsername,
    this.remotePort = 3721,
    this.sshAuthKind = SshAuthKind.key,
    this.hostKeySha256,
    this.serverId,
    this.displayName,
    required this.credentialRef,
  });

  String get subtitle {
    if (mode == TransportMode.sshTunnel) {
      return 'SSH · ${sshUsername ?? ''}@${sshHost ?? ''}:$sshPort → :$remotePort';
    }
    return 'Direct · ${url ?? ''}';
  }

  ServerProfileModel copyWith({
    String? name,
    String? hostKeySha256,
    String? serverId,
    String? displayName,
  }) {
    return ServerProfileModel(
      id: id,
      name: name ?? this.name,
      mode: mode,
      url: url,
      tlsSha256: tlsSha256,
      sshHost: sshHost,
      sshPort: sshPort,
      sshUsername: sshUsername,
      remotePort: remotePort,
      sshAuthKind: sshAuthKind,
      hostKeySha256: hostKeySha256 ?? this.hostKeySha256,
      serverId: serverId ?? this.serverId,
      displayName: displayName ?? this.displayName,
      credentialRef: credentialRef,
    );
  }

  Map<String, dynamic> toJson() => {
        'id': id,
        'name': name,
        'mode': mode.name,
        'url': url,
        'tlsSha256': tlsSha256,
        'sshHost': sshHost,
        'sshPort': sshPort,
        'sshUsername': sshUsername,
        'remotePort': remotePort,
        'sshAuthKind': sshAuthKind.name,
        'hostKeySha256': hostKeySha256,
        'serverId': serverId,
        'displayName': displayName,
        'credentialRef': credentialRef,
      };

  static ServerProfileModel fromJson(Map<String, dynamic> json) {
    final modeRaw = json['mode'] as String? ?? 'direct';
    final authRaw = json['sshAuthKind'] as String? ?? 'key';
    return ServerProfileModel(
      id: (json['id'] as String?) ?? '',
      name: (json['name'] as String?) ?? 'Muho Server',
      mode: modeRaw == 'sshTunnel'
          ? TransportMode.sshTunnel
          : TransportMode.direct,
      url: json['url'] as String?,
      tlsSha256: json['tlsSha256'] as String?,
      sshHost: json['sshHost'] as String?,
      sshPort: (json['sshPort'] as num?)?.toInt() ?? 22,
      sshUsername: json['sshUsername'] as String?,
      remotePort: (json['remotePort'] as num?)?.toInt() ?? 3721,
      sshAuthKind:
          authRaw == 'password' ? SshAuthKind.password : SshAuthKind.key,
      hostKeySha256: json['hostKeySha256'] as String?,
      serverId: json['serverId'] as String?,
      displayName: json['displayName'] as String?,
      credentialRef: (json['credentialRef'] as String?) ?? '',
    );
  }

  static String encodeList(List<ServerProfileModel> list) =>
      jsonEncode(list.map((e) => e.toJson()).toList());

  static List<ServerProfileModel> decodeList(String raw) {
    final decoded = jsonDecode(raw);
    if (decoded is! List) {
      throw const FormatException('Server profiles JSON must be a list');
    }
    return decoded
        .whereType<Map<String, dynamic>>()
        .map(ServerProfileModel.fromJson)
        .where((p) => p.id.isNotEmpty)
        .toList();
  }
}

class HostKeyPromptModel {
  final String host;
  final int port;
  final String keyType;
  final String fingerprintSha256;
  final String? expectedSha256;

  const HostKeyPromptModel({
    required this.host,
    required this.port,
    required this.keyType,
    required this.fingerprintSha256,
    this.expectedSha256,
  });

  bool get isMismatch => expectedSha256 != null && expectedSha256!.isNotEmpty;
}

class PairResultModel {
  final String tokenId;
  final String clientToken;
  final String? serverId;
  final String? machineId;
  final String? displayName;
  final String? url;
  final String? tlsSha256;
  final String? hostKeySha256;

  const PairResultModel({
    required this.tokenId,
    required this.clientToken,
    this.serverId,
    this.machineId,
    this.displayName,
    this.url,
    this.tlsSha256,
    this.hostKeySha256,
  });
}

class SshPairOutcomeModel {
  final PairResultModel? paired;
  final HostKeyPromptModel? untrustedHostKey;

  const SshPairOutcomeModel({this.paired, this.untrustedHostKey});
}

class ServerConnectOutcomeModel {
  final bool connected;
  final String? displayName;
  final String? version;
  final bool hcConnected;
  final HostKeyPromptModel? untrustedHostKey;
  final String? authRevokedMessage;

  const ServerConnectOutcomeModel({
    this.connected = false,
    this.displayName,
    this.version,
    this.hcConnected = false,
    this.untrustedHostKey,
    this.authRevokedMessage,
  });
}

class MachineModel {
  final String name;
  final bool isHub;
  final String state;
  final String? host;
  final String? platform;
  final String? hcVersion;
  final String? why;
  final String? homeDir;
  final List<String> installedHarnesses;
  final int activeNodeCount;
  final int totalNodeCount;

  const MachineModel({
    required this.name,
    this.isHub = false,
    this.state = 'unreachable',
    this.host,
    this.platform,
    this.hcVersion,
    this.why,
    this.homeDir,
    this.installedHarnesses = const [],
    this.activeNodeCount = 0,
    this.totalNodeCount = 0,
  });

  String labelForServer(String? serverDisplayName) {
    if (name == 'local' &&
        serverDisplayName != null &&
        serverDisplayName.trim().isNotEmpty) {
      return '$serverDisplayName (Server)';
    }
    return name;
  }
}

class GpuModel {
  final String name;
  final double? utilizationPercent;
  final int? memoryUsedBytes;
  final int? memoryTotalBytes;
  final double? temperatureC;

  const GpuModel({
    required this.name,
    this.utilizationPercent,
    this.memoryUsedBytes,
    this.memoryTotalBytes,
    this.temperatureC,
  });
}

class TelemetryModel {
  final String machine;
  final bool online;
  final String? error;
  final String? hostname;
  final String? osName;
  final String? cpuModel;
  final int? cpuCores;
  final double? cpuUsagePercent;
  final int? memUsedBytes;
  final int? memTotalBytes;
  final double? memUsagePercent;
  final List<GpuModel> gpus;

  const TelemetryModel({
    required this.machine,
    this.online = false,
    this.error,
    this.hostname,
    this.osName,
    this.cpuModel,
    this.cpuCores,
    this.cpuUsagePercent,
    this.memUsedBytes,
    this.memTotalBytes,
    this.memUsagePercent,
    this.gpus = const [],
  });
}

class NodeModel {
  final String id;
  final String displayName;
  final String missionId;
  final String? parent;
  final String description;
  final String machine;
  final String space;
  final String tag;
  final String? address;
  final String workspacePath;
  final String effectivePath;
  final bool isPureTerminal;
  final String? agentClient;
  final String? agentRole;
  final String? agentModel;
  final String? runningApp;
  final bool agentLost;
  final String reconcileState;
  final String? hcStatus;
  final bool hcLive;
  final int queuedMessages;

  const NodeModel({
    required this.id,
    required this.displayName,
    required this.missionId,
    this.parent,
    this.description = '',
    this.machine = 'local',
    this.space = 'default',
    this.tag = '',
    this.address,
    this.workspacePath = '',
    this.effectivePath = '',
    this.isPureTerminal = false,
    this.agentClient,
    this.agentRole,
    this.agentModel,
    this.runningApp,
    this.agentLost = false,
    this.reconcileState = 'synced',
    this.hcStatus,
    this.hcLive = false,
    this.queuedMessages = 0,
  });

  String get effectiveStatusLabel {
    if (reconcileState == 'machine_offline') return 'machine_offline';
    if (reconcileState == 'stopped' || reconcileState == 'missing') {
      return reconcileState;
    }
    if (hcStatus != null && hcStatus!.isNotEmpty) return hcStatus!;
    return hcLive ? 'idle' : 'stopped';
  }

  bool get needsAttention =>
      effectiveStatusLabel == 'blocked' ||
      effectiveStatusLabel == 'error' ||
      effectiveStatusLabel == 'machine_offline';
}

class MissionModel {
  final String id;
  final String name;
  final String status;
  final String background;
  final List<NodeModel> nodes;

  const MissionModel({
    required this.id,
    required this.name,
    this.status = 'active',
    this.background = '',
    this.nodes = const [],
  });

  int get workingCount =>
      nodes.where((n) => n.effectiveStatusLabel == 'working').length;
  int get attentionCount => nodes.where((n) => n.needsAttention).length;

  List<String> get knownWorkspacePaths {
    final seen = <String>{};
    final out = <String>[];
    for (final n in nodes) {
      final p = n.workspacePath.trim();
      if (p.isNotEmpty && seen.add(p)) {
        out.add(p);
      }
    }
    return out;
  }
}

/// Flattens a Mission's Node Tree with strict cycle detection (`visited` set, LESSONS_LEARNED §1.2).
List<({NodeModel node, int depth})> flattenNodeTree(List<NodeModel> nodes) {
  final byId = {for (final n in nodes) n.id: n};
  final children = <String, List<NodeModel>>{};
  final roots = <NodeModel>[];

  for (final n in nodes) {
    final p = n.parent;
    if (p == null || p.isEmpty || p == n.id || !byId.containsKey(p)) {
      roots.add(n);
    } else {
      children.putIfAbsent(p, () => []).add(n);
    }
  }

  final out = <({NodeModel node, int depth})>[];
  final visited = <String>{};

  void dfs(NodeModel node, int depth) {
    if (!visited.add(node.id)) return;
    out.add((node: node, depth: depth.clamp(0, 6)));
    for (final child in children[node.id] ?? const <NodeModel>[]) {
      dfs(child, depth + 1);
    }
  }

  for (final r in roots) {
    dfs(r, 0);
  }
  // Break any disconnected cycles by surfacing remaining unvisited nodes at depth 0
  for (final n in nodes) {
    if (!visited.contains(n.id)) {
      dfs(n, 0);
    }
  }
  return out;
}

class DirEntryModel {
  final String name;
  final String path;
  final bool accessible;

  const DirEntryModel({
    required this.name,
    required this.path,
    this.accessible = true,
  });
}

class DirListingModel {
  final String machine;
  final String path;
  final String? parent;
  final String? home;
  final List<DirEntryModel> dirs;

  const DirListingModel({
    required this.machine,
    required this.path,
    this.parent,
    this.home,
    this.dirs = const [],
  });
}

class ModelOptionModel {
  final String id;
  final String client;
  final String modelName;
  final String? effort;

  const ModelOptionModel({
    required this.id,
    required this.client,
    required this.modelName,
    this.effort,
  });
}

class CreateNodeOptionsModel {
  final List<String> harnesses;
  final List<ModelOptionModel> models;
  final String defaultClient;
  final String? defaultModel;
  final String? defaultEffort;

  const CreateNodeOptionsModel({
    this.harnesses = const ['codex', 'claude', 'agy'],
    this.models = const [],
    this.defaultClient = 'codex',
    this.defaultModel,
    this.defaultEffort,
  });
}

class CreateNodeInput {
  final String missionId;
  final String id;
  final String? name;
  final String description;
  final String? parent;
  final String machine;
  final String workspacePath;
  final bool useGitWorktree;
  final bool isPureTerminal;
  final String? agentClient;
  final String? agentRole;
  final String? agentModel;
  final String? agentEffort;
  final String? startupCmd;
  final String? initialPrompt;

  const CreateNodeInput({
    required this.missionId,
    required this.id,
    this.name,
    this.description = '',
    this.parent,
    required this.machine,
    required this.workspacePath,
    this.useGitWorktree = false,
    this.isPureTerminal = false,
    this.agentClient,
    this.agentRole,
    this.agentModel,
    this.agentEffort,
    this.startupCmd,
    this.initialPrompt,
  });
}

class CreateNodeResultModel {
  final String nodeId;
  final bool spawnOk;
  final String? reconcileState;
  final String? messageId;
  final String? sendStatus;
  final String? sendError;

  const CreateNodeResultModel({
    required this.nodeId,
    required this.spawnOk,
    this.reconcileState,
    this.messageId,
    this.sendStatus,
    this.sendError,
  });
}

class SendReceiptModel {
  final String messageId;
  final String status;
  final String? deliveryMode;

  const SendReceiptModel({
    required this.messageId,
    required this.status,
    this.deliveryMode,
  });
}

sealed class TerminalStreamEvent {
  const TerminalStreamEvent();
}

class TerminalAttachedEvent extends TerminalStreamEvent {
  final String terminal;
  final bool observe;
  final int cols;
  final int rows;
  const TerminalAttachedEvent({
    required this.terminal,
    required this.observe,
    required this.cols,
    required this.rows,
  });
}

class TerminalOutputEvent extends TerminalStreamEvent {
  final List<int> data;
  const TerminalOutputEvent(this.data);
}

class TerminalModeEvent extends TerminalStreamEvent {
  final bool observe;
  const TerminalModeEvent(this.observe);
}

class TerminalResizeEvent extends TerminalStreamEvent {
  final int cols;
  final int rows;
  const TerminalResizeEvent(this.cols, this.rows);
}

class TerminalClosedEvent extends TerminalStreamEvent {
  final String reason;
  const TerminalClosedEvent(this.reason);
}

class TerminalErrorEvent extends TerminalStreamEvent {
  final String message;
  const TerminalErrorEvent(this.message);
}

class TerminalAuthRevokedEvent extends TerminalStreamEvent {
  const TerminalAuthRevokedEvent();
}

class MissionStreamEvent {
  final String eventType;
  final String? nodeId;
  final bool authRevoked;
  final String? closedReason;

  const MissionStreamEvent({
    required this.eventType,
    this.nodeId,
    this.authRevoked = false,
    this.closedReason,
  });
}

String formatBytes(int? bytes) {
  if (bytes == null || bytes < 0) return '--';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  double val = bytes.toDouble();
  int idx = 0;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx++;
  }
  return idx == 0
      ? '${val.toInt()} B'
      : '${val.toStringAsFixed(1)} ${units[idx]}';
}
