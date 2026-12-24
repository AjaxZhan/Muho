import 'dart:async';

import 'package:flutter/foundation.dart';

import 'backend.dart';
import 'models.dart';
import 'storage.dart';
import 'strings.dart';

enum AppLanguage { system, en, zh }

class LanguagePreference extends ValueNotifier<AppLanguage> {
  static const _key = 'muho_mobile_language_v1';
  final ProfileStore _store;

  LanguagePreference(this._store) : super(AppLanguage.system);

  Future<void> restore() async {
    try {
      final saved = await _store.readSecret(_key);
      value = AppLanguage.values
              .where((language) => language.name == saved)
              .firstOrNull ??
          AppLanguage.system;
    } catch (_) {
      // A preference read failure should never trigger a profile reset.
      value = AppLanguage.system;
    }
  }

  Future<void> save(AppLanguage language) async {
    await _store.writeSecret(_key, language.name);
    value = language;
  }
}

class ProtectedStorageError extends StateError {
  ProtectedStorageError() : super(MuhoStrings.en.storageProtected);
}

/// Central reactive controller for Muho Mobile MVP:
/// manages Server Profiles, active connection state, subway reconnects,
/// Missions, Machines, and draft preservation across network drops.
class MuhoAppController extends ChangeNotifier {
  final MuhoBackend backend;
  final ProfileStore store;
  late final language = LanguagePreference(store);

  @override
  void dispose() {
    language.dispose();
    super.dispose();
  }

  bool initialized = false;
  String clientMachineId = '';
  String windowId = '';

  List<ServerProfileModel> profiles = const [];
  String? activeProfileId;
  ConnectionBannerState connectionState = ConnectionBannerState.disconnected;
  LocalizedMessage? bannerError;
  LocalizedMessage? storageCorruptionError;
  String? serverDisplayName;
  String? serverVersion;

  /// Pending SSH TOFU host-key confirmation triggered by `selectServer` (e.g. cold start / AppBar switch).
  HostKeyPromptModel? pendingHostKeyPrompt;
  String? pendingHostKeyProfileId;

  /// Monotonically incremented whenever a server connection is established or recovered,
  /// allowing active terminal & mission event screens to re-attach immediately.
  int reconnectNonce = 0;

  List<MissionModel> missions = const [];
  List<MachineModel> machines = const [];
  bool loadingMissions = false;
  bool loadingMachines = false;
  bool reconnecting = false;

  /// Draft task prompts keyed by "$missionId:$nodeId" — NEVER wiped on subway timeout.
  final Map<String, String> _taskDrafts = {};

  /// Monotonic generation token to discard stale responses when rapidly switching Servers.
  int _serverEpoch = 0;

  MuhoAppController({
    required this.backend,
    required this.store,
  });

  ServerProfileModel? get activeProfile {
    if (activeProfileId == null) return null;
    for (final p in profiles) {
      if (p.id == activeProfileId) return p;
    }
    return null;
  }

  String draftFor(String missionId, String nodeId) =>
      _taskDrafts['$missionId:$nodeId'] ?? '';

  void setDraft(String missionId, String nodeId, String text) {
    final key = '$missionId:$nodeId';
    if (text.isEmpty) {
      _taskDrafts.remove(key);
    } else {
      _taskDrafts[key] = text;
    }
  }

  void clearDraft(String missionId, String nodeId) {
    _taskDrafts.remove('$missionId:$nodeId');
  }

  Future<void> init() async {
    LocalizedMessage? corruption;
    try {
      clientMachineId = await store.getOrCreateClientMachineId();
    } catch (e) {
      clientMachineId = generateRandomId('mob_ephemeral', 6);
      corruption = (strings) => strings.secureReadFailed(e);
    }
    try {
      windowId = await store.getOrCreateWindowId();
    } catch (e) {
      windowId = generateRandomId('mob_win_ephemeral', 6);
      corruption ??= (strings) => strings.secureReadFailed(e);
    }

    try {
      profiles = await store.loadProfiles();
    } catch (e) {
      // Never wipe profiles on parse error (LESSONS_LEARNED §2.2)
      corruption = (strings) => strings.profilesFailed(e);
      profiles = const [];
    }

    String? savedActive;
    try {
      savedActive = await store.loadActiveServerId();
    } catch (e) {
      corruption ??= (strings) => strings.localReadFailed(e);
    }

    storageCorruptionError = corruption;
    initialized = true;
    notifyListeners();

    if (storageCorruptionError == null && profiles.isNotEmpty) {
      final targetId =
          profiles.any((p) => p.id == savedActive) ? savedActive! : profiles.first.id;
      await selectServer(targetId);
    }
  }

