import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_localizations/flutter_localizations.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:muho_mobile/core/app_state.dart';
import 'package:muho_mobile/core/backend.dart';
import 'package:muho_mobile/core/models.dart';
import 'package:muho_mobile/core/storage.dart';
import 'package:muho_mobile/core/theme.dart';
import 'package:muho_mobile/features/machines/machines_tab.dart';
import 'package:muho_mobile/features/missions/mission_detail_screen.dart';
import 'package:muho_mobile/features/servers/ssh_key_command.dart';
import 'package:muho_mobile/features/shell/home_shell.dart';
import 'package:muho_mobile/features/terminal/node_terminal_screen.dart';
import 'package:muho_mobile/main.dart';
import 'package:xterm/xterm.dart';

class FakeMuhoBackend implements MuhoBackend {
  List<MissionModel> missions = [];
  List<MachineModel> machines = [];
  String? serverDisplayName = 'dev-mac-mini';
  bool failNextSend = false;
  bool triggerAuthRevoked = false;
  bool failNextCreateSend = false;
  bool nextTelemetryOffline = false;
  HostKeyPromptModel? nextUntrustedHostKey;
  int pokeCount = 0;
  int terminalAttachCount = 0;
  final List<String> terminalInputs = [];
  final List<(int, int)> takeovers = [];
  CreateNodeInput? lastCreatedNode;
  String? expectedHostKey = 'MOCK_SHA256_FP_12345';
  CreateNodeOptionsModel nodeOptions = const CreateNodeOptionsModel(
    harnesses: ['codex', 'claude'],
    models: [
      ModelOptionModel(
        id: 'm1',
        client: 'codex',
        modelName: 'gpt-5-codex',
        effort: 'high',
      ),
      ModelOptionModel(
        id: 'm2',
        client: 'claude',
        modelName: 'claude-sonnet-4',
        effort: 'medium',
      ),
    ],
    defaultClient: 'codex',
    defaultModel: 'gpt-5-codex',
    defaultEffort: 'high',
  );

  final Map<String, StreamController<TerminalStreamEvent>> _termControllers = {};
  final Map<String, StreamController<MissionStreamEvent>> _missionControllers = {};

  StreamController<TerminalStreamEvent>? get latestTerminalController =>
      _termControllers.values.lastOrNull;

  @override
  Future<({String privatePem, String publicKey})> generateSshKeypair(
      String comment) async {
    return (
      privatePem: '-----BEGIN OPENSSH PRIVATE KEY-----\nMOCK\n-----END OPENSSH PRIVATE KEY-----',
      publicKey: 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIMOCK $comment',
    );
  }

  @override
  Future<({String url, String serverId, String? displayName, String? tlsSha256})>
      parsePairingCode(String uri) async {
    return (
      url: 'https://mac-mini.ts.net:3721',
      serverId: 'srv_home',
      displayName: 'dev-mac-mini',
      tlsSha256: null,
    );
  }

  @override
  Future<PairResultModel> pairDirectServer({
    required String pairingUri,
    required String clientName,
    required String clientMachineId,
  }) async {
    return const PairResultModel(
      tokenId: 'tok_1',
      clientToken: 'secret_tok_1',
      serverId: 'srv_home',
      displayName: 'dev-mac-mini',
      url: 'https://mac-mini.ts.net:3721',
    );
  }

  @override
  Future<SshPairOutcomeModel> pairSshServer({
    required String host,
    required int port,
    required String username,
    required int remotePort,
    required SshAuthKind authKind,
    String? privatePem,
    String? passphrase,
    String? password,
    String? hostKeySha256,
    required String clientName,
    required String clientMachineId,
  }) async {
    if (hostKeySha256 == null) {
      return SshPairOutcomeModel(
        untrustedHostKey: HostKeyPromptModel(
          host: host,
          port: port,
          keyType: 'ssh-ed25519',
          fingerprintSha256: expectedHostKey!,
        ),
      );
    }
    return SshPairOutcomeModel(
      paired: PairResultModel(
        tokenId: 'tok_ssh_1',
        clientToken: 'secret_ssh_tok',
        serverId: 'srv_home',
        displayName: 'dev-mac-mini',
        hostKeySha256: hostKeySha256,
      ),
    );
  }

  @override
  Future<ServerConnectOutcomeModel> connectDirectServer({
    required String serverId,
    required String url,
    String? tlsSha256,
    required String bearerToken,
  }) async {
    if (triggerAuthRevoked) {
      return const ServerConnectOutcomeModel(authRevokedMessage: '令牌已吊销');
    }
    return ServerConnectOutcomeModel(
      connected: true,
      displayName: serverDisplayName,
      version: '1.1.3',
      hcConnected: true,
    );
  }

