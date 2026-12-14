import 'package:flutter/material.dart';

class MuhoColors {
  static const bg = Color(0xFF0E1117);
  static const surface = Color(0xFF161B22);
  static const surfaceElevated = Color(0xFF1F2630);
  static const border = Color(0xFF2D3643);
  static const accent = Color(0xFF58A6FF);
  static const textPrimary = Color(0xFFE6EDF3);
  static const textSecondary = Color(0xFF8B949E);

  static const statusWorking = Color(0xFF58A6FF);
  static const statusIdle = Color(0xFF3FB950);
  static const statusDone = Color(0xFF2EA043);
  static const statusBlocked = Color(0xFFD29922);
  static const statusError = Color(0xFFF85149);
  static const statusOffline = Color(0xFF8B949E);

  static Color forNodeStatus(String status) {
    switch (status) {
      case 'working':
        return statusWorking;
      case 'idle':
        return statusIdle;
      case 'done':
        return statusDone;
      case 'blocked':
      case 'need_human':
        return statusBlocked;
      case 'error':
      case 'machine_offline':
        return statusError;
      default:
        return statusOffline;
    }
  }

  static Color forMachineState(String state) {
    switch (state) {
      case 'connected':
        return statusIdle;
      case 'connecting':
        return statusWorking;
      case 'needs_login':
        return statusBlocked;
      default:
        return statusError;
    }
  }
}

ThemeData buildMuhoTheme() {
  const colorScheme = ColorScheme.dark(
    primary: MuhoColors.accent,
    secondary: Color(0xFF3FB950),
    surface: MuhoColors.surface,
    error: MuhoColors.statusError,
    onPrimary: Color(0xFF0B0F14),
    onSurface: MuhoColors.textPrimary,
  );

  return ThemeData(
    useMaterial3: true,
    brightness: Brightness.dark,
    colorScheme: colorScheme,
    scaffoldBackgroundColor: MuhoColors.bg,
    appBarTheme: const AppBarTheme(
      backgroundColor: MuhoColors.surface,
      foregroundColor: MuhoColors.textPrimary,
      elevation: 0,
      surfaceTintColor: Colors.transparent,
    ),
    cardTheme: CardThemeData(
      color: MuhoColors.surface,
      elevation: 0,
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(12),
        side: const BorderSide(color: MuhoColors.border),
      ),
      margin: EdgeInsets.zero,
    ),
    navigationBarTheme: NavigationBarThemeData(
      backgroundColor: MuhoColors.surface,
      indicatorColor: MuhoColors.accent.withValues(alpha: 0.16),
      labelTextStyle: WidgetStateProperty.resolveWith((states) {
        final selected = states.contains(WidgetState.selected);
        return TextStyle(
          fontSize: 12,
          fontWeight: selected ? FontWeight.w600 : FontWeight.w400,
          color: selected ? MuhoColors.accent : MuhoColors.textSecondary,
        );
      }),
    ),
    inputDecorationTheme: InputDecorationTheme(
      filled: true,
      fillColor: MuhoColors.surfaceElevated,
      border: OutlineInputBorder(
        borderRadius: BorderRadius.circular(10),
        borderSide: const BorderSide(color: MuhoColors.border),
      ),
      enabledBorder: OutlineInputBorder(
        borderRadius: BorderRadius.circular(10),
        borderSide: const BorderSide(color: MuhoColors.border),
      ),
      focusedBorder: OutlineInputBorder(
        borderRadius: BorderRadius.circular(10),
        borderSide: const BorderSide(color: MuhoColors.accent, width: 1.5),
      ),
      contentPadding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
    ),
    dividerColor: MuhoColors.border,
  );
}
