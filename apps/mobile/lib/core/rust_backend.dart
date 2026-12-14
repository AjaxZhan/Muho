import '../src/rust/api/muho.dart' as frb;
import 'backend.dart';
import 'models.dart';

/// Production `MuhoBackend` wired directly to `crates/muho-client-core` via
/// `flutter_rust_bridge` v2 (`muho_mobile_ffi`).
class RustMuhoBackend implements MuhoBackend {
  @override
  Future<({String privatePem, String publicKey})> generateSshKeypair(
      String comment) async {
    final res = await frb.generateSshKeypair(comment: comment);
    return (privatePem: res.privatePem, publicKey: res.publicKey);
  }

  @override
  Future<({String url, String serverId, String? displayName, String? tlsSha256})>
      parsePairingCode(String uri) async {
    final res = await frb.parsePairingCode(uri: uri);
    return (
      url: res.url,
      serverId: res.serverId,
      displayName: res.displayName,
      tlsSha256: res.tlsSha256,
    );
  }

  @override
  Future<PairResultModel> pairDirectServer({
    required String pairingUri,
    required String clientName,
    required String clientMachineId,
  }) async {
    final res = await frb.pairDirectServer(
      pairingUri: pairingUri,
      clientName: clientName,
      clientMachineId: clientMachineId,
    );
    return _mapPair(res);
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
    final res = await frb.pairSshServer(
      args: frb.SshPairArgs(
        host: host,
        port: port,
        username: username,
        remotePort: remotePort,
        authKind: authKind == SshAuthKind.key ? 'key' : 'password',
        privatePem: privatePem,
        passphrase: passphrase,
        password: password,
        hostKeySha256: hostKeySha256,
        clientName: clientName,
        clientMachineId: clientMachineId,
      ),
    );
    return switch (res) {
      frb.SshPairOutcomeDto_Paired(:final field0) =>
        SshPairOutcomeModel(paired: _mapPair(field0)),
      frb.SshPairOutcomeDto_HostKeyUntrusted(:final field0) =>
        SshPairOutcomeModel(untrustedHostKey: _mapHostKey(field0)),
    };
  }

  @override
  Future<ServerConnectOutcomeModel> connectDirectServer({
    required String serverId,
    required String url,
    String? tlsSha256,
    required String bearerToken,
  }) async {
    final res = await frb.connectDirectServer(
      serverId: serverId,
      url: url,
      tlsSha256: tlsSha256,
      bearerToken: bearerToken,
    );
    return _mapConnectOutcome(res);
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
    final res = await frb.connectSshServer(
      args: frb.SshConnectArgs(
        serverId: serverId,
        host: host,
        port: port,
        username: username,
        remotePort: remotePort,
        authKind: authKind == SshAuthKind.key ? 'key' : 'password',
        privatePem: privatePem,
        passphrase: passphrase,
        password: password,
        hostKeySha256: hostKeySha256,
        bearerToken: bearerToken,
      ),
    );
    return _mapConnectOutcome(res);
  }

  @override
  Future<void> disconnectActiveServer() => frb.disconnectActiveServer();

  @override
  Future<ConnectionBannerState> pokeActiveReconnect() async =>
      parseConnectionState(await frb.pokeActiveReconnect());

  @override
  Future<ConnectionBannerState> getConnectionState() async =>
      parseConnectionState(await frb.getConnectionState());

  @override
  Future<String> exportDiagLogs() => frb.exportDiagLogs();

  @override
  Future<void> clearDiagLogs() => frb.clearDiagLogs();

  @override
  Future<({List<MachineModel> machines, String? serverDisplayName})>
      fetchMachines({bool refresh = false}) async {
    final res = await frb.fetchMachines(refresh: refresh);
    return (
      machines: res.machines
          .map(
            (m) => MachineModel(
              name: m.name,
              isHub: m.isHub,
              state: m.state,
              host: m.host,
              platform: m.platform,
              hcVersion: m.hcVersion,
              why: m.why,
              homeDir: m.homeDir,
              installedHarnesses: m.installedHarnesses,
              activeNodeCount: m.activeNodeCount,
              totalNodeCount: m.totalNodeCount,
            ),
          )
          .toList(),
      serverDisplayName: res.serverDisplayName,
    );
  }

  @override
  Future<void> reconnectMachine(String name) =>
      frb.reconnectMachine(name: name);

