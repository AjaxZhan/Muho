import 'package:flutter/material.dart';

class MuhoColors {
  static const bg = Color(0xFFF5F5F6);
  static const surface = Colors.white;
  static const surfaceElevated = Color(0xFFF1F1F3);
  static const border = Color(0xFFE5E5E8);
  static const textPrimary = Color(0xFF19191B);
  static const textSecondary = Color(0xFF65656B);
  static const accent = textPrimary;

  static const statusWorking = textPrimary;
  static const statusIdle = Color(0xFF26704F);
  static const statusDone = textSecondary;
  static const statusBlocked = Color(0xFF92520B);
  static const statusError = Color(0xFFB12F2E);
  static const statusOffline = textSecondary;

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
  const colors = ColorScheme.light(
    primary: MuhoColors.accent,
    secondary: MuhoColors.textPrimary,
    secondaryContainer: MuhoColors.surfaceElevated,
    onSecondaryContainer: MuhoColors.textPrimary,
    surface: MuhoColors.surface,
    surfaceContainer: MuhoColors.bg,
    surfaceContainerHigh: MuhoColors.surface,
    surfaceContainerHighest: MuhoColors.surfaceElevated,
    surfaceTint: Colors.transparent,
    error: MuhoColors.statusError,
    onSurface: MuhoColors.textPrimary,
    onSurfaceVariant: MuhoColors.textSecondary,
    outline: MuhoColors.textSecondary,
    outlineVariant: MuhoColors.border,
  );
  const field = OutlineInputBorder(
    borderRadius: BorderRadius.all(Radius.circular(14)),
    borderSide: BorderSide.none,
  );
  return ThemeData(
    useMaterial3: true,
    colorScheme: colors,
    scaffoldBackgroundColor: MuhoColors.bg,
    appBarTheme: const AppBarTheme(
      backgroundColor: MuhoColors.bg,
      foregroundColor: MuhoColors.textPrimary,
      scrolledUnderElevation: 0,
      centerTitle: false,
      titleTextStyle: TextStyle(
        fontSize: 20,
        fontWeight: FontWeight.w700,
        color: MuhoColors.textPrimary,
      ),
    ),
    cardTheme: const CardThemeData(
      color: MuhoColors.surface,
      elevation: 1,
      shadowColor: Color(0x12000000),
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.all(Radius.circular(20)),
      ),
      clipBehavior: Clip.antiAlias,
      margin: EdgeInsets.zero,
    ),
    navigationBarTheme: NavigationBarThemeData(
      height: 68,
      backgroundColor: MuhoColors.surface,
      indicatorColor: Colors.transparent,
      elevation: 0,
      iconTheme: WidgetStateProperty.resolveWith((states) => IconThemeData(
            size: 23,
            color: states.contains(WidgetState.selected)
                ? MuhoColors.textPrimary
                : MuhoColors.textSecondary,
          )),
      labelTextStyle: WidgetStateProperty.resolveWith((states) {
        final selected = states.contains(WidgetState.selected);
        return TextStyle(
          fontSize: 12,
          fontWeight: selected ? FontWeight.w700 : FontWeight.w400,
          color: selected ? MuhoColors.textPrimary : MuhoColors.textSecondary,
        );
      }),
    ),
    floatingActionButtonTheme: const FloatingActionButtonThemeData(
      backgroundColor: MuhoColors.accent,
      foregroundColor: Colors.white,
      shape: StadiumBorder(),
      elevation: 3,
      extendedTextStyle: TextStyle(fontSize: 14, fontWeight: FontWeight.w600),
    ),
    filledButtonTheme: FilledButtonThemeData(
      style: FilledButton.styleFrom(
        minimumSize: const Size(64, 46),
        textStyle: const TextStyle(fontWeight: FontWeight.w600, fontSize: 14),
      ),
    ),
    inputDecorationTheme: InputDecorationTheme(
      filled: true,
      fillColor: MuhoColors.bg,
      border: field,
      enabledBorder: field,
      focusedBorder: field.copyWith(
        borderSide: const BorderSide(color: MuhoColors.accent, width: 1.4),
      ),
      contentPadding: const EdgeInsets.symmetric(horizontal: 15, vertical: 14),
    ),
    chipTheme: const ChipThemeData(
      backgroundColor: MuhoColors.surfaceElevated,
      shape: StadiumBorder(),
      side: BorderSide.none,
    ),
    bottomSheetTheme: const BottomSheetThemeData(
      backgroundColor: MuhoColors.surface,
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.vertical(top: Radius.circular(26)),
      ),
    ),
    dialogTheme: const DialogThemeData(backgroundColor: MuhoColors.surface),
    dividerTheme:
        const DividerThemeData(color: MuhoColors.border, thickness: 0.7),
    dividerColor: MuhoColors.border,
  );
}