  @override
  Future<ServerConnectOutcomeModel> connectSshServer({
    required String serverId,
    required String host,
    required int port,
    required String username,
    required int remotePort,
    required SshAuthKind authKind,
    String? privatePem,
    String? passphrase,
    String? password,
    String? hostKeySha256,
    required String bearerToken,
  }) async {
    if (triggerAuthRevoked) {
      return const ServerConnectOutcomeModel(authRevokedMessage: '令牌已吊销');
    }
    if (nextUntrustedHostKey != null &&
        hostKeySha256 != nextUntrustedHostKey!.fingerprintSha256) {
      return ServerConnectOutcomeModel(untrustedHostKey: nextUntrustedHostKey);
    }
    return ServerConnectOutcomeModel(
      connected: true,
      displayName: serverDisplayName,
      version: '1.1.3',
      hcConnected: true,
    );
  }

  @override
  Future<void> disconnectActiveServer() async {}

  @override
  Future<ConnectionBannerState> pokeActiveReconnect() async {
    pokeCount++;
    return triggerAuthRevoked
        ? ConnectionBannerState.authRevoked
        : ConnectionBannerState.connected;
  }

  @override
  Future<ConnectionBannerState> getConnectionState() async =>
      ConnectionBannerState.connected;

  @override
  Future<String> exportDiagLogs() async => '[INFO] transport.ssh: connected\n';

  @override
  Future<void> clearDiagLogs() async {}

  @override
  Future<({List<MachineModel> machines, String? serverDisplayName})>
      fetchMachines({bool refresh = false}) async {
    return (machines: machines, serverDisplayName: serverDisplayName);
  }

  @override
  Future<void> reconnectMachine(String name) async {}

  @override
  Future<TelemetryModel> fetchMachineTelemetry(String name) async {
    if (nextTelemetryOffline) {
      return TelemetryModel(
        machine: name,
        online: false,
        error: 'SSH handshake timeout to worker',
      );
    }
    return TelemetryModel(
      machine: name,
      online: true,
      hostname: 'dev-mac-mini',
      osName: 'macOS',
      cpuCores: 10,
      cpuUsagePercent: 18.4,
      memUsedBytes: 8 * 1024 * 1024 * 1024,
      memTotalBytes: 16 * 1024 * 1024 * 1024,
      memUsagePercent: 50.0,
    );
  }

  @override
  Future<List<MissionModel>> fetchMissions() async => missions;

  @override
  Future<MissionModel> fetchMission(String missionId) async =>
      missions.firstWhere((m) => m.id == missionId);

  @override
  Future<MissionModel> createMission({
    required String id,
    required String name,
    required String background,
  }) async {
    final m = MissionModel(id: id, name: name, background: background);
    missions = [...missions, m];
    return m;
  }

  @override
  Future<void> reconcileMission(String missionId) async {}

  @override
  Future<CreateNodeOptionsModel> fetchCreateNodeOptions() async => nodeOptions;

  @override
  Future<DirListingModel> fetchRemoteDirs({
    required String machine,
    String? path,
  }) async {
    return DirListingModel(
      machine: machine,
      path: path ?? '/Users/dev/tools',
      parent: '/Users/dev',
      dirs: const [
        DirEntryModel(name: 'muho', path: '/Users/dev/tools/muho'),
      ],
    );
  }

  @override
  Future<CreateNodeResultModel> createNodeAndSend(CreateNodeInput input) async {
    lastCreatedNode = input;
    final newNode = NodeModel(
      id: input.id,
      displayName: input.name ?? input.id,
      missionId: input.missionId,
      machine: input.machine,
      workspacePath: input.workspacePath,
      effectivePath: input.workspacePath,
      isPureTerminal: input.isPureTerminal,
      agentClient: input.agentClient,
      hcStatus: 'working',
      hcLive: true,
    );
    missions = missions
        .map((m) => m.id == input.missionId
            ? MissionModel(
                id: m.id,
                name: m.name,
                background: m.background,
                nodes: [...m.nodes, newNode],
              )
            : m)
        .toList();
    final sendErr = failNextCreateSend ? 'Agent 正在初始化，首条发送超时' : null;
    failNextCreateSend = false;
    return CreateNodeResultModel(
      nodeId: input.id,
      spawnOk: true,
      reconcileState: 'synced',
      messageId:
          input.initialPrompt != null && sendErr == null ? 'msg_init_1' : null,
      sendStatus:
          input.initialPrompt != null && sendErr == null ? 'delivered' : null,
      sendError: sendErr,
    );
  }

  @override
  Future<void> deleteNode({
    required String missionId,
    required String nodeId,
    bool killTerminal = true,
  }) async {
    missions = missions
        .map((m) => m.id == missionId
            ? MissionModel(
                id: m.id,
                name: m.name,
                nodes: m.nodes.where((n) => n.id != nodeId).toList(),
              )
            : m)
        .toList();
  }

  @override
  Future<void> resumeNode({
    required String missionId,
    required String nodeId,
  }) async {}

  @override
  Future<void> ensureNodeAlive({
    required String missionId,
    required String nodeId,
  }) async {}

  @override
  Future<SendReceiptModel> sendNodeTask({
    required String missionId,
    required String nodeId,
    required String content,
    bool urgent = false,
  }) async {
    if (failNextSend) {
      failNextSend = false;
      throw Exception('网络连接超时（模拟地铁进隧道）');
    }
    return const SendReceiptModel(
      messageId: 'msg_1',
      status: 'delivered',
      deliveryMode: 'immediate',
    );
  }

