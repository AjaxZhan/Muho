import 'package:flutter/material.dart';

import 'strings.dart';
import 'theme.dart';

class MuhoMark extends StatelessWidget {
  const MuhoMark({super.key, required this.size});
  final double size;

  @override
  Widget build(BuildContext context) => Image.asset(
        'android/app/src/main/res/mipmap-xxxhdpi/ic_launcher.png',
        width: size,
        height: size,
        excludeFromSemantics: true,
      );
}

class ConnectServerPage extends StatelessWidget {
  const ConnectServerPage(
      {super.key, required this.title, required this.onAdd});
  final String title;
  final VoidCallback onAdd;

  @override
  Widget build(BuildContext context) {
    final strings = context.strings;
    return ListView(
      padding: const EdgeInsets.fromLTRB(18, 12, 18, 24),
      children: [
        PageHeading(title),
        EmptyPanel(
          icon: Icons.devices_rounded,
          title: strings.noServer,
          detail: strings.connectInfo,
          action: FilledButton.icon(
            onPressed: onAdd,
            icon: const Icon(Icons.add),
            label: Text(strings.addMuhoServer),
          ),
        ),
      ],
    );
  }
}

class PageHeading extends StatelessWidget {
  const PageHeading(this.title, {super.key, this.count});
  final String title;
  final int? count;

  @override
  Widget build(BuildContext context) => Padding(
        padding: const EdgeInsets.fromLTRB(2, 6, 2, 16),
        child: Row(children: [
          Flexible(
              child: Text(title,
                  style: const TextStyle(
                    fontSize: 28,
                    fontWeight: FontWeight.w700,
                    letterSpacing: -0.6,
                  ))),
          if (count != null) ...[
            const SizedBox(width: 10),
            Text('$count',
                style: const TextStyle(
                  fontSize: 18,
                  color: MuhoColors.textSecondary,
                )),
          ],
        ]),
      );
}

class StatusLabel extends StatelessWidget {
  const StatusLabel(this.label, this.color, {super.key});
  final String label;
  final Color color;

  @override
  Widget build(BuildContext context) => Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          DecoratedBox(
            decoration: BoxDecoration(shape: BoxShape.circle, color: color),
            child: const SizedBox.square(dimension: 7),
          ),
          const SizedBox(width: 6),
          Flexible(
              child: Text(label,
                  style: TextStyle(
                    fontSize: 13,
                    fontWeight: FontWeight.w500,
                    color: color,
                  ))),
        ],
      );
}

class EmptyPanel extends StatelessWidget {
  const EmptyPanel(
      {super.key,
      required this.icon,
      required this.title,
      this.detail,
      this.action});
  final IconData icon;
  final String title;
  final String? detail;
  final Widget? action;

  @override
  Widget build(BuildContext context) => Card(
        child: Padding(
          padding: const EdgeInsets.symmetric(horizontal: 24, vertical: 36),
          child: Column(
            children: [
              Icon(icon, size: 34),
              const SizedBox(height: 16),
              Text(title,
                  textAlign: TextAlign.center,
                  style: const TextStyle(
                      fontSize: 18, fontWeight: FontWeight.w700)),
              if (detail != null) ...[
                const SizedBox(height: 8),
                Text(detail!,
                    textAlign: TextAlign.center,
                    style: const TextStyle(
                        fontSize: 14,
                        height: 1.55,
                        color: MuhoColors.textSecondary)),
              ],
              if (action != null) ...[const SizedBox(height: 22), action!],
            ],
          ),
        ),
      );
}

/// Equal-width choices that can wrap when the system text size increases.
class MuhoSegments<T> extends StatelessWidget {
  const MuhoSegments(
      {super.key,
      required this.options,
      required this.value,
      required this.onChanged});
  final Map<T, String> options;
  final T value;
  final ValueChanged<T> onChanged;

  @override
  Widget build(BuildContext context) => Material(
        color: const Color(0xFFEAEAEC),
        borderRadius: BorderRadius.circular(25),
        child: Padding(
          padding: const EdgeInsets.all(4),
          child: Row(children: [
            for (final option in options.entries)
              Expanded(
                  child: Semantics(
                selected: option.key == value,
                inMutuallyExclusiveGroup: true,
                child: TextButton(
                  style: TextButton.styleFrom(
                    backgroundColor: option.key == value
                        ? MuhoColors.accent
                        : Colors.transparent,
                    foregroundColor: option.key == value
                        ? Colors.white
                        : MuhoColors.textSecondary,
                    minimumSize: const Size(0, 40),
                    padding:
                        const EdgeInsets.symmetric(horizontal: 6, vertical: 8),
                    tapTargetSize: MaterialTapTargetSize.shrinkWrap,
                    textStyle: Theme.of(context)
                        .textTheme
                        .labelLarge
                        ?.copyWith(fontSize: 13, fontWeight: FontWeight.w600),
                  ),
                  onPressed: () => onChanged(option.key),
                  child: Text(option.value, textAlign: TextAlign.center),
                ),
              )),
          ]),
        ),
      );
}