  /// Explicitly wipes corrupted local storage ONLY after user confirmation.
  Future<void> resetCorruptStorage() async {
    _serverEpoch++;
    await store.clearAllCorruptStorage();
    language.value = AppLanguage.system;
    clientMachineId = await store.getOrCreateClientMachineId();
    windowId = await store.getOrCreateWindowId();
    profiles = const [];
    activeProfileId = null;
    missions = const [];
    machines = const [];
    serverDisplayName = null;
    serverVersion = null;
    pendingHostKeyPrompt = null;
    pendingHostKeyProfileId = null;
    storageCorruptionError = null;
    connectionState = ConnectionBannerState.disconnected;
    bannerError = null;
    reconnecting = false;
    await backend.disconnectActiveServer();
    notifyListeners();
  }

  void clearPendingHostKeyPrompt() {
    if (pendingHostKeyPrompt != null || pendingHostKeyProfileId != null) {
      pendingHostKeyPrompt = null;
      pendingHostKeyProfileId = null;
      notifyListeners();
    }
  }

  void _guardAgainstCorruptStorage() {
    if (storageCorruptionError != null) {
      throw ProtectedStorageError();
    }
  }

  Future<({String privatePem, String publicKey})> getOrCreateDefaultSshKey() async {
    final existingPem = await store.readSecret(SecretKeys.defaultSshPrivatePem);
    final existingPub = await store.readSecret(SecretKeys.defaultSshPublicKey);
    if (existingPem != null &&
        existingPem.isNotEmpty &&
        existingPub != null &&
        existingPub.isNotEmpty) {
      return (privatePem: existingPem, publicKey: existingPub);
    }
    final generated = await backend.generateSshKeypair('muho-mobile@$clientMachineId');
    await store.writeSecret(SecretKeys.defaultSshPrivatePem, generated.privatePem);
    await store.writeSecret(SecretKeys.defaultSshPublicKey, generated.publicKey);
    return generated;
  }

  Future<void> addAndSelectProfile({
    required ServerProfileModel profile,
    required String clientToken,
    String? sshPrivatePem,
    String? sshPassphrase,
    String? sshPassword,
  }) async {
    _guardAgainstCorruptStorage();
    await store.writeSecret(SecretKeys.token(profile.credentialRef), clientToken);
    if (sshPrivatePem != null && sshPrivatePem.isNotEmpty) {
      await store.writeSecret(SecretKeys.sshPem(profile.credentialRef), sshPrivatePem);
    }
    if (sshPassphrase != null && sshPassphrase.isNotEmpty) {
      await store.writeSecret(
          SecretKeys.sshPassphrase(profile.credentialRef), sshPassphrase);
    }
    if (sshPassword != null && sshPassword.isNotEmpty) {
      await store.writeSecret(
          SecretKeys.sshPassword(profile.credentialRef), sshPassword);
    }

    final next = [
      ...profiles.where((p) => p.id != profile.id),
      profile,
    ];
    await store.saveProfiles(next);
    profiles = next;
    notifyListeners();
    await selectServer(profile.id);
  }

  Future<void> updateProfileHostKey(String profileId, String fingerprintSha256) async {
    _guardAgainstCorruptStorage();
    final next = profiles
        .map((p) => p.id == profileId
            ? p.copyWith(hostKeySha256: fingerprintSha256)
            : p)
        .toList();
    await store.saveProfiles(next);
    profiles = next;
    notifyListeners();
  }

  Future<void> removeProfile(String profileId) async {
    _guardAgainstCorruptStorage();
    ServerProfileModel? removed;
    for (final p in profiles) {
      if (p.id == profileId) {
        removed = p;
        break;
      }
    }
    final next = profiles.where((p) => p.id != profileId).toList();
    await store.saveProfiles(next);
    profiles = next;

    if (removed != null) {
      await store.deleteSecret(SecretKeys.token(removed.credentialRef));
      await store.deleteSecret(SecretKeys.sshPem(removed.credentialRef));
      await store.deleteSecret(SecretKeys.sshPassphrase(removed.credentialRef));
      await store.deleteSecret(SecretKeys.sshPassword(removed.credentialRef));
    }

    if (activeProfileId == profileId) {
      _serverEpoch++;
      activeProfileId = null;
      missions = const [];
      machines = const [];
      serverDisplayName = null;
      serverVersion = null;
      connectionState = ConnectionBannerState.disconnected;
      bannerError = null;
      await backend.disconnectActiveServer();
      await store.saveActiveServerId(null);
      notifyListeners();
      if (profiles.isNotEmpty) {
        await selectServer(profiles.first.id);
      }
    } else {
      notifyListeners();
    }
  }

