import 'package:flutter/material.dart';

import '../../core/app_state.dart';
import '../../core/models.dart';
import '../../core/strings.dart';
import '../../core/theme.dart';
import 'mission_detail_screen.dart';

class MissionsTab extends StatelessWidget {
  final MuhoAppController controller;
  final VoidCallback onGoServers;

  const MissionsTab({
    super.key,
    required this.controller,
    required this.onGoServers,
  });

  Future<void> _showCreateMissionDialog(BuildContext context) async {
    final idCtrl = TextEditingController();
    final nameCtrl = TextEditingController();
    final bgCtrl = TextEditingController();
    final formKey = GlobalKey<FormState>();

    final created = await showDialog<MissionModel>(
      context: context,
      builder: (ctx) {
        var submitting = false;
        String? error;
        return StatefulBuilder(
          builder: (ctx, setState) {
            return AlertDialog(
              backgroundColor: MuhoColors.surface,
              title: Text(ctx.strings.newMission),
              content: Form(
                key: formKey,
                child: SingleChildScrollView(
                  child: Column(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      TextFormField(
                        controller: idCtrl,
                        decoration: InputDecoration(
                          labelText: 'Mission ID',
                          hintText: ctx.strings.missionIdHint,
                        ),
                        validator: (v) {
                          final s = (v ?? '').trim();
                          if (s.isEmpty) return ctx.strings.missionIdRequired;
                          if (!RegExp(r'^[a-zA-Z0-9_-]+$').hasMatch(s)) {
                            return ctx.strings.idCharacters;
                          }
                          return null;
                        },
                      ),
                      const SizedBox(height: 10),
                      TextFormField(
                        controller: nameCtrl,
                        decoration: InputDecoration(
                          labelText: ctx.strings.name,
                          hintText: ctx.strings.nameHint,
                        ),
                        validator: (v) => (v ?? '').trim().isEmpty
                            ? ctx.strings.nameRequired
                            : null,
                      ),
                      const SizedBox(height: 10),
                      TextFormField(
                        controller: bgCtrl,
                        maxLines: 2,
                        decoration: InputDecoration(
                          labelText: ctx.strings.background,
                        ),
                      ),
                      if (error != null) ...[
                        const SizedBox(height: 8),
                        Text(
                          error!,
                          style: const TextStyle(
                            color: MuhoColors.statusError,
                            fontSize: 12,
                          ),
                        ),
                      ],
                    ],
                  ),
                ),
              ),
              actions: [
                TextButton(
                  onPressed: submitting ? null : () => Navigator.of(ctx).pop(),
                  child: Text(ctx.strings.cancel),
                ),
                FilledButton(
                  onPressed: submitting
                      ? null
                      : () async {
                          if (!formKey.currentState!.validate()) return;
                          setState(() {
                            submitting = true;
                            error = null;
                          });
                          try {
                            final m = await controller.backend.createMission(
                              id: idCtrl.text.trim(),
                              name: nameCtrl.text.trim(),
                              background: bgCtrl.text.trim(),
                            );
                            if (ctx.mounted) Navigator.of(ctx).pop(m);
                          } catch (e) {
                            controller.checkAuthRevoked(e);
                            if (ctx.mounted) {
                              setState(() {
                                submitting = false;
                                error = e.toString();
                              });
                            }
                          }
                        },
                  child: submitting
                      ? const SizedBox(
                          width: 14,
                          height: 14,
                          child: CircularProgressIndicator(strokeWidth: 2),
                        )
                      : Text(ctx.strings.create),
                ),
              ],
            );
          },
        );
      },
    );

    idCtrl.dispose();
    nameCtrl.dispose();
    bgCtrl.dispose();

    if (created != null) {
      await controller.refreshMissions();
      if (context.mounted) {
        await Navigator.of(context).push(
          MaterialPageRoute<void>(
            builder: (_) => MissionDetailScreen(
              controller: controller,
              missionId: created.id,
            ),
          ),
        );
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    if (controller.profiles.isEmpty) {
      return Center(
        child: Padding(
          padding: const EdgeInsets.all(24),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              const Icon(Icons.cloud_off_outlined,
                  size: 48, color: MuhoColors.textSecondary),
              const SizedBox(height: 12),
              Text(
                context.strings.noServer,
                style:
                    const TextStyle(fontSize: 16, fontWeight: FontWeight.w600),
              ),
              const SizedBox(height: 6),
              Text(
                context.strings.connectInfo,
                textAlign: TextAlign.center,
                style: const TextStyle(
                    fontSize: 13, color: MuhoColors.textSecondary),
              ),
              const SizedBox(height: 16),
              FilledButton.icon(
                onPressed: onGoServers,
                icon: const Icon(Icons.add),
                label: Text(context.strings.addMuhoServer),
              ),
            ],
          ),
        ),
      );
    }

