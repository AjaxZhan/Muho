// GENERATED CODE - DO NOT MODIFY BY HAND
// coverage:ignore-file
// ignore_for_file: type=lint
// ignore_for_file: unused_element, deprecated_member_use, deprecated_member_use_from_same_package, use_function_type_syntax_for_parameters, unnecessary_const, avoid_init_to_null, invalid_override_different_default_values_named, prefer_expression_function_bodies, annotate_overrides, invalid_annotation_target, unnecessary_question_mark

part of 'muho.dart';

// **************************************************************************
// FreezedGenerator
// **************************************************************************

// dart format off
T _$identity<T>(T value) => value;

/// @nodoc
mixin _$ServerConnectOutcomeDto {
  @override
  bool operator ==(Object other) {
    return identical(this, other) ||
        (other.runtimeType == runtimeType && other is ServerConnectOutcomeDto);
  }

  @override
  int get hashCode => runtimeType.hashCode;

  @override
  String toString() {
    return 'ServerConnectOutcomeDto()';
  }
}

/// @nodoc
class $ServerConnectOutcomeDtoCopyWith<$Res> {
  $ServerConnectOutcomeDtoCopyWith(
      ServerConnectOutcomeDto _, $Res Function(ServerConnectOutcomeDto) __);
}

/// Adds pattern-matching-related methods to [ServerConnectOutcomeDto].
extension ServerConnectOutcomeDtoPatterns on ServerConnectOutcomeDto {
  /// A variant of `map` that fallback to returning `orElse`.
  ///
  /// It is equivalent to doing:
  /// ```dart
  /// switch (sealedClass) {
  ///   case final Subclass value:
  ///     return ...;
  ///   case _:
  ///     return orElse();
  /// }
  /// ```

  @optionalTypeArgs
  TResult maybeMap<TResult extends Object?>({
    TResult Function(ServerConnectOutcomeDto_Connected value)? connected,
    TResult Function(ServerConnectOutcomeDto_HostKeyUntrusted value)?
        hostKeyUntrusted,
    TResult Function(ServerConnectOutcomeDto_AuthRevoked value)? authRevoked,
    required TResult orElse(),
  }) {
    final _that = this;
    switch (_that) {
      case ServerConnectOutcomeDto_Connected() when connected != null:
        return connected(_that);
      case ServerConnectOutcomeDto_HostKeyUntrusted()
          when hostKeyUntrusted != null:
        return hostKeyUntrusted(_that);
      case ServerConnectOutcomeDto_AuthRevoked() when authRevoked != null:
        return authRevoked(_that);
      case _:
        return orElse();
    }
  }

  /// A `switch`-like method, using callbacks.
  ///
  /// Callbacks receives the raw object, upcasted.
  /// It is equivalent to doing:
  /// ```dart
  /// switch (sealedClass) {
  ///   case final Subclass value:
  ///     return ...;
  ///   case final Subclass2 value:
  ///     return ...;
  /// }
  /// ```

  @optionalTypeArgs
  TResult map<TResult extends Object?>({
    required TResult Function(ServerConnectOutcomeDto_Connected value)
        connected,
    required TResult Function(ServerConnectOutcomeDto_HostKeyUntrusted value)
        hostKeyUntrusted,
    required TResult Function(ServerConnectOutcomeDto_AuthRevoked value)
        authRevoked,
  }) {
    final _that = this;
    switch (_that) {
      case ServerConnectOutcomeDto_Connected():
        return connected(_that);
      case ServerConnectOutcomeDto_HostKeyUntrusted():
        return hostKeyUntrusted(_that);
      case ServerConnectOutcomeDto_AuthRevoked():
        return authRevoked(_that);
    }
  }

  /// A variant of `map` that fallback to returning `null`.
  ///
  /// It is equivalent to doing:
  /// ```dart
  /// switch (sealedClass) {
  ///   case final Subclass value:
  ///     return ...;
  ///   case _:
  ///     return null;
  /// }
  /// ```

  @optionalTypeArgs
  TResult? mapOrNull<TResult extends Object?>({
    TResult? Function(ServerConnectOutcomeDto_Connected value)? connected,
    TResult? Function(ServerConnectOutcomeDto_HostKeyUntrusted value)?
        hostKeyUntrusted,
    TResult? Function(ServerConnectOutcomeDto_AuthRevoked value)? authRevoked,
  }) {
    final _that = this;
    switch (_that) {
      case ServerConnectOutcomeDto_Connected() when connected != null:
        return connected(_that);
      case ServerConnectOutcomeDto_HostKeyUntrusted()
          when hostKeyUntrusted != null:
        return hostKeyUntrusted(_that);
      case ServerConnectOutcomeDto_AuthRevoked() when authRevoked != null:
        return authRevoked(_that);
      case _:
        return null;
    }
  }

  /// A variant of `when` that fallback to an `orElse` callback.
  ///
  /// It is equivalent to doing:
  /// ```dart
  /// switch (sealedClass) {
  ///   case Subclass(:final field):
  ///     return ...;
  ///   case _:
  ///     return orElse();
  /// }
  /// ```

  @optionalTypeArgs
  TResult maybeWhen<TResult extends Object?>({
    TResult Function(String serverId, String? displayName, String? version,
            bool hcConnected)?
        connected,
    TResult Function(HostKeyPromptDto field0)? hostKeyUntrusted,
    TResult Function(String message)? authRevoked,
    required TResult orElse(),
  }) {
    final _that = this;
    switch (_that) {
      case ServerConnectOutcomeDto_Connected() when connected != null:
        return connected(_that.serverId, _that.displayName, _that.version,
            _that.hcConnected);
      case ServerConnectOutcomeDto_HostKeyUntrusted()
          when hostKeyUntrusted != null:
        return hostKeyUntrusted(_that.field0);
      case ServerConnectOutcomeDto_AuthRevoked() when authRevoked != null:
        return authRevoked(_that.message);
      case _:
        return orElse();
    }
  }

  /// A `switch`-like method, using callbacks.
  ///
  /// As opposed to `map`, this offers destructuring.
  /// It is equivalent to doing:
  /// ```dart
  /// switch (sealedClass) {
  ///   case Subclass(:final field):
  ///     return ...;
  ///   case Subclass2(:final field2):
  ///     return ...;
  /// }
  /// ```

