import 'dart:math';

import 'package:flutter_secure_storage/flutter_secure_storage.dart';

import 'models.dart';

String generateRandomId(String prefix, [int bytes = 8]) {
  final rng = Random.secure();
  final buf = StringBuffer(prefix);
  buf.write('_');
  for (var i = 0; i < bytes; i++) {
    buf.write(rng.nextInt(256).toRadixString(16).padLeft(2, '0'));
  }
  return buf.toString();
}

/// Secure persistence for Server Profiles, revocable `client_token`s, SSH keys, and stable client IDs.
/// Strictly distinguishes missing entries from corrupt JSON and NEVER overwrites corrupt data with `[]`
/// (LESSONS_LEARNED.md §2.2).
abstract class ProfileStore {
  Future<String> getOrCreateClientMachineId();
  Future<String> getOrCreateWindowId();
  Future<List<ServerProfileModel>> loadProfiles();
  Future<void> saveProfiles(List<ServerProfileModel> profiles);
  Future<String?> loadActiveServerId();
  Future<void> saveActiveServerId(String? serverId);
  Future<String?> readSecret(String key);
  Future<void> writeSecret(String key, String value);
  Future<void> deleteSecret(String key);
  Future<void> clearAllCorruptStorage();
}

class SecureProfileStore implements ProfileStore {
  static const _kProfiles = 'muho_server_profiles_v1';
  static const _kActiveServerId = 'muho_active_server_id_v1';
  static const _kClientMachineId = 'muho_client_machine_id_v1';
  static const _kWindowId = 'muho_mobile_window_id_v1';

  final FlutterSecureStorage _storage;

  SecureProfileStore([FlutterSecureStorage? storage])
      : _storage = storage ??
            const FlutterSecureStorage(
              aOptions: AndroidOptions(encryptedSharedPreferences: true),
              iOptions: IOSOptions(
                accessibility: KeychainAccessibility.first_unlock_this_device,
              ),
            );

  static String _randomHex(int bytes) {
    final rng = Random.secure();
    final buf = StringBuffer();
    for (var i = 0; i < bytes; i++) {
      buf.write(rng.nextInt(256).toRadixString(16).padLeft(2, '0'));
    }
    return buf.toString();
  }

  @override
  Future<String> getOrCreateClientMachineId() async {
    final existing = await _storage.read(key: _kClientMachineId);
    if (existing != null && existing.trim().isNotEmpty) return existing;
    final fresh = 'mob_${_randomHex(10)}';
    await _storage.write(key: _kClientMachineId, value: fresh);
    return fresh;
  }

  @override
  Future<String> getOrCreateWindowId() async {
    final existing = await _storage.read(key: _kWindowId);
    if (existing != null && existing.trim().isNotEmpty) return existing;
    final fresh = 'mob_win_${_randomHex(8)}';
    await _storage.write(key: _kWindowId, value: fresh);
    return fresh;
  }

  @override
  Future<List<ServerProfileModel>> loadProfiles() async {
    final raw = await _storage.read(key: _kProfiles);
    if (raw == null || raw.trim().isEmpty) return const [];
    // Throws FormatException on corruption so caller can warn user instead of wiping!
    return ServerProfileModel.decodeList(raw);
  }

  @override
  Future<void> saveProfiles(List<ServerProfileModel> profiles) async {
    await _storage.write(
      key: _kProfiles,
      value: ServerProfileModel.encodeList(profiles),
    );
  }

  @override
  Future<String?> loadActiveServerId() => _storage.read(key: _kActiveServerId);

  @override
  Future<void> saveActiveServerId(String? serverId) async {
    if (serverId == null || serverId.isEmpty) {
      await _storage.delete(key: _kActiveServerId);
    } else {
      await _storage.write(key: _kActiveServerId, value: serverId);
    }
  }

  @override
  Future<String?> readSecret(String key) => _storage.read(key: key);

  @override
  Future<void> writeSecret(String key, String value) =>
      _storage.write(key: key, value: value);

  @override
  Future<void> deleteSecret(String key) => _storage.delete(key: key);

  @override
  Future<void> clearAllCorruptStorage() => _storage.deleteAll();
}

/// In-memory ProfileStore for fast deterministic Widget tests.
class MemoryProfileStore implements ProfileStore {
  final Map<String, String> _secrets = {};
  List<ServerProfileModel> _profiles = [];
  String? _activeServerId;
  final String _clientMachineId = 'mob_test_1';
  final String _windowId = 'mob_win_test_1';

  MemoryProfileStore({
    List<ServerProfileModel>? initialProfiles,
    String? initialActiveServerId,
    Map<String, String>? initialSecrets,
  }) {
    if (initialProfiles != null) _profiles = List.of(initialProfiles);
    _activeServerId = initialActiveServerId;
    if (initialSecrets != null) _secrets.addAll(initialSecrets);
  }

  @override
  Future<String> getOrCreateClientMachineId() async => _clientMachineId;

  @override
  Future<String> getOrCreateWindowId() async => _windowId;

  @override
  Future<List<ServerProfileModel>> loadProfiles() async => List.of(_profiles);

  @override
  Future<void> saveProfiles(List<ServerProfileModel> profiles) async {
    _profiles = List.of(profiles);
  }

  @override
  Future<String?> loadActiveServerId() async => _activeServerId;

  @override
  Future<void> saveActiveServerId(String? serverId) async {
    _activeServerId = serverId;
  }

  @override
  Future<String?> readSecret(String key) async => _secrets[key];

  @override
  Future<void> writeSecret(String key, String value) async {
    _secrets[key] = value;
  }

  @override
  Future<void> deleteSecret(String key) async {
    _secrets.remove(key);
  }

  @override
  Future<void> clearAllCorruptStorage() async {
    _profiles.clear();
    _secrets.clear();
    _activeServerId = null;
  }
}

/// Secret key naming helpers (never stored in plain profile JSON).
class SecretKeys {
  static String token(String credRef) => 'muho_tok_$credRef';
  static String sshPem(String credRef) => 'muho_ssh_pem_$credRef';
  static String sshPassphrase(String credRef) => 'muho_ssh_pp_$credRef';
  static String sshPassword(String credRef) => 'muho_ssh_pw_$credRef';
  static const defaultSshPrivatePem = 'muho_default_ed25519_pem';
  static const defaultSshPublicKey = 'muho_default_ed25519_pub';
}
