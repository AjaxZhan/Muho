import 'dart:async';

import 'package:flutter/material.dart';

import '../../core/app_state.dart';
import '../../core/components.dart';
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

  Future<void> _showTelemetry(
      BuildContext context, MachineModel machine) async {
    await showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      useSafeArea: true,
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
    final strings = context.strings;
    final machines = controller.machines;
    if (controller.profiles.isEmpty) {
      return ConnectServerPage(
          title: strings.myMachines, onAdd: widget.onGoServers);
    }
    return RefreshIndicator(
      onRefresh: () => controller.refreshMachines(forceProbe: true),
      child: CustomScrollView(
        physics: const AlwaysScrollableScrollPhysics(),
        slivers: [
          SliverPadding(
            padding: const EdgeInsets.fromLTRB(18, 12, 18, 0),
            sliver: SliverToBoxAdapter(
              child: PageHeading(strings.myMachines, count: machines.length),
            ),
          ),
          SliverPadding(
            padding: const EdgeInsets.fromLTRB(18, 0, 18, 24),
            sliver: machines.isEmpty
                ? SliverToBoxAdapter(
                    child: controller.loadingMachines
                        ? const Center(child: CircularProgressIndicator())
                        : EmptyPanel(
                            icon: Icons.computer_outlined,
                            title: strings.noMachines),
                  )
                : SliverList.separated(
                    itemCount: machines.length,
                    separatorBuilder: (_, __) => const SizedBox(height: 12),
                    itemBuilder: (context, index) =>
                        _machineCard(context, machines[index]),
                  ),
          ),
        ],
      ),
    );
  }

  Widget _machineCard(BuildContext context, MachineModel machine) {
    final strings = context.strings;
    final retrying = _reconnectingMachines.contains(machine.name);
    final details = [
      if (machine.platform != null) machine.platform!,
      if (machine.hcVersion != null) 'hc ${machine.hcVersion}',
    ];
    return Card(
      child: InkWell(
        onTap: () => _showTelemetry(context, machine),
        child: Padding(
          padding: const EdgeInsets.fromLTRB(18, 16, 16, 4),
          child:
              Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Row(children: [
              Icon(machine.isHub ? Icons.dns_outlined : Icons.computer_rounded,
                  size: 22),
              const SizedBox(width: 10),
              Expanded(
                  child: Text(
                machine.labelForServer(widget.controller.serverDisplayName),
                style:
                    const TextStyle(fontSize: 17, fontWeight: FontWeight.w700),
              )),
            ]),
            const SizedBox(height: 10),
            Wrap(
                spacing: 12,
                runSpacing: 5,
                crossAxisAlignment: WrapCrossAlignment.center,
                children: [
                  StatusLabel(strings.machineState(machine.state),
                      MuhoColors.forMachineState(machine.state)),
                  if (details.isNotEmpty)
                    Text(details.join(' · '),
                        style: const TextStyle(
                            fontSize: 13, color: MuhoColors.textSecondary)),
                ]),
            if (machine.installedHarnesses.isNotEmpty) ...[
              const SizedBox(height: 6),
              Text(strings.harnesses(machine.installedHarnesses),
                  style: const TextStyle(
                      fontSize: 13, color: MuhoColors.textSecondary)),
            ],
            if (machine.why?.isNotEmpty == true) ...[
              const SizedBox(height: 6),
              Text(machine.why!,
                  style: const TextStyle(
                      fontSize: 13, color: MuhoColors.statusBlocked)),
            ],
            const SizedBox(height: 14),
            const Divider(height: 1),
            Wrap(
                spacing: 10,
                crossAxisAlignment: WrapCrossAlignment.center,
                children: [
                  Text(
                      strings.activeNodes(
                          machine.activeNodeCount, machine.totalNodeCount),
                      style: const TextStyle(
                          fontSize: 13, color: MuhoColors.textSecondary)),
                  TextButton.icon(
                    onPressed: () => _showTelemetry(context, machine),
                    icon: const Icon(Icons.speed, size: 17),
                    label: Text(strings.telemetry),
                  ),
                  if (!machine.isHub && machine.state != 'connected')
                    TextButton.icon(
                      onPressed:
                          retrying ? null : () => _reconnect(context, machine),
                      icon: retrying
                          ? const SizedBox.square(
                              dimension: 14,
                              child: CircularProgressIndicator(strokeWidth: 2))
                          : const Icon(Icons.refresh, size: 17),
                      label: Text(
                          retrying ? strings.reconnecting : strings.reconnect),
                    ),
                ]),
          ]),
        ),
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
      final t = await widget.controller.backend
          .fetchMachineTelemetry(widget.machine.name);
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
      child: SingleChildScrollView(
        padding: const EdgeInsets.all(20),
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