  @optionalTypeArgs
  TResult when<TResult extends Object?>({
    required TResult Function(String serverId, String? displayName,
            String? version, bool hcConnected)
        connected,
    required TResult Function(HostKeyPromptDto field0) hostKeyUntrusted,
    required TResult Function(String message) authRevoked,
  }) {
    final _that = this;
    switch (_that) {
      case ServerConnectOutcomeDto_Connected():
        return connected(_that.serverId, _that.displayName, _that.version,
            _that.hcConnected);
      case ServerConnectOutcomeDto_HostKeyUntrusted():
        return hostKeyUntrusted(_that.field0);
      case ServerConnectOutcomeDto_AuthRevoked():
        return authRevoked(_that.message);
    }
  }

  /// A variant of `when` that fallback to returning `null`
  ///
  /// It is equivalent to doing:
  /// ```dart
  /// switch (sealedClass) {
  ///   case Subclass(:final field):
  ///     return ...;
  ///   case _:
  ///     return null;
  /// }
  /// ```

  @optionalTypeArgs
  TResult? whenOrNull<TResult extends Object?>({
    TResult? Function(String serverId, String? displayName, String? version,
            bool hcConnected)?
        connected,
    TResult? Function(HostKeyPromptDto field0)? hostKeyUntrusted,
    TResult? Function(String message)? authRevoked,
  }) {
    final _that = this;
    switch (_that) {
      case ServerConnectOutcomeDto_Connected() when connected != null:
        return connected(_that.serverId, _that.displayName, _that.version,
            _that.hcConnected);
      case ServerConnectOutcomeDto_HostKeyUntrusted()
          when hostKeyUntrusted != null:
        return hostKeyUntrusted(_that.field0);
      case ServerConnectOutcomeDto_AuthRevoked() when authRevoked != null:
        return authRevoked(_that.message);
      case _:
        return null;
    }
  }
}

/// @nodoc

class ServerConnectOutcomeDto_Connected extends ServerConnectOutcomeDto {
  const ServerConnectOutcomeDto_Connected(
      {required this.serverId,
      this.displayName,
      this.version,
      required this.hcConnected})
      : super._();

  final String serverId;
  final String? displayName;
  final String? version;
  final bool hcConnected;

  /// Create a copy of ServerConnectOutcomeDto
  /// with the given fields replaced by the non-null parameter values.
  @JsonKey(includeFromJson: false, includeToJson: false)
  @pragma('vm:prefer-inline')
  $ServerConnectOutcomeDto_ConnectedCopyWith<ServerConnectOutcomeDto_Connected>
      get copyWith => _$ServerConnectOutcomeDto_ConnectedCopyWithImpl<
          ServerConnectOutcomeDto_Connected>(this, _$identity);

  @override
  bool operator ==(Object other) {
    return identical(this, other) ||
        (other.runtimeType == runtimeType &&
            other is ServerConnectOutcomeDto_Connected &&
            (identical(other.serverId, serverId) ||
                other.serverId == serverId) &&
            (identical(other.displayName, displayName) ||
                other.displayName == displayName) &&
            (identical(other.version, version) || other.version == version) &&
            (identical(other.hcConnected, hcConnected) ||
                other.hcConnected == hcConnected));
  }

  @override
  int get hashCode =>
      Object.hash(runtimeType, serverId, displayName, version, hcConnected);

  @override
  String toString() {
    return 'ServerConnectOutcomeDto.connected(serverId: $serverId, displayName: $displayName, version: $version, hcConnected: $hcConnected)';
  }
}

/// @nodoc
abstract mixin class $ServerConnectOutcomeDto_ConnectedCopyWith<$Res>
    implements $ServerConnectOutcomeDtoCopyWith<$Res> {
  factory $ServerConnectOutcomeDto_ConnectedCopyWith(
          ServerConnectOutcomeDto_Connected value,
          $Res Function(ServerConnectOutcomeDto_Connected) _then) =
      _$ServerConnectOutcomeDto_ConnectedCopyWithImpl;
  @useResult
  $Res call(
      {String serverId,
      String? displayName,
      String? version,
      bool hcConnected});
}

/// @nodoc
class _$ServerConnectOutcomeDto_ConnectedCopyWithImpl<$Res>
    implements $ServerConnectOutcomeDto_ConnectedCopyWith<$Res> {
  _$ServerConnectOutcomeDto_ConnectedCopyWithImpl(this._self, this._then);

  final ServerConnectOutcomeDto_Connected _self;
  final $Res Function(ServerConnectOutcomeDto_Connected) _then;

  /// Create a copy of ServerConnectOutcomeDto
  /// with the given fields replaced by the non-null parameter values.
  @pragma('vm:prefer-inline')
  $Res call({
    Object? serverId = null,
    Object? displayName = freezed,
    Object? version = freezed,
    Object? hcConnected = null,
  }) {
    return _then(ServerConnectOutcomeDto_Connected(
      serverId: null == serverId
          ? _self.serverId
          : serverId // ignore: cast_nullable_to_non_nullable
              as String,
      displayName: freezed == displayName
          ? _self.displayName
          : displayName // ignore: cast_nullable_to_non_nullable
              as String?,
      version: freezed == version
          ? _self.version
          : version // ignore: cast_nullable_to_non_nullable
              as String?,
      hcConnected: null == hcConnected
          ? _self.hcConnected
          : hcConnected // ignore: cast_nullable_to_non_nullable
              as bool,
    ));
  }
}

/// @nodoc

class ServerConnectOutcomeDto_HostKeyUntrusted extends ServerConnectOutcomeDto {
  const ServerConnectOutcomeDto_HostKeyUntrusted(this.field0) : super._();

  final HostKeyPromptDto field0;

  /// Create a copy of ServerConnectOutcomeDto
  /// with the given fields replaced by the non-null parameter values.
  @JsonKey(includeFromJson: false, includeToJson: false)
  @pragma('vm:prefer-inline')
  $ServerConnectOutcomeDto_HostKeyUntrustedCopyWith<
          ServerConnectOutcomeDto_HostKeyUntrusted>
      get copyWith => _$ServerConnectOutcomeDto_HostKeyUntrustedCopyWithImpl<
          ServerConnectOutcomeDto_HostKeyUntrusted>(this, _$identity);

  @override
  bool operator ==(Object other) {
    return identical(this, other) ||
        (other.runtimeType == runtimeType &&
            other is ServerConnectOutcomeDto_HostKeyUntrusted &&
            (identical(other.field0, field0) || other.field0 == field0));
  }

  @override
  int get hashCode => Object.hash(runtimeType, field0);

  @override
  String toString() {
    return 'ServerConnectOutcomeDto.hostKeyUntrusted(field0: $field0)';
  }
}