    return Scaffold(
      backgroundColor: Colors.transparent,
      floatingActionButton:
          controller.connectionState == ConnectionBannerState.connected
              ? FloatingActionButton.extended(
                  heroTag: 'new_mission_fab',
                  onPressed: () => _showCreateMissionDialog(context),
                  icon: const Icon(Icons.add),
                  label: Text(context.strings.newMission),
                )
              : null,
      body: RefreshIndicator(
        onRefresh: () => controller.refreshMissions(),
        child: controller.missions.isEmpty
            ? ListView(
                physics: const AlwaysScrollableScrollPhysics(),
                children: [
                  SizedBox(
                    height: MediaQuery.of(context).size.height * 0.55,
                    child: Center(
                      child: controller.loadingMissions
                          ? const CircularProgressIndicator()
                          : Column(
                              mainAxisSize: MainAxisSize.min,
                              children: [
                                const Icon(Icons.workspaces_outline,
                                    size: 44, color: MuhoColors.textSecondary),
                                const SizedBox(height: 10),
                                Text(
                                  context.strings.noMissions,
                                  style: const TextStyle(
                                    fontSize: 15,
                                    fontWeight: FontWeight.w600,
                                  ),
                                ),
                                const SizedBox(height: 6),
                                Text(
                                  context.strings.newMissionHint,
                                  textAlign: TextAlign.center,
                                  style: const TextStyle(
                                    fontSize: 13,
                                    color: MuhoColors.textSecondary,
                                  ),
                                ),
                              ],
                            ),
                    ),
                  ),
                ],
              )
            : ListView.separated(
                padding: const EdgeInsets.fromLTRB(14, 14, 14, 88),
                itemCount: controller.missions.length,
                separatorBuilder: (_, __) => const SizedBox(height: 10),
                itemBuilder: (context, idx) {
                  final m = controller.missions[idx];
                  return _MissionCard(
                    mission: m,
                    onTap: () {
                      Navigator.of(context).push(
                        MaterialPageRoute<void>(
                          builder: (_) => MissionDetailScreen(
                            controller: controller,
                            missionId: m.id,
                          ),
                        ),
                      );
                    },
                  );
                },
              ),
      ),
    );
  }
}

class _MissionCard extends StatelessWidget {
  final MissionModel mission;
  final VoidCallback onTap;

  const _MissionCard({required this.mission, required this.onTap});

  @override
  Widget build(BuildContext context) {
    return Card(
      child: InkWell(
        onTap: onTap,
        borderRadius: BorderRadius.circular(12),
        child: Padding(
          padding: const EdgeInsets.all(14),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Row(
                children: [
                  Expanded(
                    child: Text(
                      mission.name.isNotEmpty ? mission.name : mission.id,
                      style: const TextStyle(
                        fontSize: 16,
                        fontWeight: FontWeight.w600,
                      ),
                    ),
                  ),
                  const Icon(Icons.chevron_right,
                      size: 20, color: MuhoColors.textSecondary),
                ],
              ),
              if (mission.background.trim().isNotEmpty) ...[
                const SizedBox(height: 4),
                Text(
                  mission.background.trim(),
                  maxLines: 2,
                  overflow: TextOverflow.ellipsis,
                  style: const TextStyle(
                    fontSize: 12.5,
                    color: MuhoColors.textSecondary,
                  ),
                ),
              ],
              const SizedBox(height: 10),
              Wrap(
                spacing: 8,
                runSpacing: 6,
                children: [
                  _Badge(
                    label: context.strings.nodeCount(mission.nodes.length),
                    color: MuhoColors.textSecondary,
                  ),
                  if (mission.workingCount > 0)
                    _Badge(
                      label: context.strings.working(mission.workingCount),
                      color: MuhoColors.statusWorking,
                    ),
                  if (mission.attentionCount > 0)
                    _Badge(
                      label: context.strings.attention(mission.attentionCount),
                      color: MuhoColors.statusBlocked,
                    ),
                ],
              ),
            ],
          ),
        ),
      ),
    );
  }
}

class _Badge extends StatelessWidget {
  final String label;
  final Color color;

  const _Badge({required this.label, required this.color});

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
      decoration: BoxDecoration(
        color: color.withValues(alpha: 0.14),
        borderRadius: BorderRadius.circular(6),
      ),
      child: Text(
        label,
        style: TextStyle(
          fontSize: 11.5,
          fontWeight: FontWeight.w600,
          color: color,
        ),
      ),
    );
  }
}