  Future<ServerConnectOutcomeModel> selectServer(String profileId) async {
    final profile = profiles.where((p) => p.id == profileId).firstOrNull;
    if (profile == null) {
      return const ServerConnectOutcomeModel(connected: false);
    }

    final epoch = ++_serverEpoch;
    activeProfileId = profileId;
    await store.saveActiveServerId(profileId);
    // Immediately clear stale cross-server state (LESSONS_LEARNED §1.1)
    missions = const [];
    machines = const [];
    serverDisplayName = profile.displayName;
    serverVersion = null;
    pendingHostKeyPrompt = null;
    pendingHostKeyProfileId = null;
    reconnecting = false;
    connectionState = ConnectionBannerState.connecting;
    bannerError = null;
    notifyListeners();

    final token = await store.readSecret(SecretKeys.token(profile.credentialRef));
    if (token == null || token.trim().isEmpty) {
      if (epoch != _serverEpoch) return const ServerConnectOutcomeModel();
      connectionState = ConnectionBannerState.authRevoked;
      bannerError = (strings) => strings.missingToken;
      notifyListeners();
      return const ServerConnectOutcomeModel(authRevokedMessage: '缺少客户端令牌');
    }

    try {
      ServerConnectOutcomeModel outcome;
      if (profile.mode == TransportMode.direct) {
        outcome = await backend.connectDirectServer(
          serverId: profile.id,
          url: profile.url ?? '',
          tlsSha256: profile.tlsSha256,
          bearerToken: token,
        );
      } else {
        final pem = profile.sshAuthKind == SshAuthKind.key
            ? await store.readSecret(SecretKeys.sshPem(profile.credentialRef))
            : null;
        final passphrase = profile.sshAuthKind == SshAuthKind.key
            ? await store
                .readSecret(SecretKeys.sshPassphrase(profile.credentialRef))
            : null;
        final password = profile.sshAuthKind == SshAuthKind.password
            ? await store
                .readSecret(SecretKeys.sshPassword(profile.credentialRef))
            : null;
        outcome = await backend.connectSshServer(
          serverId: profile.id,
          host: profile.sshHost ?? '',
          port: profile.sshPort,
          username: profile.sshUsername ?? '',
          remotePort: profile.remotePort,
          authKind: profile.sshAuthKind,
          privatePem: pem,
          passphrase: passphrase,
          password: password,
          hostKeySha256: profile.hostKeySha256,
          bearerToken: token,
        );
      }

      if (epoch != _serverEpoch) return outcome;

      if (outcome.connected) {
        connectionState = ConnectionBannerState.connected;
        serverDisplayName = outcome.displayName ?? profile.displayName ?? profile.name;
        serverVersion = outcome.version;
        bannerError = null;
        pendingHostKeyPrompt = null;
        pendingHostKeyProfileId = null;
        reconnectNonce++;
        notifyListeners();
        unawaited(refreshAll());
      } else if (outcome.authRevokedMessage != null) {
        connectionState = ConnectionBannerState.authRevoked;
        bannerError =
            (strings) => outcome.authRevokedMessage ?? strings.invalidToken;
        notifyListeners();
      } else if (outcome.untrustedHostKey != null) {
        connectionState = ConnectionBannerState.disconnected;
        bannerError = (strings) => strings.untrustedKey;
        pendingHostKeyPrompt = outcome.untrustedHostKey;
        pendingHostKeyProfileId = profile.id;
        notifyListeners();
      }
      return outcome;
    } catch (e) {
      if (epoch != _serverEpoch) return const ServerConnectOutcomeModel();
      _handleError(e);
      return const ServerConnectOutcomeModel(connected: false);
    }
  }