/// @nodoc
abstract mixin class $ServerConnectOutcomeDto_HostKeyUntrustedCopyWith<$Res>
    implements $ServerConnectOutcomeDtoCopyWith<$Res> {
  factory $ServerConnectOutcomeDto_HostKeyUntrustedCopyWith(
          ServerConnectOutcomeDto_HostKeyUntrusted value,
          $Res Function(ServerConnectOutcomeDto_HostKeyUntrusted) _then) =
      _$ServerConnectOutcomeDto_HostKeyUntrustedCopyWithImpl;
  @useResult
  $Res call({HostKeyPromptDto field0});
}

/// @nodoc
class _$ServerConnectOutcomeDto_HostKeyUntrustedCopyWithImpl<$Res>
    implements $ServerConnectOutcomeDto_HostKeyUntrustedCopyWith<$Res> {
  _$ServerConnectOutcomeDto_HostKeyUntrustedCopyWithImpl(
      this._self, this._then);

  final ServerConnectOutcomeDto_HostKeyUntrusted _self;
  final $Res Function(ServerConnectOutcomeDto_HostKeyUntrusted) _then;

  /// Create a copy of ServerConnectOutcomeDto
  /// with the given fields replaced by the non-null parameter values.
  @pragma('vm:prefer-inline')
  $Res call({
    Object? field0 = null,
  }) {
    return _then(ServerConnectOutcomeDto_HostKeyUntrusted(
      null == field0
          ? _self.field0
          : field0 // ignore: cast_nullable_to_non_nullable
              as HostKeyPromptDto,
    ));
  }
}

/// @nodoc

class ServerConnectOutcomeDto_AuthRevoked extends ServerConnectOutcomeDto {
  const ServerConnectOutcomeDto_AuthRevoked({required this.message})
      : super._();

  final String message;

  /// Create a copy of ServerConnectOutcomeDto
  /// with the given fields replaced by the non-null parameter values.
  @JsonKey(includeFromJson: false, includeToJson: false)
  @pragma('vm:prefer-inline')
  $ServerConnectOutcomeDto_AuthRevokedCopyWith<
          ServerConnectOutcomeDto_AuthRevoked>
      get copyWith => _$ServerConnectOutcomeDto_AuthRevokedCopyWithImpl<
          ServerConnectOutcomeDto_AuthRevoked>(this, _$identity);

  @override
  bool operator ==(Object other) {
    return identical(this, other) ||
        (other.runtimeType == runtimeType &&
            other is ServerConnectOutcomeDto_AuthRevoked &&
            (identical(other.message, message) || other.message == message));
  }

  @override
  int get hashCode => Object.hash(runtimeType, message);

  @override
  String toString() {
    return 'ServerConnectOutcomeDto.authRevoked(message: $message)';
  }
}

/// @nodoc
abstract mixin class $ServerConnectOutcomeDto_AuthRevokedCopyWith<$Res>
    implements $ServerConnectOutcomeDtoCopyWith<$Res> {
  factory $ServerConnectOutcomeDto_AuthRevokedCopyWith(
          ServerConnectOutcomeDto_AuthRevoked value,
          $Res Function(ServerConnectOutcomeDto_AuthRevoked) _then) =
      _$ServerConnectOutcomeDto_AuthRevokedCopyWithImpl;
  @useResult
  $Res call({String message});
}

/// @nodoc
class _$ServerConnectOutcomeDto_AuthRevokedCopyWithImpl<$Res>
    implements $ServerConnectOutcomeDto_AuthRevokedCopyWith<$Res> {
  _$ServerConnectOutcomeDto_AuthRevokedCopyWithImpl(this._self, this._then);

  final ServerConnectOutcomeDto_AuthRevoked _self;
  final $Res Function(ServerConnectOutcomeDto_AuthRevoked) _then;

  /// Create a copy of ServerConnectOutcomeDto
  /// with the given fields replaced by the non-null parameter values.
  @pragma('vm:prefer-inline')
  $Res call({
    Object? message = null,
  }) {
    return _then(ServerConnectOutcomeDto_AuthRevoked(
      message: null == message
          ? _self.message
          : message // ignore: cast_nullable_to_non_nullable
              as String,
    ));
  }
}

/// @nodoc
mixin _$SshPairOutcomeDto {
  Object get field0;

  @override
  bool operator ==(Object other) {
    return identical(this, other) ||
        (other.runtimeType == runtimeType &&
            other is SshPairOutcomeDto &&
            const DeepCollectionEquality().equals(other.field0, field0));
  }

  @override
  int get hashCode =>
      Object.hash(runtimeType, const DeepCollectionEquality().hash(field0));

  @override
  String toString() {
    return 'SshPairOutcomeDto(field0: $field0)';
  }
}

/// @nodoc
class $SshPairOutcomeDtoCopyWith<$Res> {
  $SshPairOutcomeDtoCopyWith(
      SshPairOutcomeDto _, $Res Function(SshPairOutcomeDto) __);
}

/// Adds pattern-matching-related methods to [SshPairOutcomeDto].
extension SshPairOutcomeDtoPatterns on SshPairOutcomeDto {
  /// A variant of `map` that fallback to returning `orElse`.
  ///
  /// It is equivalent to doing:
  /// ```dart
  /// switch (sealedClass) {
  ///   case final Subclass value:
  ///     return ...;
  ///   case _:
  ///     return orElse();
  /// }
  /// ```

  @optionalTypeArgs
  TResult maybeMap<TResult extends Object?>({
    TResult Function(SshPairOutcomeDto_Paired value)? paired,
    TResult Function(SshPairOutcomeDto_HostKeyUntrusted value)?
        hostKeyUntrusted,
    required TResult orElse(),
  }) {
    final _that = this;
    switch (_that) {
      case SshPairOutcomeDto_Paired() when paired != null:
        return paired(_that);
      case SshPairOutcomeDto_HostKeyUntrusted() when hostKeyUntrusted != null:
        return hostKeyUntrusted(_that);
      case _:
        return orElse();
    }
  }

  /// A `switch`-like method, using callbacks.
  ///
  /// Callbacks receives the raw object, upcasted.
  /// It is equivalent to doing:
  /// ```dart
  /// switch (sealedClass) {
  ///   case final Subclass value:
  ///     return ...;
  ///   case final Subclass2 value:
  ///     return ...;
  /// }
  /// ```

  @optionalTypeArgs
  TResult map<TResult extends Object?>({
    required TResult Function(SshPairOutcomeDto_Paired value) paired,
    required TResult Function(SshPairOutcomeDto_HostKeyUntrusted value)
        hostKeyUntrusted,
  }) {
    final _that = this;
    switch (_that) {
      case SshPairOutcomeDto_Paired():
        return paired(_that);
      case SshPairOutcomeDto_HostKeyUntrusted():
        return hostKeyUntrusted(_that);
    }
  }

