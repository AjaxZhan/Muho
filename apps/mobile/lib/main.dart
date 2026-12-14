import 'dart:async';

import 'package:flutter/material.dart';

import 'core/app_state.dart';
import 'core/rust_backend.dart';
import 'core/storage.dart';
import 'core/theme.dart';
import 'features/shell/home_shell.dart';
import 'src/rust/frb_generated.dart';

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  await RustLib.init();

  ErrorWidget.builder = (FlutterErrorDetails details) {
    return Material(
      color: MuhoColors.bg,
      child: Center(
        child: Padding(
          padding: const EdgeInsets.all(20),
          child: Text(
            '界面渲染异常，请返回重试\n${details.exceptionAsString()}',
            textAlign: TextAlign.center,
            style: const TextStyle(color: MuhoColors.statusError, fontSize: 13),
          ),
        ),
      ),
    );
  };

  final controller = MuhoAppController(
    backend: RustMuhoBackend(),
    store: SecureProfileStore(),
  );
  unawaited(controller.init());

  runApp(MuhoMobileApp(controller: controller));
}

class MuhoMobileApp extends StatelessWidget {
  final MuhoAppController controller;

  const MuhoMobileApp({super.key, required this.controller});

  @override
  Widget build(BuildContext context) {
    return MaterialApp(
      title: 'Muho',
      debugShowCheckedModeBanner: false,
      theme: buildMuhoTheme(),
      home: HomeShell(controller: controller),
    );
  }
}