  /// Subway network restore & foreground resume hook.
  Future<void> pokeReconnect() async {
    if (activeProfile == null ||
        connectionState == ConnectionBannerState.authRevoked ||
        connectionState == ConnectionBannerState.connecting ||
        reconnecting) {
      return;
    }
    final epoch = _serverEpoch;
    reconnecting = true;
    connectionState = ConnectionBannerState.reconnecting;
    bannerError = (strings) => strings.reconnecting;
    notifyListeners();
    try {
      final st = await backend.pokeActiveReconnect();
      if (epoch != _serverEpoch) return;
      connectionState = st;
      if (st == ConnectionBannerState.connected) {
        bannerError = null;
        reconnectNonce++;
        notifyListeners();
        await refreshAll();
      } else if (st == ConnectionBannerState.authRevoked) {
        bannerError = (strings) => strings.tokenExpired;
        notifyListeners();
      }
    } catch (e) {
      if (epoch != _serverEpoch) return;
      // If active Rust client wasn't established yet (initial cold start offline), retry full selectServer
      if (e.toString().contains('尚未连接')) {
        reconnecting = false;
        final pid = activeProfileId;
        if (pid != null) {
          await selectServer(pid);
        }
        return;
      }
      _handleError(e);
    } finally {
      if (epoch == _serverEpoch) {
        reconnecting = false;
        notifyListeners();
      }
    }
  }

  Future<void> refreshAll({bool refreshMachines = false}) async {
    await Future.wait([
      refreshMissions(),
      this.refreshMachines(forceProbe: refreshMachines),
    ]);
  }

  Future<void> refreshMissions() async {
    if (activeProfile == null ||
        connectionState == ConnectionBannerState.authRevoked) {
      return;
    }
    final epoch = _serverEpoch;
    loadingMissions = true;
    notifyListeners();
    try {
      final list = await backend.fetchMissions();
      if (epoch != _serverEpoch) return;
      missions = list;
      connectionState = ConnectionBannerState.connected;
      bannerError = null;
    } catch (e) {
      if (epoch != _serverEpoch) return;
      _handleError(e);
    } finally {
      if (epoch == _serverEpoch) {
        loadingMissions = false;
        notifyListeners();
      }
    }
  }

  Future<MissionModel?> refreshMission(String missionId) async {
    if (activeProfile == null ||
        connectionState == ConnectionBannerState.authRevoked) {
      return null;
    }
    final epoch = _serverEpoch;
    try {
      final updated = await backend.fetchMission(missionId);
      if (epoch != _serverEpoch) return null;
      final idx = missions.indexWhere((m) => m.id == missionId);
      if (idx >= 0) {
        final copy = List<MissionModel>.of(missions);
        copy[idx] = updated;
        missions = copy;
      } else {
        missions = [...missions, updated];
      }
      connectionState = ConnectionBannerState.connected;
      bannerError = null;
      notifyListeners();
      return updated;
    } catch (e) {
      if (epoch == _serverEpoch) _handleError(e);
      return null;
    }
  }

  Future<void> refreshMachines({bool forceProbe = false}) async {
    if (activeProfile == null ||
        connectionState == ConnectionBannerState.authRevoked) {
      return;
    }
    final epoch = _serverEpoch;
    loadingMachines = true;
    notifyListeners();
    try {
      final res = await backend.fetchMachines(refresh: forceProbe);
      if (epoch != _serverEpoch) return;
      machines = res.machines;
      if (res.serverDisplayName != null &&
          res.serverDisplayName!.trim().isNotEmpty) {
        serverDisplayName = res.serverDisplayName;
      }
      connectionState = ConnectionBannerState.connected;
      bannerError = null;
    } catch (e) {
      if (epoch != _serverEpoch) return;
      _handleError(e);
    } finally {
      if (epoch == _serverEpoch) {
        loadingMachines = false;
        notifyListeners();
      }
    }
  }

  void markAuthRevokedFromStream([String? msg]) {
    connectionState = ConnectionBannerState.authRevoked;
    bannerError = (strings) => msg ?? strings.tokenRevoked;
    notifyListeners();
  }

  /// Inspects any direct `backend.*` error from screens and transitions global state to `authRevoked`
  /// whenever the server returns 401/revoked.
  bool checkAuthRevoked(Object err) {
    if (err.toString().contains('AUTH_REVOKED:')) {
      markAuthRevokedFromStream();
      return true;
    }
    return false;
  }

  void _handleError(Object e) {
    final msg = e.toString();
    if (msg.contains('CANCELLED:server_switched')) {
      return;
    }
    if (msg.contains('AUTH_REVOKED:')) {
      connectionState = ConnectionBannerState.authRevoked;
      bannerError = (strings) => strings.invalidOrRevoked;
    } else if (msg.contains('SSH_AUTH_FAILED:')) {
      connectionState = ConnectionBannerState.disconnected;
      bannerError = (_) => msg.replaceFirst('SSH_AUTH_FAILED:', '').trim();
    } else {
      connectionState = ConnectionBannerState.reconnecting;
      bannerError = (_) => msg;
    }
    notifyListeners();
  }
}