  /// A variant of `map` that fallback to returning `null`.
  ///
  /// It is equivalent to doing:
  /// ```dart
  /// switch (sealedClass) {
  ///   case final Subclass value:
  ///     return ...;
  ///   case _:
  ///     return null;
  /// }
  /// ```

  @optionalTypeArgs
  TResult? mapOrNull<TResult extends Object?>({
    TResult? Function(SshPairOutcomeDto_Paired value)? paired,
    TResult? Function(SshPairOutcomeDto_HostKeyUntrusted value)?
        hostKeyUntrusted,
  }) {
    final _that = this;
    switch (_that) {
      case SshPairOutcomeDto_Paired() when paired != null:
        return paired(_that);
      case SshPairOutcomeDto_HostKeyUntrusted() when hostKeyUntrusted != null:
        return hostKeyUntrusted(_that);
      case _:
        return null;
    }
  }

  /// A variant of `when` that fallback to an `orElse` callback.
  ///
  /// It is equivalent to doing:
  /// ```dart
  /// switch (sealedClass) {
  ///   case Subclass(:final field):
  ///     return ...;
  ///   case _:
  ///     return orElse();
  /// }
  /// ```

  @optionalTypeArgs
  TResult maybeWhen<TResult extends Object?>({
    TResult Function(PairOutcomeDto field0)? paired,
    TResult Function(HostKeyPromptDto field0)? hostKeyUntrusted,
    required TResult orElse(),
  }) {
    final _that = this;
    switch (_that) {
      case SshPairOutcomeDto_Paired() when paired != null:
        return paired(_that.field0);
      case SshPairOutcomeDto_HostKeyUntrusted() when hostKeyUntrusted != null:
        return hostKeyUntrusted(_that.field0);
      case _:
        return orElse();
    }
  }

  /// A `switch`-like method, using callbacks.
  ///
  /// As opposed to `map`, this offers destructuring.
  /// It is equivalent to doing:
  /// ```dart
  /// switch (sealedClass) {
  ///   case Subclass(:final field):
  ///     return ...;
  ///   case Subclass2(:final field2):
  ///     return ...;
  /// }
  /// ```

  @optionalTypeArgs
  TResult when<TResult extends Object?>({
    required TResult Function(PairOutcomeDto field0) paired,
    required TResult Function(HostKeyPromptDto field0) hostKeyUntrusted,
  }) {
    final _that = this;
    switch (_that) {
      case SshPairOutcomeDto_Paired():
        return paired(_that.field0);
      case SshPairOutcomeDto_HostKeyUntrusted():
        return hostKeyUntrusted(_that.field0);
    }
  }

  /// A variant of `when` that fallback to returning `null`
  ///
  /// It is equivalent to doing:
  /// ```dart
  /// switch (sealedClass) {
  ///   case Subclass(:final field):
  ///     return ...;
  ///   case _:
  ///     return null;
  /// }
  /// ```

  @optionalTypeArgs
  TResult? whenOrNull<TResult extends Object?>({
    TResult? Function(PairOutcomeDto field0)? paired,
    TResult? Function(HostKeyPromptDto field0)? hostKeyUntrusted,
  }) {
    final _that = this;
    switch (_that) {
      case SshPairOutcomeDto_Paired() when paired != null:
        return paired(_that.field0);
      case SshPairOutcomeDto_HostKeyUntrusted() when hostKeyUntrusted != null:
        return hostKeyUntrusted(_that.field0);
      case _:
        return null;
    }
  }
}

/// @nodoc

class SshPairOutcomeDto_Paired extends SshPairOutcomeDto {
  const SshPairOutcomeDto_Paired(this.field0) : super._();

  @override
  final PairOutcomeDto field0;

  /// Create a copy of SshPairOutcomeDto
  /// with the given fields replaced by the non-null parameter values.
  @JsonKey(includeFromJson: false, includeToJson: false)
  @pragma('vm:prefer-inline')
  $SshPairOutcomeDto_PairedCopyWith<SshPairOutcomeDto_Paired> get copyWith =>
      _$SshPairOutcomeDto_PairedCopyWithImpl<SshPairOutcomeDto_Paired>(
          this, _$identity);

  @override
  bool operator ==(Object other) {
    return identical(this, other) ||
        (other.runtimeType == runtimeType &&
            other is SshPairOutcomeDto_Paired &&
            (identical(other.field0, field0) || other.field0 == field0));
  }

  @override
  int get hashCode => Object.hash(runtimeType, field0);

  @override
  String toString() {
    return 'SshPairOutcomeDto.paired(field0: $field0)';
  }
}

/// @nodoc
abstract mixin class $SshPairOutcomeDto_PairedCopyWith<$Res>
    implements $SshPairOutcomeDtoCopyWith<$Res> {
  factory $SshPairOutcomeDto_PairedCopyWith(SshPairOutcomeDto_Paired value,
          $Res Function(SshPairOutcomeDto_Paired) _then) =
      _$SshPairOutcomeDto_PairedCopyWithImpl;
  @useResult
  $Res call({PairOutcomeDto field0});
}

/// @nodoc
class _$SshPairOutcomeDto_PairedCopyWithImpl<$Res>
    implements $SshPairOutcomeDto_PairedCopyWith<$Res> {
  _$SshPairOutcomeDto_PairedCopyWithImpl(this._self, this._then);

  final SshPairOutcomeDto_Paired _self;
  final $Res Function(SshPairOutcomeDto_Paired) _then;

  /// Create a copy of SshPairOutcomeDto
  /// with the given fields replaced by the non-null parameter values.
  @pragma('vm:prefer-inline')
  $Res call({
    Object? field0 = null,
  }) {
    return _then(SshPairOutcomeDto_Paired(
      null == field0
          ? _self.field0
          : field0 // ignore: cast_nullable_to_non_nullable
              as PairOutcomeDto,
    ));
  }
}

/// @nodoc

class SshPairOutcomeDto_HostKeyUntrusted extends SshPairOutcomeDto {
  const SshPairOutcomeDto_HostKeyUntrusted(this.field0) : super._();

  @override
  final HostKeyPromptDto field0;

  /// Create a copy of SshPairOutcomeDto
  /// with the given fields replaced by the non-null parameter values.
  @JsonKey(includeFromJson: false, includeToJson: false)
  @pragma('vm:prefer-inline')
  $SshPairOutcomeDto_HostKeyUntrustedCopyWith<
          SshPairOutcomeDto_HostKeyUntrusted>
      get copyWith => _$SshPairOutcomeDto_HostKeyUntrustedCopyWithImpl<
          SshPairOutcomeDto_HostKeyUntrusted>(this, _$identity);