  @override
  Future<TelemetryModel> fetchMachineTelemetry(String name) async {
    final t = await frb.fetchMachineTelemetry(name: name);
    return TelemetryModel(
      machine: t.machine,
      online: t.online,
      error: t.error,
      hostname: t.hostname,
      osName: t.osName,
      cpuModel: t.cpuModel,
      cpuCores: t.cpuCores,
      cpuUsagePercent: t.cpuUsagePercent,
      memUsedBytes: t.memUsedBytes?.toInt(),
      memTotalBytes: t.memTotalBytes?.toInt(),
      memUsagePercent: t.memUsagePercent,
      gpus: t.gpus
          .map(
            (g) => GpuModel(
              name: g.name,
              utilizationPercent: g.utilizationPercent,
              memoryUsedBytes: g.memoryUsedBytes?.toInt(),
              memoryTotalBytes: g.memoryTotalBytes?.toInt(),
              temperatureC: g.temperatureC,
            ),
          )
          .toList(),
    );
  }

  @override
  Future<List<MissionModel>> fetchMissions() async {
    final list = await frb.fetchMissions();
    return list.map(_mapMission).toList();
  }

  @override
  Future<MissionModel> fetchMission(String missionId) async =>
      _mapMission(await frb.fetchMission(missionId: missionId));

  @override
  Future<MissionModel> createMission({
    required String id,
    required String name,
    required String background,
  }) async =>
      _mapMission(
        await frb.createMission(id: id, name: name, background: background),
      );

  @override
  Future<void> reconcileMission(String missionId) =>
      frb.reconcileMission(missionId: missionId);

  @override
  Future<CreateNodeOptionsModel> fetchCreateNodeOptions() async {
    final opts = await frb.fetchCreateNodeOptions();
    return CreateNodeOptionsModel(
      harnesses: opts.harnesses,
      models: opts.models
          .map(
            (m) => ModelOptionModel(
              id: m.id,
              client: m.client,
              modelName: m.modelName,
              effort: m.effort,
            ),
          )
          .toList(),
      defaultClient: opts.defaultClient,
      defaultModel: opts.defaultModel,
      defaultEffort: opts.defaultEffort,
    );
  }

  @override
  Future<DirListingModel> fetchRemoteDirs({
    required String machine,
    String? path,
  }) async {
    final res = await frb.fetchRemoteDirs(machine: machine, path: path);
    return DirListingModel(
      machine: res.machine,
      path: res.path,
      parent: res.parent,
      home: res.home,
      dirs: res.dirs
          .map(
            (d) => DirEntryModel(
              name: d.name,
              path: d.path,
              accessible: d.accessible,
            ),
          )
          .toList(),
    );
  }

  @override
  Future<CreateNodeResultModel> createNodeAndSend(CreateNodeInput input) async {
    final res = await frb.createNodeAndSend(
      args: frb.CreateNodeArgs(
        missionId: input.missionId,
        id: input.id,
        name: input.name,
        description: input.description,
        parent: input.parent,
        machine: input.machine,
        workspacePath: input.workspacePath,
        useGitWorktree: input.useGitWorktree,
        isPureTerminal: input.isPureTerminal,
        agentClient: input.agentClient,
        agentRole: input.agentRole,
        agentModel: input.agentModel,
        agentEffort: input.agentEffort,
        startupCmd: input.startupCmd,
        initialPrompt: input.initialPrompt,
      ),
    );
    return CreateNodeResultModel(
      nodeId: res.nodeId,
      spawnOk: res.spawnOk,
      reconcileState: res.reconcileState,
      messageId: res.messageId,
      sendStatus: res.sendStatus,
      sendError: res.sendError,
    );
  }

  @override
  Future<void> deleteNode({
    required String missionId,
    required String nodeId,
    bool killTerminal = true,
  }) =>
      frb.deleteNode(
        missionId: missionId,
        nodeId: nodeId,
        killTerminal: killTerminal,
      );

  @override
  Future<void> resumeNode({
    required String missionId,
    required String nodeId,
  }) =>
      frb.resumeNode(missionId: missionId, nodeId: nodeId);

  @override
  Future<void> ensureNodeAlive({
    required String missionId,
    required String nodeId,
  }) =>
      frb.ensureNodeAlive(missionId: missionId, nodeId: nodeId);

  @override
  Future<SendReceiptModel> sendNodeTask({
    required String missionId,
    required String nodeId,
    required String content,
    bool urgent = false,
  }) async {
    final r = await frb.sendNodeTask(
      missionId: missionId,
      nodeId: nodeId,
      content: content,
      urgent: urgent,
    );
    return SendReceiptModel(
      messageId: r.messageId,
      status: r.status,
      deliveryMode: r.deliveryMode,
    );
  }

  @override
  Future<String> execTerminalCommand({
    required String missionId,
    required String nodeId,
    required String command,
  }) =>
      frb.execTerminalCommand(
        missionId: missionId,
        nodeId: nodeId,
        command: command,
      );

