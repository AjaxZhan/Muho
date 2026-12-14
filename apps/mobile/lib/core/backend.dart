import 'models.dart';

/// Abstract backend boundary between Flutter UI and Rust `muho_mobile_ffi`.
/// Enables deterministic Widget/integration testing with a fake backend alongside
/// the real FRB v2 Rust implementation (`RustMuhoBackend`).
abstract class MuhoBackend {
  Future<({String privatePem, String publicKey})> generateSshKeypair(
      String comment);

  Future<({String url, String serverId, String? displayName, String? tlsSha256})>
      parsePairingCode(String uri);

  Future<PairResultModel> pairDirectServer({
    required String pairingUri,
    required String clientName,
    required String clientMachineId,
  });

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
  });

  Future<ServerConnectOutcomeModel> connectDirectServer({
    required String serverId,
    required String url,
    String? tlsSha256,
    required String bearerToken,
  });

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
  });

  Future<void> disconnectActiveServer();

  Future<ConnectionBannerState> pokeActiveReconnect();

  Future<ConnectionBannerState> getConnectionState();

  Future<String> exportDiagLogs();

  Future<void> clearDiagLogs();

  Future<({List<MachineModel> machines, String? serverDisplayName})>
      fetchMachines({bool refresh = false});

  Future<void> reconnectMachine(String name);

  Future<TelemetryModel> fetchMachineTelemetry(String name);

  Future<List<MissionModel>> fetchMissions();

  Future<MissionModel> fetchMission(String missionId);

  Future<MissionModel> createMission({
    required String id,
    required String name,
    required String background,
  });

  Future<void> reconcileMission(String missionId);

  Future<CreateNodeOptionsModel> fetchCreateNodeOptions();

  Future<DirListingModel> fetchRemoteDirs({
    required String machine,
    String? path,
  });

  Future<CreateNodeResultModel> createNodeAndSend(CreateNodeInput input);

  Future<void> deleteNode({
    required String missionId,
    required String nodeId,
    bool killTerminal = true,
  });

  Future<void> resumeNode({
    required String missionId,
    required String nodeId,
  });

  Future<void> ensureNodeAlive({
    required String missionId,
    required String nodeId,
  });

  Future<SendReceiptModel> sendNodeTask({
    required String missionId,
    required String nodeId,
    required String content,
    bool urgent = false,
  });

  Future<String> execTerminalCommand({
    required String missionId,
    required String nodeId,
    required String command,
  });

  Future<String> readTerminalSnapshot({
    required String missionId,
    required String nodeId,
    int lines = 200,
  });

  Stream<TerminalStreamEvent> attachTerminal({
    required String sessionId,
    required String missionId,
    required String nodeId,
    required int cols,
    required int rows,
    required bool observe,
    required String windowId,
  });

  Future<void> terminalInput(String sessionId, String data);

  Future<void> terminalTakeover(String sessionId, int cols, int rows);

  Future<void> terminalRelease(String sessionId);

  Future<void> terminalResize(String sessionId, int cols, int rows);

  Future<void> terminalClose(String sessionId);

  Stream<MissionStreamEvent> subscribeMissionEvents({
    required String missionId,
    required String streamId,
  });

  Future<void> unsubscribeMissionEvents(String streamId);
}
