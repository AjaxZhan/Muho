import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_localizations/flutter_localizations.dart';

import 'core/app_state.dart';
import 'core/rust_backend.dart';
import 'core/storage.dart';
import 'core/strings.dart';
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
          child: Builder(
              builder: (context) => Text(
                    context.strings.renderFailed(details.exceptionAsString()),
                    textAlign: TextAlign.center,
                    style: const TextStyle(
                        color: MuhoColors.statusError, fontSize: 13),
                  )),
        ),
      ),
    );
  };

  final controller = MuhoAppController(
    backend: RustMuhoBackend(),
    store: SecureProfileStore(),
  );
  await controller.language.restore();
  unawaited(controller.init());

  runApp(MuhoMobileApp(controller: controller));
}

class MuhoMobileApp extends StatelessWidget {
  final MuhoAppController controller;

  final bool enableConnectivityListener;

  const MuhoMobileApp({
    super.key,
    required this.controller,
    this.enableConnectivityListener = true,
  });

  @override
  Widget build(BuildContext context) {
    return ValueListenableBuilder<AppLanguage>(
      valueListenable: controller.language,
      builder: (context, language, _) => MaterialApp(
        title: 'Muho',
        debugShowCheckedModeBanner: false,
        theme: buildMuhoTheme(),
        locale: language == AppLanguage.system ? null : Locale(language.name),
        supportedLocales: const [Locale('en'), Locale('zh')],
        localizationsDelegates: GlobalMaterialLocalizations.delegates,
        localeListResolutionCallback: (locales, _) =>
            locales?.firstOrNull?.languageCode == 'zh'
                ? const Locale('zh')
                : const Locale('en'),
        home: HomeShell(
          controller: controller,
          enableConnectivityListener: enableConnectivityListener,
        ),
      ),
    );
  }
}