  @override
  bool operator ==(Object other) {
    return identical(this, other) ||
        (other.runtimeType == runtimeType &&
            other is SshPairOutcomeDto_HostKeyUntrusted &&
            (identical(other.field0, field0) || other.field0 == field0));
  }

  @override
  int get hashCode => Object.hash(runtimeType, field0);

  @override
  String toString() {
    return 'SshPairOutcomeDto.hostKeyUntrusted(field0: $field0)';
  }
}

/// @nodoc
abstract mixin class $SshPairOutcomeDto_HostKeyUntrustedCopyWith<$Res>
    implements $SshPairOutcomeDtoCopyWith<$Res> {
  factory $SshPairOutcomeDto_HostKeyUntrustedCopyWith(
          SshPairOutcomeDto_HostKeyUntrusted value,
          $Res Function(SshPairOutcomeDto_HostKeyUntrusted) _then) =
      _$SshPairOutcomeDto_HostKeyUntrustedCopyWithImpl;
  @useResult
  $Res call({HostKeyPromptDto field0});
}

/// @nodoc
class _$SshPairOutcomeDto_HostKeyUntrustedCopyWithImpl<$Res>
    implements $SshPairOutcomeDto_HostKeyUntrustedCopyWith<$Res> {
  _$SshPairOutcomeDto_HostKeyUntrustedCopyWithImpl(this._self, this._then);

  final SshPairOutcomeDto_HostKeyUntrusted _self;
  final $Res Function(SshPairOutcomeDto_HostKeyUntrusted) _then;

  /// Create a copy of SshPairOutcomeDto
  /// with the given fields replaced by the non-null parameter values.
  @pragma('vm:prefer-inline')
  $Res call({
    Object? field0 = null,
  }) {
    return _then(SshPairOutcomeDto_HostKeyUntrusted(
      null == field0
          ? _self.field0
          : field0 // ignore: cast_nullable_to_non_nullable
              as HostKeyPromptDto,
    ));
  }
}

/// @nodoc
mixin _$TerminalEventDto {
  @override
  bool operator ==(Object other) {
    return identical(this, other) ||
        (other.runtimeType == runtimeType && other is TerminalEventDto);
  }

  @override
  int get hashCode => runtimeType.hashCode;

  @override
  String toString() {
    return 'TerminalEventDto()';
  }
}

/// @nodoc
class $TerminalEventDtoCopyWith<$Res> {
  $TerminalEventDtoCopyWith(
      TerminalEventDto _, $Res Function(TerminalEventDto) __);
}

/// Adds pattern-matching-related methods to [TerminalEventDto].
extension TerminalEventDtoPatterns on TerminalEventDto {
  /// A variant of `map` that fallback to returning `orElse`.
  ///
  /// It is equivalent to doing:
  /// ```dart
  /// switch (sealedClass) {
  ///   case final Subclass value:
  ///     return ...;
  ///   case _:
  ///     return orElse();
  /// }
  /// ```

  @optionalTypeArgs
  TResult maybeMap<TResult extends Object?>({
    TResult Function(TerminalEventDto_Attached value)? attached,
    TResult Function(TerminalEventDto_Output value)? output,
    TResult Function(TerminalEventDto_Mode value)? mode,
    TResult Function(TerminalEventDto_Resize value)? resize,
    TResult Function(TerminalEventDto_Closed value)? closed,
    TResult Function(TerminalEventDto_Error value)? error,
    TResult Function(TerminalEventDto_AuthRevoked value)? authRevoked,
    required TResult orElse(),
  }) {
    final _that = this;
    switch (_that) {
      case TerminalEventDto_Attached() when attached != null:
        return attached(_that);
      case TerminalEventDto_Output() when output != null:
        return output(_that);
      case TerminalEventDto_Mode() when mode != null:
        return mode(_that);
      case TerminalEventDto_Resize() when resize != null:
        return resize(_that);
      case TerminalEventDto_Closed() when closed != null:
        return closed(_that);
      case TerminalEventDto_Error() when error != null:
        return error(_that);
      case TerminalEventDto_AuthRevoked() when authRevoked != null:
        return authRevoked(_that);
      case _:
        return orElse();
    }
  }

  /// A `switch`-like method, using callbacks.
  ///
  /// Callbacks receives the raw object, upcasted.
  /// It is equivalent to doing:
  /// ```dart
  /// switch (sealedClass) {
  ///   case final Subclass value:
  ///     return ...;
  ///   case final Subclass2 value:
  ///     return ...;
  /// }
  /// ```

  @optionalTypeArgs
  TResult map<TResult extends Object?>({
    required TResult Function(TerminalEventDto_Attached value) attached,
    required TResult Function(TerminalEventDto_Output value) output,
    required TResult Function(TerminalEventDto_Mode value) mode,
    required TResult Function(TerminalEventDto_Resize value) resize,
    required TResult Function(TerminalEventDto_Closed value) closed,
    required TResult Function(TerminalEventDto_Error value) error,
    required TResult Function(TerminalEventDto_AuthRevoked value) authRevoked,
  }) {
    final _that = this;
    switch (_that) {
      case TerminalEventDto_Attached():
        return attached(_that);
      case TerminalEventDto_Output():
        return output(_that);
      case TerminalEventDto_Mode():
        return mode(_that);
      case TerminalEventDto_Resize():
        return resize(_that);
      case TerminalEventDto_Closed():
        return closed(_that);
      case TerminalEventDto_Error():
        return error(_that);
      case TerminalEventDto_AuthRevoked():
        return authRevoked(_that);
    }
  }

  /// A variant of `map` that fallback to returning `null`.
  ///
  /// It is equivalent to doing:
  /// ```dart
  /// switch (sealedClass) {
  ///   case final Subclass value:
  ///     return ...;
  ///   case _:
  ///     return null;
  /// }
  /// ```

