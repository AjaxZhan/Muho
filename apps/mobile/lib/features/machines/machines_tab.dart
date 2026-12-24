import 'dart:async';

import 'package:flutter/material.dart';

import '../../core/app_state.dart';
import '../../core/models.dart';
import '../../core/strings.dart';
import '../../core/theme.dart';

class MachinesTab extends StatefulWidget {
  final MuhoAppController controller;
  final VoidCallback onGoServers;

  const MachinesTab({
    super.key,
    required this.controller,
    required this.onGoServers,
  });

  @override
  State<MachinesTab> createState() => _MachinesTabState();
}

class _MachinesTabState extends State<MachinesTab> {
  final Set<String> _reconnectingMachines = {};

  Future<void> _showTelemetry(BuildContext context, MachineModel machine) async {
    await showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      backgroundColor: MuhoColors.surface,
      shape: const RoundedRectangleBorder(
        borderRadius: BorderRadius.vertical(top: Radius.circular(18)),
      ),
      builder: (_) => _MachineTelemetrySheet(
        controller: widget.controller,
        machine: machine,
      ),
    );
  }

  Future<void> _reconnect(BuildContext context, MachineModel machine) async {
    if (_reconnectingMachines.contains(machine.name)) return;
    setState(() => _reconnectingMachines.add(machine.name));
    try {
      await widget.controller.backend.reconnectMachine(machine.name);
      await widget.controller.refreshMachines(forceProbe: true);
      if (context.mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text(context.strings.reconnectingTo(machine.name))),
        );
      }
    } catch (e) {
      widget.controller.checkAuthRevoked(e);
      if (context.mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text(context.strings.reconnectFailed(e))),
        );
      }
    } finally {
      if (mounted) {
        setState(() => _reconnectingMachines.remove(machine.name));
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final controller = widget.controller;
    if (controller.profiles.isEmpty) {
      return Center(
        child: FilledButton.icon(
          onPressed: widget.onGoServers,
          icon: const Icon(Icons.add),
          label: Text(context.strings.addServerFirst),
        ),
      );
    }

    return RefreshIndicator(
      onRefresh: () => controller.refreshMachines(forceProbe: true),
      child: controller.machines.isEmpty
          ? ListView(
              physics: const AlwaysScrollableScrollPhysics(),
              children: [
                SizedBox(
                  height: MediaQuery.of(context).size.height * 0.55,
                  child: Center(
                    child: controller.loadingMachines
                        ? const CircularProgressIndicator()
                        : Text(
                            context.strings.noMachines,
                            style: const TextStyle(
                                color: MuhoColors.textSecondary),
                          ),
                  ),
                ),
              ],
            )
          : ListView.separated(
              padding: const EdgeInsets.all(14),
              itemCount: controller.machines.length,
              separatorBuilder: (_, __) => const SizedBox(height: 10),
              itemBuilder: (context, idx) {
                final m = controller.machines[idx];
                final color = MuhoColors.forMachineState(m.state);
                final label = m.labelForServer(controller.serverDisplayName);

                return Card(
                  child: InkWell(
                    onTap: () => _showTelemetry(context, m),
                    borderRadius: BorderRadius.circular(12),
                    child: Padding(
                      padding: const EdgeInsets.all(14),
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Row(
                            children: [
                              Container(
                                width: 10,
                                height: 10,
                                decoration: BoxDecoration(
                                  color: color,
                                  shape: BoxShape.circle,
                                ),
                              ),
                              const SizedBox(width: 8),
                              Expanded(
                                child: Text(
                                  label,
                                  style: const TextStyle(
                                    fontSize: 15.5,
                                    fontWeight: FontWeight.w600,
                                  ),
                                ),
                              ),
                              Container(
                                padding: const EdgeInsets.symmetric(
                                    horizontal: 7, vertical: 2),
                                decoration: BoxDecoration(
                                  color: color.withValues(alpha: 0.14),
                                  borderRadius: BorderRadius.circular(6),
                                ),
                                child: Text(
                                  context.strings.machineState(m.state),
                                  style: TextStyle(
                                    fontSize: 11,
                                    fontWeight: FontWeight.w600,
                                    color: color,
                                  ),
                                ),
                              ),
                            ],
                          ),
                          const SizedBox(height: 8),
                          Wrap(
                            spacing: 10,
                            runSpacing: 4,
                            children: [
                              if (m.platform != null)
                                Text(
                                  m.platform!,
                                  style: const TextStyle(
                                    fontSize: 12,
                                    color: MuhoColors.textSecondary,
                                  ),
                                ),
                              if (m.hcVersion != null)
                                Text(
                                  'hc ${m.hcVersion}',
                                  style: const TextStyle(
                                    fontSize: 12,
                                    color: MuhoColors.textSecondary,
                                  ),
                                ),
                              Text(
                                context.strings.activeNodes(
                                    m.activeNodeCount, m.totalNodeCount),
                                style: const TextStyle(
                                  fontSize: 12,
                                  color: MuhoColors.accent,
                                ),
                              ),
                            ],
                          ),
                          if (m.installedHarnesses.isNotEmpty) ...[
                            const SizedBox(height: 6),
                            Text(
                              context.strings.harnesses(m.installedHarnesses),
                              style: const TextStyle(
                                fontSize: 11.5,
                                color: MuhoColors.textSecondary,
                              ),
                            ),
                          ],
                          if (m.why != null && m.why!.isNotEmpty) ...[
                            const SizedBox(height: 6),
                            Text(
                              m.why!,
                              style: const TextStyle(
                                fontSize: 11.5,
                                color: MuhoColors.statusBlocked,
                              ),
                            ),
                          ],
                          const SizedBox(height: 8),
                          Wrap(
                            alignment: WrapAlignment.end,
                            children: [
                              TextButton.icon(
                                onPressed: () => _showTelemetry(context, m),
                                icon: const Icon(Icons.speed, size: 16),
                                label: Text(context.strings.telemetry),
                              ),
                              if (!m.isHub && m.state != 'connected')
                                FilledButton.tonalIcon(
                                  onPressed: _reconnectingMachines.contains(m.name)
                                      ? null
                                      : () => _reconnect(context, m),
                                  icon: _reconnectingMachines.contains(m.name)
                                      ? const SizedBox(
                                          width: 14,
                                          height: 14,
                                          child: CircularProgressIndicator(
                                              strokeWidth: 2),
                                        )
                                      : const Icon(Icons.refresh, size: 16),
                                  label: Text(
                                    _reconnectingMachines.contains(m.name)
                                        ? context.strings.reconnecting
                                        : context.strings.reconnect,
                                  ),
                                ),
                            ],
                          ),
                        ],
                      ),
                    ),
                  ),
                );
              },
            ),
    );
  }
}