  @override
  Future<String> execTerminalCommand({
    required String missionId,
    required String nodeId,
    required String command,
  }) async =>
      command;

  @override
  Future<String> readTerminalSnapshot({
    required String missionId,
    required String nodeId,
    int lines = 200,
  }) async =>
      '\$ cargo test\nrunning 13 tests... ok';

  @override
  Stream<TerminalStreamEvent> attachTerminal({
    required String sessionId,
    required String missionId,
    required String nodeId,
    required int cols,
    required int rows,
    required bool observe,
    required String windowId,
  }) {
    terminalAttachCount++;
    final c = StreamController<TerminalStreamEvent>.broadcast();
    _termControllers[sessionId] = c;
    Future.microtask(() {
      if (!c.isClosed) {
        c.add(TerminalAttachedEvent(
          terminal: 'local/default/t1',
          observe: observe,
          cols: cols,
          rows: rows,
        ));
        c.add(TerminalOutputEvent('Welcome to Muho PTY\r\n'.codeUnits));
      }
    });
    return c.stream;
  }

  @override
  Future<void> terminalInput(String sessionId, String data) async {
    terminalInputs.add(data);
  }

  @override
  Future<void> terminalTakeover(String sessionId, int cols, int rows) async {
    takeovers.add((cols, rows));
    _termControllers[sessionId]?.add(const TerminalModeEvent(false));
  }

  @override
  Future<void> terminalRelease(String sessionId) async {
    _termControllers[sessionId]?.add(const TerminalModeEvent(true));
  }

  @override
  Future<void> terminalResize(String sessionId, int cols, int rows) async {}

  @override
  Future<void> terminalClose(String sessionId) async {
    await _termControllers.remove(sessionId)?.close();
  }

  @override
  Stream<MissionStreamEvent> subscribeMissionEvents({
    required String missionId,
    required String streamId,
  }) {
    final c = StreamController<MissionStreamEvent>.broadcast();
    _missionControllers[streamId] = c;
    return c.stream;
  }

  @override
  Future<void> unsubscribeMissionEvents(String streamId) async {
    await _missionControllers.remove(streamId)?.close();
  }
}

class CorruptProfileStore extends MemoryProfileStore {
  bool corrupt = true;

  @override
  Future<List<ServerProfileModel>> loadProfiles() async {
    if (corrupt) {
      throw const FormatException('corrupt json');
    }
    return super.loadProfiles();
  }

  @override
  Future<void> clearAllCorruptStorage() async {
    corrupt = false;
    await super.clearAllCorruptStorage();
  }
}

Widget _chineseApp({required Widget home}) => MaterialApp(
      theme: buildMuhoTheme(),
      locale: const Locale('zh'),
      supportedLocales: const [Locale('zh')],
      localizationsDelegates: GlobalMaterialLocalizations.delegates,
      home: home,
    );