  @optionalTypeArgs
  TResult? mapOrNull<TResult extends Object?>({
    TResult? Function(TerminalEventDto_Attached value)? attached,
    TResult? Function(TerminalEventDto_Output value)? output,
    TResult? Function(TerminalEventDto_Mode value)? mode,
    TResult? Function(TerminalEventDto_Resize value)? resize,
    TResult? Function(TerminalEventDto_Closed value)? closed,
    TResult? Function(TerminalEventDto_Error value)? error,
    TResult? Function(TerminalEventDto_AuthRevoked value)? authRevoked,
  }) {
    final _that = this;
    switch (_that) {
      case TerminalEventDto_Attached() when attached != null:
        return attached(_that);
      case TerminalEventDto_Output() when output != null:
        return output(_that);
      case TerminalEventDto_Mode() when mode != null:
        return mode(_that);
      case TerminalEventDto_Resize() when resize != null:
        return resize(_that);
      case TerminalEventDto_Closed() when closed != null:
        return closed(_that);
      case TerminalEventDto_Error() when error != null:
        return error(_that);
      case TerminalEventDto_AuthRevoked() when authRevoked != null:
        return authRevoked(_that);
      case _:
        return null;
    }
  }

  /// A variant of `when` that fallback to an `orElse` callback.
  ///
  /// It is equivalent to doing:
  /// ```dart
  /// switch (sealedClass) {
  ///   case Subclass(:final field):
  ///     return ...;
  ///   case _:
  ///     return orElse();
  /// }
  /// ```

  @optionalTypeArgs
  TResult maybeWhen<TResult extends Object?>({
    TResult Function(String terminal, bool observe, int cols, int rows)?
        attached,
    TResult Function(Uint8List data)? output,
    TResult Function(bool observe)? mode,
    TResult Function(int cols, int rows)? resize,
    TResult Function(String reason)? closed,
    TResult Function(String message)? error,
    TResult Function()? authRevoked,
    required TResult orElse(),
  }) {
    final _that = this;
    switch (_that) {
      case TerminalEventDto_Attached() when attached != null:
        return attached(_that.terminal, _that.observe, _that.cols, _that.rows);
      case TerminalEventDto_Output() when output != null:
        return output(_that.data);
      case TerminalEventDto_Mode() when mode != null:
        return mode(_that.observe);
      case TerminalEventDto_Resize() when resize != null:
        return resize(_that.cols, _that.rows);
      case TerminalEventDto_Closed() when closed != null:
        return closed(_that.reason);
      case TerminalEventDto_Error() when error != null:
        return error(_that.message);
      case TerminalEventDto_AuthRevoked() when authRevoked != null:
        return authRevoked();
      case _:
        return orElse();
    }
  }

  /// A `switch`-like method, using callbacks.
  ///
  /// As opposed to `map`, this offers destructuring.
  /// It is equivalent to doing:
  /// ```dart
  /// switch (sealedClass) {
  ///   case Subclass(:final field):
  ///     return ...;
  ///   case Subclass2(:final field2):
  ///     return ...;
  /// }
  /// ```

  @optionalTypeArgs
  TResult when<TResult extends Object?>({
    required TResult Function(String terminal, bool observe, int cols, int rows)
        attached,
    required TResult Function(Uint8List data) output,
    required TResult Function(bool observe) mode,
    required TResult Function(int cols, int rows) resize,
    required TResult Function(String reason) closed,
    required TResult Function(String message) error,
    required TResult Function() authRevoked,
  }) {
    final _that = this;
    switch (_that) {
      case TerminalEventDto_Attached():
        return attached(_that.terminal, _that.observe, _that.cols, _that.rows);
      case TerminalEventDto_Output():
        return output(_that.data);
      case TerminalEventDto_Mode():
        return mode(_that.observe);
      case TerminalEventDto_Resize():
        return resize(_that.cols, _that.rows);
      case TerminalEventDto_Closed():
        return closed(_that.reason);
      case TerminalEventDto_Error():
        return error(_that.message);
      case TerminalEventDto_AuthRevoked():
        return authRevoked();
    }
  }

  /// A variant of `when` that fallback to returning `null`
  ///
  /// It is equivalent to doing:
  /// ```dart
  /// switch (sealedClass) {
  ///   case Subclass(:final field):
  ///     return ...;
  ///   case _:
  ///     return null;
  /// }
  /// ```

  @optionalTypeArgs
  TResult? whenOrNull<TResult extends Object?>({
    TResult? Function(String terminal, bool observe, int cols, int rows)?
        attached,
    TResult? Function(Uint8List data)? output,
    TResult? Function(bool observe)? mode,
    TResult? Function(int cols, int rows)? resize,
    TResult? Function(String reason)? closed,
    TResult? Function(String message)? error,
    TResult? Function()? authRevoked,
  }) {
    final _that = this;
    switch (_that) {
      case TerminalEventDto_Attached() when attached != null:
        return attached(_that.terminal, _that.observe, _that.cols, _that.rows);
      case TerminalEventDto_Output() when output != null:
        return output(_that.data);
      case TerminalEventDto_Mode() when mode != null:
        return mode(_that.observe);
      case TerminalEventDto_Resize() when resize != null:
        return resize(_that.cols, _that.rows);
      case TerminalEventDto_Closed() when closed != null:
        return closed(_that.reason);
      case TerminalEventDto_Error() when error != null:
        return error(_that.message);
      case TerminalEventDto_AuthRevoked() when authRevoked != null:
        return authRevoked();
      case _:
        return null;
    }
  }
}

/// @nodoc

class TerminalEventDto_Attached extends TerminalEventDto {
  const TerminalEventDto_Attached(
      {required this.terminal,
      required this.observe,
      required this.cols,
      required this.rows})
      : super._();

  final String terminal;
  final bool observe;
  final int cols;
  final int rows;

  /// Create a copy of TerminalEventDto
  /// with the given fields replaced by the non-null parameter values.
  @JsonKey(includeFromJson: false, includeToJson: false)
  @pragma('vm:prefer-inline')
  $TerminalEventDto_AttachedCopyWith<TerminalEventDto_Attached> get copyWith =>
      _$TerminalEventDto_AttachedCopyWithImpl<TerminalEventDto_Attached>(
          this, _$identity);

  @override
  bool operator ==(Object other) {
    return identical(this, other) ||
        (other.runtimeType == runtimeType &&
            other is TerminalEventDto_Attached &&
            (identical(other.terminal, terminal) ||
                other.terminal == terminal) &&
            (identical(other.observe, observe) || other.observe == observe) &&
            (identical(other.cols, cols) || other.cols == cols) &&
            (identical(other.rows, rows) || other.rows == rows));
  }

  @override
  int get hashCode => Object.hash(runtimeType, terminal, observe, cols, rows);

  @override
  String toString() {
    return 'TerminalEventDto.attached(terminal: $terminal, observe: $observe, cols: $cols, rows: $rows)';
  }
}