class _MachineTelemetrySheet extends StatefulWidget {
  final MuhoAppController controller;
  final MachineModel machine;

  const _MachineTelemetrySheet({
    required this.controller,
    required this.machine,
  });

  @override
  State<_MachineTelemetrySheet> createState() => _MachineTelemetrySheetState();
}

class _MachineTelemetrySheetState extends State<_MachineTelemetrySheet> {
  TelemetryModel? _telemetry;
  bool _loading = true;
  String? _error;

  @override
  void initState() {
    super.initState();
    unawaited(_load());
  }

  Future<void> _load() async {
    setState(() {
      _loading = true;
      _error = null;
    });
    try {
      final t =
          await widget.controller.backend.fetchMachineTelemetry(widget.machine.name);
      if (!mounted) return;
      setState(() {
        _telemetry = t;
        _loading = false;
      });
    } catch (e) {
      widget.controller.checkAuthRevoked(e);
      if (!mounted) return;
      setState(() {
        _error = e.toString();
        _loading = false;
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    final label =
        widget.machine.labelForServer(widget.controller.serverDisplayName);
    return SafeArea(
      child: Padding(
        padding: const EdgeInsets.all(16),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(
              children: [
                Expanded(
                  child: Text(
                    context.strings.liveTelemetry(label),
                    style: const TextStyle(
                        fontSize: 16, fontWeight: FontWeight.w700),
                  ),
                ),
                IconButton(
                  tooltip: context.strings.refresh,
                  onPressed: _loading ? null : _load,
                  icon: const Icon(Icons.refresh),
                ),
              ],
            ),
            const Divider(),
            if (_loading)
              const Padding(
                padding: EdgeInsets.symmetric(vertical: 32),
                child: Center(child: CircularProgressIndicator()),
              )
            else if (_error != null)
              Padding(
                padding: const EdgeInsets.symmetric(vertical: 16),
                child: Text(
                  _error!,
                  style: const TextStyle(color: MuhoColors.statusError),
                ),
              )
            else if (_telemetry != null && !_telemetry!.online)
              Padding(
                padding: const EdgeInsets.symmetric(vertical: 16),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Row(
                      children: [
                        const Icon(Icons.cloud_off,
                            size: 18, color: MuhoColors.statusBlocked),
                        const SizedBox(width: 8),
                        Expanded(
                            child: Text(
                          context.strings.unreachable,
                          style: const TextStyle(
                            fontSize: 13.5,
                            fontWeight: FontWeight.w600,
                            color: MuhoColors.statusBlocked,
                          ),
                        )),
                      ],
                    ),
                    if (_telemetry!.error != null &&
                        _telemetry!.error!.trim().isNotEmpty) ...[
                      const SizedBox(height: 8),
                      Text(
                        _telemetry!.error!,
                        style: const TextStyle(
                          fontSize: 12,
                          color: MuhoColors.textSecondary,
                        ),
                      ),
                    ],
                  ],
                ),
              )
            else if (_telemetry != null) ...[
              _MetricRow(
                label: context.strings.system,
                value:
                    '${_telemetry!.hostname ?? "--"} · ${_telemetry!.osName ?? "--"}',
              ),
              _MetricRow(
                label: 'CPU',
                value: context.strings.cpuUsage(
                    _telemetry!.cpuUsagePercent?.toStringAsFixed(1) ?? "--",
                    _telemetry!.cpuCores),
              ),
              _MetricRow(
                label: context.strings.memory,
                value:
                    '${formatBytes(_telemetry!.memUsedBytes)} / ${formatBytes(_telemetry!.memTotalBytes)} (${_telemetry!.memUsagePercent?.toStringAsFixed(1) ?? "--"}%)',
              ),
              if (_telemetry!.gpus.isNotEmpty) ...[
                const SizedBox(height: 8),
                const Text(
                  'GPU',
                  style: TextStyle(fontSize: 13, fontWeight: FontWeight.w600),
                ),
                for (final g in _telemetry!.gpus)
                  Padding(
                    padding: const EdgeInsets.only(top: 4),
                    child: Text(
                      '• ${g.name}: ${g.utilizationPercent?.toStringAsFixed(0) ?? "--"}% · '
                      '${formatBytes(g.memoryUsedBytes)}/${formatBytes(g.memoryTotalBytes)}'
                      '${g.temperatureC != null ? " · ${g.temperatureC!.toStringAsFixed(0)}°C" : ""}',
                      style: const TextStyle(
                        fontSize: 12.5,
                        color: MuhoColors.textSecondary,
                      ),
                    ),
                  ),
              ],
            ],
            const SizedBox(height: 12),
          ],
        ),
      ),
    );
  }
}

class _MetricRow extends StatelessWidget {
  final String label;
  final String value;

  const _MetricRow({required this.label, required this.value});

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 5),
      child: Row(
        children: [
          SizedBox(
            width: 64,
            child: Text(
              label,
              style: const TextStyle(
                fontSize: 13,
                color: MuhoColors.textSecondary,
              ),
            ),
          ),
          Expanded(
            child: Text(
              value,
              style: const TextStyle(fontSize: 13.5, fontWeight: FontWeight.w500),
            ),
          ),
        ],
      ),
    );
  }
}