  @override
  Future<String> readTerminalSnapshot({
    required String missionId,
    required String nodeId,
    int lines = 200,
  }) =>
      frb.readTerminalSnapshot(
        missionId: missionId,
        nodeId: nodeId,
        lines: lines,
      );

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
    return frb
        .attachTerminal(
          sessionId: sessionId,
          missionId: missionId,
          nodeId: nodeId,
          cols: cols,
          rows: rows,
          observe: observe,
          windowId: windowId,
        )
        .map(
          (ev) => switch (ev) {
            frb.TerminalEventDto_Attached(
              :final terminal,
              :final observe,
              :final cols,
              :final rows
            ) =>
              TerminalAttachedEvent(
                terminal: terminal,
                observe: observe,
                cols: cols,
                rows: rows,
              ),
            frb.TerminalEventDto_Output(:final data) =>
              TerminalOutputEvent(data),
            frb.TerminalEventDto_Mode(:final observe) =>
              TerminalModeEvent(observe),
            frb.TerminalEventDto_Resize(:final cols, :final rows) =>
              TerminalResizeEvent(cols, rows),
            frb.TerminalEventDto_Closed(:final reason) =>
              TerminalClosedEvent(reason),
            frb.TerminalEventDto_Error(:final message) =>
              TerminalErrorEvent(message),
            frb.TerminalEventDto_AuthRevoked() =>
              const TerminalAuthRevokedEvent(),
          },
        );
  }

  @override
  Future<void> terminalInput(String sessionId, String data) =>
      frb.terminalInput(sessionId: sessionId, data: data);

  @override
  Future<void> terminalTakeover(String sessionId, int cols, int rows) =>
      frb.terminalTakeover(sessionId: sessionId, cols: cols, rows: rows);

  @override
  Future<void> terminalRelease(String sessionId) =>
      frb.terminalRelease(sessionId: sessionId);

  @override
  Future<void> terminalResize(String sessionId, int cols, int rows) =>
      frb.terminalResize(sessionId: sessionId, cols: cols, rows: rows);

  @override
  Future<void> terminalClose(String sessionId) =>
      frb.terminalClose(sessionId: sessionId);

  @override
  Stream<MissionStreamEvent> subscribeMissionEvents({
    required String missionId,
    required String streamId,
  }) {
    return frb
        .subscribeMissionEvents(missionId: missionId, streamId: streamId)
        .map(
          (ev) => MissionStreamEvent(
            eventType: ev.eventType,
            nodeId: ev.nodeId,
            authRevoked: ev.authRevoked,
            closedReason: ev.closedReason,
          ),
        );
  }

  @override
  Future<void> unsubscribeMissionEvents(String streamId) =>
      frb.unsubscribeMissionEvents(streamId: streamId);

  PairResultModel _mapPair(frb.PairOutcomeDto p) => PairResultModel(
        tokenId: p.tokenId,
        clientToken: p.clientToken,
        serverId: p.serverId,
        machineId: p.machineId,
        displayName: p.displayName,
        url: p.url,
        tlsSha256: p.tlsSha256,
        hostKeySha256: p.hostKeySha256,
      );

  HostKeyPromptModel _mapHostKey(frb.HostKeyPromptDto h) => HostKeyPromptModel(
        host: h.host,
        port: h.port,
        keyType: h.keyType,
        fingerprintSha256: h.fingerprintSha256,
        expectedSha256: h.expectedSha256,
      );

  ServerConnectOutcomeModel _mapConnectOutcome(
      frb.ServerConnectOutcomeDto res) {
    return switch (res) {
      frb.ServerConnectOutcomeDto_Connected(
        :final displayName,
        :final version,
        :final hcConnected
      ) =>
        ServerConnectOutcomeModel(
          connected: true,
          displayName: displayName,
          version: version,
          hcConnected: hcConnected,
        ),
      frb.ServerConnectOutcomeDto_HostKeyUntrusted(:final field0) =>
        ServerConnectOutcomeModel(untrustedHostKey: _mapHostKey(field0)),
      frb.ServerConnectOutcomeDto_AuthRevoked(:final message) =>
        ServerConnectOutcomeModel(authRevokedMessage: message),
    };
  }

  MissionModel _mapMission(frb.MissionDto m) => MissionModel(
        id: m.id,
        name: m.name,
        status: m.status,
        background: m.background,
        nodes: m.nodes
            .map(
              (n) => NodeModel(
                id: n.id,
                displayName: n.displayName,
                missionId: n.missionId,
                parent: n.parent,
                description: n.description,
                machine: n.machine,
                space: n.space,
                tag: n.tag,
                address: n.address,
                workspacePath: n.workspacePath,
                effectivePath: n.effectivePath,
                isPureTerminal: n.isPureTerminal,
                agentClient: n.agentClient,
                agentRole: n.agentRole,
                agentModel: n.agentModel,
                runningApp: n.runningApp,
                agentLost: n.agentLost,
                reconcileState: n.reconcileState,
                hcStatus: n.hcStatus,
                hcLive: n.hcLive,
                queuedMessages: n.queuedMessages,
              ),
            )
            .toList(),
      );
}