/// @nodoc
abstract mixin class $TerminalEventDto_AttachedCopyWith<$Res>
    implements $TerminalEventDtoCopyWith<$Res> {
  factory $TerminalEventDto_AttachedCopyWith(TerminalEventDto_Attached value,
          $Res Function(TerminalEventDto_Attached) _then) =
      _$TerminalEventDto_AttachedCopyWithImpl;
  @useResult
  $Res call({String terminal, bool observe, int cols, int rows});
}

/// @nodoc
class _$TerminalEventDto_AttachedCopyWithImpl<$Res>
    implements $TerminalEventDto_AttachedCopyWith<$Res> {
  _$TerminalEventDto_AttachedCopyWithImpl(this._self, this._then);

  final TerminalEventDto_Attached _self;
  final $Res Function(TerminalEventDto_Attached) _then;

  /// Create a copy of TerminalEventDto
  /// with the given fields replaced by the non-null parameter values.
  @pragma('vm:prefer-inline')
  $Res call({
    Object? terminal = null,
    Object? observe = null,
    Object? cols = null,
    Object? rows = null,
  }) {
    return _then(TerminalEventDto_Attached(
      terminal: null == terminal
          ? _self.terminal
          : terminal // ignore: cast_nullable_to_non_nullable
              as String,
      observe: null == observe
          ? _self.observe
          : observe // ignore: cast_nullable_to_non_nullable
              as bool,
      cols: null == cols
          ? _self.cols
          : cols // ignore: cast_nullable_to_non_nullable
              as int,
      rows: null == rows
          ? _self.rows
          : rows // ignore: cast_nullable_to_non_nullable
              as int,
    ));
  }
}

/// @nodoc

class TerminalEventDto_Output extends TerminalEventDto {
  const TerminalEventDto_Output({required this.data}) : super._();

  final Uint8List data;

  /// Create a copy of TerminalEventDto
  /// with the given fields replaced by the non-null parameter values.
  @JsonKey(includeFromJson: false, includeToJson: false)
  @pragma('vm:prefer-inline')
  $TerminalEventDto_OutputCopyWith<TerminalEventDto_Output> get copyWith =>
      _$TerminalEventDto_OutputCopyWithImpl<TerminalEventDto_Output>(
          this, _$identity);

  @override
  bool operator ==(Object other) {
    return identical(this, other) ||
        (other.runtimeType == runtimeType &&
            other is TerminalEventDto_Output &&
            const DeepCollectionEquality().equals(other.data, data));
  }

  @override
  int get hashCode =>
      Object.hash(runtimeType, const DeepCollectionEquality().hash(data));

  @override
  String toString() {
    return 'TerminalEventDto.output(data: $data)';
  }
}

/// @nodoc
abstract mixin class $TerminalEventDto_OutputCopyWith<$Res>
    implements $TerminalEventDtoCopyWith<$Res> {
  factory $TerminalEventDto_OutputCopyWith(TerminalEventDto_Output value,
          $Res Function(TerminalEventDto_Output) _then) =
      _$TerminalEventDto_OutputCopyWithImpl;
  @useResult
  $Res call({Uint8List data});
}

/// @nodoc
class _$TerminalEventDto_OutputCopyWithImpl<$Res>
    implements $TerminalEventDto_OutputCopyWith<$Res> {
  _$TerminalEventDto_OutputCopyWithImpl(this._self, this._then);

  final TerminalEventDto_Output _self;
  final $Res Function(TerminalEventDto_Output) _then;

  /// Create a copy of TerminalEventDto
  /// with the given fields replaced by the non-null parameter values.
  @pragma('vm:prefer-inline')
  $Res call({
    Object? data = null,
  }) {
    return _then(TerminalEventDto_Output(
      data: null == data
          ? _self.data
          : data // ignore: cast_nullable_to_non_nullable
              as Uint8List,
    ));
  }
}

/// @nodoc

class TerminalEventDto_Mode extends TerminalEventDto {
  const TerminalEventDto_Mode({required this.observe}) : super._();

  final bool observe;

  /// Create a copy of TerminalEventDto
  /// with the given fields replaced by the non-null parameter values.
  @JsonKey(includeFromJson: false, includeToJson: false)
  @pragma('vm:prefer-inline')
  $TerminalEventDto_ModeCopyWith<TerminalEventDto_Mode> get copyWith =>
      _$TerminalEventDto_ModeCopyWithImpl<TerminalEventDto_Mode>(
          this, _$identity);

  @override
  bool operator ==(Object other) {
    return identical(this, other) ||
        (other.runtimeType == runtimeType &&
            other is TerminalEventDto_Mode &&
            (identical(other.observe, observe) || other.observe == observe));
  }

  @override
  int get hashCode => Object.hash(runtimeType, observe);

  @override
  String toString() {
    return 'TerminalEventDto.mode(observe: $observe)';
  }
}

/// @nodoc
abstract mixin class $TerminalEventDto_ModeCopyWith<$Res>
    implements $TerminalEventDtoCopyWith<$Res> {
  factory $TerminalEventDto_ModeCopyWith(TerminalEventDto_Mode value,
          $Res Function(TerminalEventDto_Mode) _then) =
      _$TerminalEventDto_ModeCopyWithImpl;
  @useResult
  $Res call({bool observe});
}

/// @nodoc
class _$TerminalEventDto_ModeCopyWithImpl<$Res>
    implements $TerminalEventDto_ModeCopyWith<$Res> {
  _$TerminalEventDto_ModeCopyWithImpl(this._self, this._then);

  final TerminalEventDto_Mode _self;
  final $Res Function(TerminalEventDto_Mode) _then;

  /// Create a copy of TerminalEventDto
  /// with the given fields replaced by the non-null parameter values.
  @pragma('vm:prefer-inline')
  $Res call({
    Object? observe = null,
  }) {
    return _then(TerminalEventDto_Mode(
      observe: null == observe
          ? _self.observe
          : observe // ignore: cast_nullable_to_non_nullable
              as bool,
    ));
  }
}

/// @nodoc

class TerminalEventDto_Resize extends TerminalEventDto {
  const TerminalEventDto_Resize({required this.cols, required this.rows})
      : super._();

  final int cols;
  final int rows;

  /// Create a copy of TerminalEventDto
  /// with the given fields replaced by the non-null parameter values.
  @JsonKey(includeFromJson: false, includeToJson: false)
  @pragma('vm:prefer-inline')
  $TerminalEventDto_ResizeCopyWith<TerminalEventDto_Resize> get copyWith =>
      _$TerminalEventDto_ResizeCopyWithImpl<TerminalEventDto_Resize>(
          this, _$identity);