void main() {
  testWidgets(
      'System language, explicit preference, restart and reset to system',
      (tester) async {
    await tester.binding.setSurfaceSize(const Size(360, 760));
    addTearDown(() => tester.binding.setSurfaceSize(null));
    final platform = tester.binding.platformDispatcher;
    addTearDown(platform.clearLocalesTestValue);
    platform.localesTestValue = const [Locale('fr'), Locale('zh')];
    final store = MemoryProfileStore();
    Future<void> start() async {
      final controller =
          MuhoAppController(backend: FakeMuhoBackend(), store: store);
      await controller.language.restore();
      await controller.init();
      await tester.pumpWidget(MuhoMobileApp(
        controller: controller,
        enableConnectivityListener: false,
      ));
      await tester.pumpAndSettle();
    }

    Future<void> choose(String option) async {
      await tester.tap(find.byIcon(Icons.translate));
      await tester.pumpAndSettle();
      await tester.tap(find.text(option));
      await tester.pumpAndSettle();
    }

    await start();
    expect(find.text('No Muho Server configured'), findsOneWidget);
    await tester.tap(find.text('Servers'));
    await tester.pumpAndSettle();
    platform.localesTestValue = const [
      Locale.fromSubtags(
          languageCode: 'zh', scriptCode: 'Hant', countryCode: 'TW')
    ];
    await tester.pumpAndSettle();
    expect(find.text('连接你的第一台 Muho Server'), findsOneWidget);
    await choose('English');
    expect(find.text('Connect your first Muho Server'), findsOneWidget);
    await tester.tap(find.text('Add server'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Direct pairing'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Verify and connect'));
    await tester.pumpAndSettle();
    expect(find.text('Paste a muho-pair:// link.'), findsOneWidget);
    await tester.pumpWidget(const SizedBox.shrink());
    await start();
    expect(find.text('Missions'), findsOneWidget);
    await choose('简体中文');
    platform.localesTestValue = const [Locale('en', 'US')];
    await tester.pumpAndSettle();
    expect(find.text('任务'), findsOneWidget);
    await choose('跟随系统');
    expect(find.text('Missions'), findsOneWidget);
    await tester.pumpWidget(const SizedBox.shrink());
    platform.localesTestValue = const [Locale('zh', 'CN')];
    await start();
    expect(find.text('任务'), findsOneWidget);
  });

  testWidgets('Changing language updates active banners without reconnecting',
      (tester) async {
    const server = ServerProfileModel(
      id: 'server',
      name: '任务',
      mode: TransportMode.direct,
      credentialRef: 'server',
    );
    final backend = FakeMuhoBackend();
    final store = MemoryProfileStore(initialProfiles: [server]);
    final controller = MuhoAppController(backend: backend, store: store);
    await controller.init();
    await tester.pumpWidget(MuhoMobileApp(
      controller: controller,
      enableConnectivityListener: false,
    ));
    await tester.pumpAndSettle();
    expect(find.text('Missing client token. Pair again.'), findsOneWidget);
    await tester.tap(find.byTooltip('Language'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('简体中文'));
    await tester.pumpAndSettle();
    expect(find.text('缺少客户端令牌，请重新配对'), findsOneWidget);
    expect(find.text('任务 (直连)'), findsOneWidget);
    expect(controller.connectionState, ConnectionBannerState.authRevoked);
    expect(backend.pokeCount, 0);
    expect(await store.loadProfiles(), [server]);
  });

  testWidgets(
      'English node details preserve names, paths, drafts and raw errors',
      (tester) async {
    const node = NodeModel(
      id: 'n1',
      displayName: '创建节点',
      missionId: 'M1',
      effectivePath: '/项目/任务',
      hcStatus: 'working',
      hcLive: true,
      queuedMessages: 2,
      agentClient: 'codex',
    );
    final backend = FakeMuhoBackend()
      ..missions = const [
        MissionModel(id: 'M1', name: '任务', nodes: [node])
      ];
    final ctrl =
        MuhoAppController(backend: backend, store: MemoryProfileStore())
          ..missions = backend.missions
          ..setDraft('M1', 'n1', '删除节点');
    await tester.pumpWidget(MaterialApp(
      theme: buildMuhoTheme(),
      home: MissionDetailScreen(controller: ctrl, missionId: 'M1'),
    ));
    await tester.pumpAndSettle();
    expect(find.text('Create node'), findsOneWidget);
    expect(find.text('/项目/任务'), findsOneWidget);
    expect(find.text('Working'), findsOneWidget);
    expect(find.text('2 queued'), findsOneWidget);
    await tester.tap(find.text('创建节点'));
    await tester.pumpAndSettle();
    expect(find.text('Read only'), findsOneWidget);
    expect(find.text('删除节点'), findsOneWidget);
    backend.latestTerminalController!.add(const TerminalErrorEvent('命令失败'));
    await tester.pumpAndSettle();
    expect(find.text('Terminal error: 命令失败'), findsOneWidget);
  });

  test('flattenNodeTree handles cycles, self-loops, and missing parents safely',
      () {
    final nodes = [
      const NodeModel(id: 'a', displayName: 'A', missionId: 'm1', parent: 'b'),
      const NodeModel(id: 'b', displayName: 'B', missionId: 'm1', parent: 'a'),
      const NodeModel(id: 'c', displayName: 'C', missionId: 'm1', parent: 'c'),
      const NodeModel(
          id: 'd', displayName: 'D', missionId: 'm1', parent: 'ghost'),
      const NodeModel(id: 'e', displayName: 'E', missionId: 'm1', parent: 'd'),
    ];
    final flat = flattenNodeTree(nodes);
    expect(flat.map((e) => e.node.id).toSet(), {'a', 'b', 'c', 'd', 'e'});
    expect(flat.length, 5);
  });

  testWidgets('SSH setup copies a ready-to-run command or just the public key',
      (tester) async {
    await tester.binding.setSurfaceSize(const Size(360, 760));
    addTearDown(() => tester.binding.setSurfaceSize(null));
    final ctrl = MuhoAppController(
        backend: FakeMuhoBackend(), store: MemoryProfileStore());
    await ctrl.init();
    await tester.pumpWidget(_chineseApp(
      home: HomeShell(controller: ctrl, enableConnectivityListener: false),
    ));
    await tester.pumpAndSettle();
    await tester.tap(find.text('添加 Muho Server'));
    await tester.pumpAndSettle();
    final key = (await ctrl.getOrCreateDefaultSshKey()).publicKey;
    String? copied;
    tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(
      SystemChannels.platform,
      (call) async {
        if (call.method == 'Clipboard.setData') copied = call.arguments['text'];
        return null;
      },
    );
    await tester.ensureVisible(find.text('复制 Linux 命令'));
    await tester.tap(find.text('复制 Linux 命令'));
    await tester.pumpAndSettle();
    expect(copied, sshKeyInstallCommand(key));
    expect(copied, contains(key));
    expect(copied, isNot(contains('PRIVATE KEY')));
    await tester.tap(find.text('复制公钥'));
    await tester.pumpAndSettle();
    expect(copied, key);
    await tester.pump(const Duration(seconds: 3));
  });

  test('SSH install preserves existing entries and refuses symlinks', () async {
    const key = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIMOCK muho-mobile@test';
    expect(sshKeyInstallCommand("$key'\nexit"), isNull);
    final command = sshKeyInstallCommand(key)!;
    final home = await Directory.systemTemp.createTemp('muho ssh ');
    addTearDown(() => home.delete(recursive: true));
    Future<int> install() async => (await Process.run('/bin/sh', ['-c', command],
        environment: {'HOME': home.path})).exitCode;
    final file = File('${home.path}/.ssh/authorized_keys');
    expect(await install(), 0);
    expect(await file.readAsLines(), [key]);
    expect((await file.stat()).mode & 511, 384);
    expect((await file.parent.stat()).mode & 511, 448);
    await file.writeAsString('existing key');
    expect(await install(), 0);
    expect(await install(), 0);
    expect(await file.readAsLines(), ['existing key', key]);
    await file.writeAsString(key.replaceFirst('muho-mobile@test', 'other'));
    expect(await install(), 0);
    expect(await file.readAsLines(), hasLength(1));
    final target = await file.rename('${home.path}/existing');
    await Link(file.path).create(target.path);
    expect(await install(), isNot(0));
    expect(await Link(file.path).target(), target.path);
  }, skip: Platform.isWindows);

  testWidgets('0-Server empty state renders cleanly without crashing',
      (tester) async {
    final backend = FakeMuhoBackend();
    final store = MemoryProfileStore();
    final ctrl = MuhoAppController(backend: backend, store: store);
    await ctrl.init();

    await tester.pumpWidget(_chineseApp(
      home: HomeShell(controller: ctrl, enableConnectivityListener: false),
    ));
    await tester.pumpAndSettle();

    expect(find.text('还没有配置 Muho Server'), findsOneWidget);
    expect(find.text('添加 Muho Server'), findsOneWidget);
  });

  testWidgets('Corrupt profile storage shows warning without wiping',
      (tester) async {
    final backend = FakeMuhoBackend();
    final store = CorruptProfileStore();
    final ctrl = MuhoAppController(backend: backend, store: store);
    await ctrl.init();

    await tester.pumpWidget(_chineseApp(
      home: HomeShell(controller: ctrl, enableConnectivityListener: false),
    ));
    await tester.pumpAndSettle();

    expect(find.textContaining('已保护未覆盖'), findsOneWidget);
  });

  testWidgets(
      'Subway workflow: Create Node with initial prompt + Terminal draft retention + Takeover & Ctrl+C',
      (tester) async {
    final backend = FakeMuhoBackend()
      ..machines = const [
        MachineModel(
          name: 'local',
          isHub: true,
          state: 'connected',
          platform: 'darwin',
          installedHarnesses: ['codex', 'claude'],
          activeNodeCount: 1,
          totalNodeCount: 1,
        ),
      ]
      ..missions = const [
        MissionModel(
          id: 'Muho-Dev',
          name: 'Muho 开发',
          nodes: [
            NodeModel(
              id: 'App_dev',
              displayName: 'App_dev',
              missionId: 'Muho-Dev',
              machine: 'local',
              workspacePath: '/Users/dev/tools/muho',
              effectivePath: '/Users/dev/tools/muho',
              agentClient: 'codex',
              hcStatus: 'idle',
              hcLive: true,
            ),
          ],
        ),
      ];

    const profile = ServerProfileModel(
      id: 'srv_home',
      name: '家里 Mac Mini',
      mode: TransportMode.sshTunnel,
      sshHost: '100.64.0.12',
      sshUsername: 'dev',
      credentialRef: 'srv_home',
      displayName: 'dev-mac-mini',
    );
    final store = MemoryProfileStore(
      initialProfiles: [profile],
      initialActiveServerId: 'srv_home',
      initialSecrets: {
        SecretKeys.token('srv_home'): 'tok_secret',
        SecretKeys.sshPem('srv_home'): 'PEM',
      },
    );
    final ctrl = MuhoAppController(backend: backend, store: store);
    await ctrl.init();

    await tester.pumpWidget(_chineseApp(
      home: MissionDetailScreen(controller: ctrl, missionId: 'Muho-Dev'),
    ));
    await tester.pumpAndSettle();

    expect(find.text('App_dev'), findsOneWidget);
    expect(find.text('dev-mac-mini (Server)'), findsOneWidget);

    // 1. Open Create Node Bottom Sheet and create + dispatch initial prompt in one step
    await tester.tap(find.text('创建节点'));
    await tester.pumpAndSettle();

    await tester.enterText(
      find.widgetWithText(TextFormField, '节点 ID *'),
      'subway_task',
    );
    // Button initially shows '创建并启动节点', then switches dynamically once prompt is typed
    expect(find.text('创建并启动节点'), findsOneWidget);
    await tester.enterText(
      find.widgetWithText(TextFormField, '首条任务指令（可选，建完自动派活）'),
      '修一下登录超时 bug',
    );
    await tester.pump();
    expect(find.text('创建节点并派发任务'), findsOneWidget);
    await tester.tap(find.text('创建节点并派发任务'));
    await tester.pumpAndSettle();

    expect(backend.lastCreatedNode?.id, 'subway_task');
    expect(backend.lastCreatedNode?.initialPrompt, '修一下登录超时 bug');
    // Auto-navigated to NodeTerminalScreen in observe mode!
    expect(find.byType(NodeTerminalScreen), findsOneWidget);
    expect(find.text('只读观察'), findsOneWidget);

    // 2. Subway tunnel timeout MUST preserve typed Chinese draft!
    backend.failNextSend = true;
    await tester.enterText(
      find.byType(TextField).last,
      '顺便跑下 cargo test',
    );
    await tester.tap(find.byIcon(Icons.send));
    await tester.pumpAndSettle();

    expect(find.textContaining('草稿已保留'), findsOneWidget);
    expect(ctrl.draftFor('Muho-Dev', 'subway_task'), '顺便跑下 cargo test');

    // Retry succeeds and clears draft
    await tester.tap(find.byIcon(Icons.send));
    await tester.pumpAndSettle();
    expect(ctrl.draftFor('Muho-Dev', 'subway_task'), '');

    // 3. Switch to direct keyboard mode -> auto takeover -> tap Ctrl+C accessory key
    await tester.tap(find.text('直敲终端'));
    await tester.pumpAndSettle();
    expect(backend.takeovers.isNotEmpty, isTrue);
    expect(find.text('已接管'), findsOneWidget);

    await tester.tap(find.text('Ctrl+C'));
    await tester.pumpAndSettle();
    expect(backend.terminalInputs, contains('\x03'));
  });

  testWidgets('Token revocation banner appears and blocks pokeReconnect',
      (tester) async {
    final backend = FakeMuhoBackend()..triggerAuthRevoked = true;
    const profile = ServerProfileModel(
      id: 'srv_home',
      name: '家里 Mac Mini',
      mode: TransportMode.direct,
      url: 'https://mac.ts.net:3721',
      credentialRef: 'srv_home',
    );
    final store = MemoryProfileStore(
      initialProfiles: [profile],
      initialActiveServerId: 'srv_home',
      initialSecrets: {SecretKeys.token('srv_home'): 'revoked_tok'},
    );
    final ctrl = MuhoAppController(backend: backend, store: store);
    await ctrl.init();

    await tester.pumpWidget(_chineseApp(
      home: HomeShell(controller: ctrl, enableConnectivityListener: false),
    ));
    await tester.pumpAndSettle();

    expect(ctrl.connectionState, ConnectionBannerState.authRevoked);
    expect(find.text('去配对'), findsOneWidget);

    await ctrl.pokeReconnect();
    expect(backend.pokeCount, 0);
  });

  testWidgets(
      'Corrupt storage blocks writes until explicit user confirmation reset',
      (tester) async {
    final backend = FakeMuhoBackend();
    final store = CorruptProfileStore();
    final ctrl = MuhoAppController(backend: backend, store: store);
    await ctrl.init();

    // Must refuse mutations while corrupt storage banner is active!
    await expectLater(
      () => ctrl.addAndSelectProfile(
        profile: const ServerProfileModel(
          id: 'srv_new',
          name: 'New',
          mode: TransportMode.direct,
          credentialRef: 'srv_new',
        ),
        clientToken: 'tok',
      ),
      throwsStateError,
    );

    await tester.pumpWidget(_chineseApp(
      home: HomeShell(controller: ctrl, enableConnectivityListener: false),
    ));
    await tester.pumpAndSettle();

    await tester.tap(find.text('重置损坏配置'));
    await tester.pumpAndSettle();
    expect(find.text('重置损坏的本地配置？'), findsOneWidget);

    await tester.tap(find.text('确认重置'));
    await tester.pumpAndSettle();
    expect(ctrl.storageCorruptionError, isNull);
  });

  testWidgets(
      'Mission filters follow refreshed node states and reset per server',
      (tester) async {
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(320, 640);
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
    final profiles = [
      for (final id in ['first', 'second'])
        ServerProfileModel(
          id: id,
          name: 'Long server name for a narrow screen — $id',
          mode: TransportMode.direct,
          url: 'https://$id.example.org',
          credentialRef: id,
        ),
    ];
    final store = MemoryProfileStore(
      initialProfiles: profiles,
      initialActiveServerId: 'first',
      initialSecrets: {for (final p in profiles) SecretKeys.token(p.id): 'tok'},
    );
    const running = MissionModel(id: 'one', name: 'Build', nodes: [
      NodeModel(
          id: 'run', displayName: 'Run', missionId: 'one', hcStatus: 'working'),
    ]);
    const blocked = MissionModel(id: 'two', name: 'Review', nodes: [
      NodeModel(
          id: 'wait',
          displayName: 'Wait',
          missionId: 'two',
          hcStatus: 'blocked'),
    ]);
    final backend = FakeMuhoBackend()..missions = [running, blocked];
    final ctrl = MuhoAppController(backend: backend, store: store);
    await ctrl.init();
    await tester.pumpWidget(_chineseApp(
      home: HomeShell(controller: ctrl, enableConnectivityListener: false),
    ));
    await tester.pumpAndSettle();
    await tester.tap(find.text('运行中'));
    await tester.pumpAndSettle();
    expect(find.text('Build'), findsOneWidget);
    expect(find.text('Review'), findsNothing);
    await tester.tap(find.text('需关注'));
    await tester.pumpAndSettle();
    expect(find.text('Review'), findsOneWidget);
    expect(find.text('Build'), findsNothing);

    backend.missions = [running];
    await ctrl.refreshMissions();
    await tester.pumpAndSettle();
    expect(find.text('暂无需要关注的任务'), findsOneWidget);
    await ctrl.selectServer('second');
    await tester.pumpAndSettle();
    expect(find.text('Build'), findsOneWidget);
  });

  testWidgets('0-Mission connected & 0-Node empty states + unknown status enum',
      (tester) async {
    expect(parseConnectionState('future_state'), ConnectionBannerState.disconnected);
    expect(MuhoColors.forNodeStatus('unknown_future_status'),
        MuhoColors.statusOffline);

    final backend = FakeMuhoBackend()..missions = const [];
    const profile = ServerProfileModel(
      id: 'srv_home',
      name: '家里 Mac Mini',
      mode: TransportMode.direct,
      url: 'https://mac.ts.net:3721',
      credentialRef: 'srv_home',
    );
    final store = MemoryProfileStore(
      initialProfiles: [profile],
      initialActiveServerId: 'srv_home',
      initialSecrets: {SecretKeys.token('srv_home'): 'tok'},
    );
    final ctrl = MuhoAppController(backend: backend, store: store);
    await ctrl.init();

    await tester.pumpWidget(_chineseApp(
      home: HomeShell(controller: ctrl, enableConnectivityListener: false),
    ));
    await tester.pumpAndSettle();
    expect(find.text('当前 Server 暂无 Mission'), findsOneWidget);

    // A focused field must survive the closing animation and reopen empty.
    await tester.tap(find.byTooltip('新建 Mission'));
    await tester.pumpAndSettle();
    await tester.enterText(find.byType(TextFormField).first, 'Draft');
    await tester.tap(find.byTooltip('关闭'));
    await tester.pumpAndSettle();
    await tester.tap(find.byTooltip('新建 Mission'));
    await tester.pumpAndSettle();
    expect(find.text('Draft'), findsNothing);
    await tester.tap(find.byTooltip('关闭'));
    await tester.pumpAndSettle();

    // 0-Node Mission detail empty state
    backend.missions = const [MissionModel(id: 'M0', name: '空任务', nodes: [])];
    await ctrl.refreshMissions();
    await tester.pumpWidget(_chineseApp(
      home: MissionDetailScreen(controller: ctrl, missionId: 'M0'),
    ));
    await tester.pumpAndSettle();
    expect(find.text('该 Mission 暂无节点'), findsOneWidget);
  });

  testWidgets(
      'HomeShell shows SSH TOFU mismatch dialog with both fingerprints and reconnects on accept',
      (tester) async {
    final backend = FakeMuhoBackend()
      ..nextUntrustedHostKey = const HostKeyPromptModel(
        host: '100.64.0.12',
        port: 22,
        keyType: 'ssh-ed25519',
        fingerprintSha256: 'NEW_FP_BBBB',
        expectedSha256: 'OLD_FP_AAAA',
      );
    const profile = ServerProfileModel(
      id: 'srv_ssh',
      name: '家里 Mac',
      mode: TransportMode.sshTunnel,
      sshHost: '100.64.0.12',
      sshUsername: 'dev',
      hostKeySha256: 'OLD_FP_AAAA',
      credentialRef: 'srv_ssh',
    );
    final store = MemoryProfileStore(
      initialProfiles: [profile],
      initialActiveServerId: 'srv_ssh',
      initialSecrets: {
        SecretKeys.token('srv_ssh'): 'tok',
        SecretKeys.sshPem('srv_ssh'): 'PEM',
      },
    );
    final ctrl = MuhoAppController(backend: backend, store: store);
    await ctrl.init();

    await tester.pumpWidget(_chineseApp(
      home: HomeShell(controller: ctrl, enableConnectivityListener: false),
    ));
    await tester.pumpAndSettle();

    expect(find.text('警告：SSH 主机指纹变更！'), findsOneWidget);
    expect(find.text('SHA256:OLD_FP_AAAA'), findsOneWidget);
    expect(find.text('SHA256:NEW_FP_BBBB'), findsOneWidget);

    await tester.tap(find.text('确认替换并继续'));
    await tester.pumpAndSettle();

    expect(ctrl.connectionState, ConnectionBannerState.connected);
    expect(ctrl.activeProfile?.hostKeySha256, 'NEW_FP_BBBB');
  });

  testWidgets(
      'CreateNode initialPrompt sendError preserves draft and warns user',
      (tester) async {
    final backend = FakeMuhoBackend()
      ..failNextCreateSend = true
      ..missions = const [
        MissionModel(
          id: 'M1',
          name: 'M1',
          nodes: [
            NodeModel(
              id: 'existing',
              displayName: 'existing',
              missionId: 'M1',
              workspacePath: '/repo',
            ),
          ],
        ),
      ];
    const profile = ServerProfileModel(
      id: 'srv_m1',
      name: 'Hub',
      mode: TransportMode.direct,
      url: 'https://hub.ts.net:3721',
      credentialRef: 'srv_m1',
    );
    final store = MemoryProfileStore(
      initialProfiles: [profile],
      initialActiveServerId: 'srv_m1',
      initialSecrets: {SecretKeys.token('srv_m1'): 'tok'},
    );
    final ctrl = MuhoAppController(backend: backend, store: store);
    await ctrl.init();

    await tester.pumpWidget(_chineseApp(
      home: MissionDetailScreen(controller: ctrl, missionId: 'M1'),
    ));
    await tester.pumpAndSettle();

    await tester.tap(find.text('创建节点'));
    await tester.pumpAndSettle();

    await tester.enterText(
      find.widgetWithText(TextFormField, '节点 ID *'),
      'node_retry',
    );
    await tester.enterText(
      find.widgetWithText(TextFormField, '首条任务指令（可选，建完自动派活）'),
      '请保留我这段中文草稿',
    );
    await tester.pump();
    await tester.tap(find.text('创建节点并派发任务'));
    await tester.pumpAndSettle();

    expect(ctrl.draftFor('M1', 'node_retry'), '请保留我这段中文草稿');
    expect(find.byType(NodeTerminalScreen), findsOneWidget);
    expect(find.text('请保留我这段中文草稿'), findsOneWidget);
  });

  testWidgets(
      'Terminal handles split multi-byte UTF-8 across frames and reconnects on stream onDone',
      (tester) async {
    final backend = FakeMuhoBackend();
    final ctrl = MuhoAppController(backend: backend, store: MemoryProfileStore());
    const node = NodeModel(
      id: 'n1',
      displayName: 'n1',
      missionId: 'M1',
      hcStatus: 'working',
      hcLive: true,
    );

    await tester.pumpWidget(_chineseApp(
      home: NodeTerminalScreen(
        controller: ctrl,
        missionId: 'M1',
        initialNode: node,
      ),
    ));
    await tester.pumpAndSettle();

    // Split '中文测试' UTF-8 bytes mid-character across two binary frames
    final bytes = utf8.encode('中文测试');
    final firstHalf = bytes.sublist(0, 4); // 3 bytes for '中' + 1st byte of '文'
    final secondHalf = bytes.sublist(4);
    backend.latestTerminalController!.add(TerminalOutputEvent(firstHalf));
    backend.latestTerminalController!.add(TerminalOutputEvent(secondHalf));
    await tester.pump();

    final termView = tester.widget<TerminalView>(find.byType(TerminalView));
    final rendered = termView.terminal.buffer.getText();
    expect(rendered, contains('中文测试'));
    expect(rendered, isNot(contains('\uFFFD')));

    // Closing the stream unexpectedly (onDone without TerminalClosedEvent) MUST schedule reconnect!
    final beforeAttachCount = backend.terminalAttachCount;
    await backend.latestTerminalController!.close();
    await tester.pump();
    expect(find.textContaining('终端流已中断'), findsOneWidget);

    // Advance 2 seconds so 1s backoff fires, then pump microtasks after `_termSub.cancel()`
    await tester.pump(const Duration(seconds: 2));
    await tester.pump();
    expect(backend.terminalAttachCount, greaterThan(beforeAttachCount));
  });

  testWidgets('Offline machine telemetry displays offline status and error',
      (tester) async {
    final backend = FakeMuhoBackend()
      ..nextTelemetryOffline = true
      ..machines = const [
        MachineModel(
          name: 'gpu-box',
          isHub: false,
          state: 'unreachable',
          why: 'SSH timeout',
        ),
      ];
    const profile = ServerProfileModel(
      id: 'srv_1',
      name: 'Hub',
      mode: TransportMode.direct,
      url: 'https://hub.ts.net:3721',
      credentialRef: 'srv_1',
    );
    final store = MemoryProfileStore(
      initialProfiles: [profile],
      initialActiveServerId: 'srv_1',
      initialSecrets: {SecretKeys.token('srv_1'): 'tok'},
    );
    final ctrl = MuhoAppController(backend: backend, store: store);
    await ctrl.init();

    await tester.pumpWidget(_chineseApp(
      home: Scaffold(
        body: MachinesTab(controller: ctrl, onGoServers: () {}),
      ),
    ));
    await tester.pumpAndSettle();

    await tester.tap(find.text('硬件遥测'));
    await tester.pumpAndSettle();

    expect(find.text('该执行机当前离线或不可达'), findsOneWidget);
    expect(find.text('SSH handshake timeout to worker'), findsOneWidget);
  });

  test('checkAuthRevoked transitions global controller state on AUTH_REVOKED',
      () {
    final ctrl = MuhoAppController(
      backend: FakeMuhoBackend(),
      store: MemoryProfileStore(),
    );
    expect(ctrl.checkAuthRevoked(Exception('network timeout')), isFalse);
    expect(ctrl.connectionState, ConnectionBannerState.disconnected);

    expect(ctrl.checkAuthRevoked(Exception('AUTH_REVOKED:token revoked')), isTrue);
    expect(ctrl.connectionState, ConnectionBannerState.authRevoked);
  });
}
