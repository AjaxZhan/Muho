import 'package:flutter/material.dart';

import 'models.dart';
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
      title: Text(
        prompt.isMismatch ? '警告：SSH 主机指纹变更！' : '确认 SSH 主机指纹',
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
                ? '主机 ${prompt.host}:${prompt.port} 返回的指纹与上次保存不一致，可能存在中间人攻击或目标机器重装系统：'
                : '首次连接 ${prompt.host}:${prompt.port}（${prompt.keyType}），请核对 SHA-256 指纹：',
            style: const TextStyle(fontSize: 13),
          ),
          if (prompt.isMismatch) ...[
            const SizedBox(height: 10),
            const Text(
              '上次保存的指纹：',
              style: TextStyle(fontSize: 11.5, color: MuhoColors.textSecondary),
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
            const Text(
              '当前收到的新指纹：',
              style: TextStyle(fontSize: 11.5, color: MuhoColors.statusError),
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
          child: const Text('拒绝'),
        ),
        FilledButton(
          style: prompt.isMismatch
              ? FilledButton.styleFrom(backgroundColor: MuhoColors.statusError)
              : null,
          onPressed: () => Navigator.of(ctx).pop(true),
          child: Text(prompt.isMismatch ? '确认替换并继续' : '信任并继续'),
        ),
      ],
    ),
  );
}