  @override
  bool operator ==(Object other) {
    return identical(this, other) ||
        (other.runtimeType == runtimeType &&
            other is TerminalEventDto_Resize &&
            (identical(other.cols, cols) || other.cols == cols) &&
            (identical(other.rows, rows) || other.rows == rows));
  }

  @override
  int get hashCode => Object.hash(runtimeType, cols, rows);

  @override
  String toString() {
    return 'TerminalEventDto.resize(cols: $cols, rows: $rows)';
  }
}

/// @nodoc
abstract mixin class $TerminalEventDto_ResizeCopyWith<$Res>
    implements $TerminalEventDtoCopyWith<$Res> {
  factory $TerminalEventDto_ResizeCopyWith(TerminalEventDto_Resize value,
          $Res Function(TerminalEventDto_Resize) _then) =
      _$TerminalEventDto_ResizeCopyWithImpl;
  @useResult
  $Res call({int cols, int rows});
}

/// @nodoc
class _$TerminalEventDto_ResizeCopyWithImpl<$Res>
    implements $TerminalEventDto_ResizeCopyWith<$Res> {
  _$TerminalEventDto_ResizeCopyWithImpl(this._self, this._then);

  final TerminalEventDto_Resize _self;
  final $Res Function(TerminalEventDto_Resize) _then;

  /// Create a copy of TerminalEventDto
  /// with the given fields replaced by the non-null parameter values.
  @pragma('vm:prefer-inline')
  $Res call({
    Object? cols = null,
    Object? rows = null,
  }) {
    return _then(TerminalEventDto_Resize(
      cols: null == cols
          ? _self.cols
          : cols // ignore: cast_nullable_to_non_nullable
              as int,
      rows: null == rows
          ? _self.rows
          : rows // ignore: cast_nullable_to_non_nullable
              as int,
    ));
  }
}

/// @nodoc

class TerminalEventDto_Closed extends TerminalEventDto {
  const TerminalEventDto_Closed({required this.reason}) : super._();

  final String reason;

  /// Create a copy of TerminalEventDto
  /// with the given fields replaced by the non-null parameter values.
  @JsonKey(includeFromJson: false, includeToJson: false)
  @pragma('vm:prefer-inline')
  $TerminalEventDto_ClosedCopyWith<TerminalEventDto_Closed> get copyWith =>
      _$TerminalEventDto_ClosedCopyWithImpl<TerminalEventDto_Closed>(
          this, _$identity);

  @override
  bool operator ==(Object other) {
    return identical(this, other) ||
        (other.runtimeType == runtimeType &&
            other is TerminalEventDto_Closed &&
            (identical(other.reason, reason) || other.reason == reason));
  }

  @override
  int get hashCode => Object.hash(runtimeType, reason);

  @override
  String toString() {
    return 'TerminalEventDto.closed(reason: $reason)';
  }
}

/// @nodoc
abstract mixin class $TerminalEventDto_ClosedCopyWith<$Res>
    implements $TerminalEventDtoCopyWith<$Res> {
  factory $TerminalEventDto_ClosedCopyWith(TerminalEventDto_Closed value,
          $Res Function(TerminalEventDto_Closed) _then) =
      _$TerminalEventDto_ClosedCopyWithImpl;
  @useResult
  $Res call({String reason});
}

/// @nodoc
class _$TerminalEventDto_ClosedCopyWithImpl<$Res>
    implements $TerminalEventDto_ClosedCopyWith<$Res> {
  _$TerminalEventDto_ClosedCopyWithImpl(this._self, this._then);

  final TerminalEventDto_Closed _self;
  final $Res Function(TerminalEventDto_Closed) _then;

  /// Create a copy of TerminalEventDto
  /// with the given fields replaced by the non-null parameter values.
  @pragma('vm:prefer-inline')
  $Res call({
    Object? reason = null,
  }) {
    return _then(TerminalEventDto_Closed(
      reason: null == reason
          ? _self.reason
          : reason // ignore: cast_nullable_to_non_nullable
              as String,
    ));
  }
}

/// @nodoc

class TerminalEventDto_Error extends TerminalEventDto {
  const TerminalEventDto_Error({required this.message}) : super._();

  final String message;

  /// Create a copy of TerminalEventDto
  /// with the given fields replaced by the non-null parameter values.
  @JsonKey(includeFromJson: false, includeToJson: false)
  @pragma('vm:prefer-inline')
  $TerminalEventDto_ErrorCopyWith<TerminalEventDto_Error> get copyWith =>
      _$TerminalEventDto_ErrorCopyWithImpl<TerminalEventDto_Error>(
          this, _$identity);

  @override
  bool operator ==(Object other) {
    return identical(this, other) ||
        (other.runtimeType == runtimeType &&
            other is TerminalEventDto_Error &&
            (identical(other.message, message) || other.message == message));
  }

  @override
  int get hashCode => Object.hash(runtimeType, message);

  @override
  String toString() {
    return 'TerminalEventDto.error(message: $message)';
  }
}

/// @nodoc
abstract mixin class $TerminalEventDto_ErrorCopyWith<$Res>
    implements $TerminalEventDtoCopyWith<$Res> {
  factory $TerminalEventDto_ErrorCopyWith(TerminalEventDto_Error value,
          $Res Function(TerminalEventDto_Error) _then) =
      _$TerminalEventDto_ErrorCopyWithImpl;
  @useResult
  $Res call({String message});
}

/// @nodoc
class _$TerminalEventDto_ErrorCopyWithImpl<$Res>
    implements $TerminalEventDto_ErrorCopyWith<$Res> {
  _$TerminalEventDto_ErrorCopyWithImpl(this._self, this._then);

  final TerminalEventDto_Error _self;
  final $Res Function(TerminalEventDto_Error) _then;

  /// Create a copy of TerminalEventDto
  /// with the given fields replaced by the non-null parameter values.
  @pragma('vm:prefer-inline')
  $Res call({
    Object? message = null,
  }) {
    return _then(TerminalEventDto_Error(
      message: null == message
          ? _self.message
          : message // ignore: cast_nullable_to_non_nullable
              as String,
    ));
  }
}

/// @nodoc

class TerminalEventDto_AuthRevoked extends TerminalEventDto {
  const TerminalEventDto_AuthRevoked() : super._();

  @override
  bool operator ==(Object other) {
    return identical(this, other) ||
        (other.runtimeType == runtimeType &&
            other is TerminalEventDto_AuthRevoked);
  }

  @override
  int get hashCode => runtimeType.hashCode;

  @override
  String toString() {
    return 'TerminalEventDto.authRevoked()';
  }
}

// dart format on
