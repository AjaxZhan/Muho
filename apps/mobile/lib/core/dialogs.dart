import 'package:flutter/material.dart';

import 'models.dart';
import 'strings.dart';
import 'theme.dart';

/// Shared SSH TOFU (Trust On First Use) & host-key mismatch confirmation dialog.
/// Displays both the saved fingerprint and the newly received fingerprint on mismatch.
Future<bool?> showSshTofuDialog(
  BuildContext context,
  HostKeyPromptModel prompt,
) {
  return showDialog<bool>(
    context: context,
    barrierDismissible: false,
    builder: (ctx) => AlertDialog(
      backgroundColor: MuhoColors.surface,
      scrollable: true,
      title: Text(
        prompt.isMismatch ? ctx.strings.keyChanged : ctx.strings.verifyKey,
        style: TextStyle(
          color: prompt.isMismatch
              ? MuhoColors.statusError
              : MuhoColors.textPrimary,
        ),
      ),
      content: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(
            prompt.isMismatch
                ? ctx.strings.keyMismatch(prompt.host, prompt.port)
                : ctx.strings
                    .firstConnection(prompt.host, prompt.port, prompt.keyType),
            style: const TextStyle(fontSize: 13),
          ),
          if (prompt.isMismatch) ...[
            const SizedBox(height: 10),
            Text(
              ctx.strings.savedFingerprint,
              style: const TextStyle(
                  fontSize: 11.5, color: MuhoColors.textSecondary),
            ),
            const SizedBox(height: 4),
            Container(
              width: double.infinity,
              padding: const EdgeInsets.all(8),
              decoration: BoxDecoration(
                color: MuhoColors.surfaceElevated,
                borderRadius: BorderRadius.circular(8),
                border: Border.all(color: MuhoColors.border),
              ),
              child: SelectableText(
                'SHA256:${prompt.expectedSha256}',
                style: const TextStyle(fontSize: 11, fontFamily: 'monospace'),
              ),
            ),
            const SizedBox(height: 8),
            Text(
              ctx.strings.newFingerprint,
              style: const TextStyle(
                  fontSize: 11.5, color: MuhoColors.statusError),
            ),
            const SizedBox(height: 4),
          ] else
            const SizedBox(height: 10),
          Container(
            width: double.infinity,
            padding: const EdgeInsets.all(10),
            decoration: BoxDecoration(
              color: MuhoColors.surfaceElevated,
              borderRadius: BorderRadius.circular(8),
              border: Border.all(
                color: prompt.isMismatch
                    ? MuhoColors.statusError.withValues(alpha: 0.65)
                    : MuhoColors.border,
              ),
            ),
            child: SelectableText(
              'SHA256:${prompt.fingerprintSha256}',
              style: const TextStyle(fontSize: 11.5, fontFamily: 'monospace'),
            ),
          ),
        ],
      ),
      actions: [
        TextButton(
          onPressed: () => Navigator.of(ctx).pop(false),
          child: Text(ctx.strings.reject),
        ),
        FilledButton(
          style: prompt.isMismatch
              ? FilledButton.styleFrom(backgroundColor: MuhoColors.statusError)
              : null,
          onPressed: () => Navigator.of(ctx).pop(true),
          child: Text(prompt.isMismatch
              ? ctx.strings.replaceKey
              : ctx.strings.trustKey),
        ),
      ],
    ),
  );
}
