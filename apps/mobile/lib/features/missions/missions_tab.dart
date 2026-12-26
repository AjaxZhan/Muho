import 'package:flutter/material.dart';

import '../../core/app_state.dart';
import '../../core/components.dart';
import '../../core/models.dart';
import '../../core/strings.dart';
import '../../core/theme.dart';
import 'mission_detail_screen.dart';

enum _MissionFilter { all, working, attention }

class MissionsTab extends StatefulWidget {
  final MuhoAppController controller;
  final VoidCallback onGoServers;

  const MissionsTab({
    super.key,
    required this.controller,
    required this.onGoServers,
  });

  @override
  State<MissionsTab> createState() => _MissionsTabState();
}

class _MissionsTabState extends State<MissionsTab> {
  _MissionFilter _filter = _MissionFilter.all;

  MuhoAppController get controller => widget.controller;

  Future<void> _showCreateMissionSheet(BuildContext context) async {
    final created = await showModalBottomSheet<MissionModel>(
      context: context,
      useSafeArea: true,
      isScrollControlled: true,
      builder: (_) => _CreateMissionSheet(controller: controller),
    );

    if (created != null && mounted) {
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
    final strings = context.strings;
    if (controller.profiles.isEmpty) {
      return ConnectServerPage(
          title: strings.myMissions, onAdd: widget.onGoServers);
    }

    final missions = controller.missions;
    final visible = switch (_filter) {
      _MissionFilter.all => missions,
      _MissionFilter.working =>
        missions.where((m) => m.workingCount > 0).toList(),
      _MissionFilter.attention =>
        missions.where((m) => m.attentionCount > 0).toList(),
    };
    final connected =
        controller.connectionState == ConnectionBannerState.connected;
    return Scaffold(
      backgroundColor: Colors.transparent,
      floatingActionButton: connected
          ? FloatingActionButton(
              heroTag: 'new_mission_fab',
              tooltip: strings.newMission,
              onPressed: () => _showCreateMissionSheet(context),
              child: const Icon(Icons.add, size: 27),
            )
          : null,
      body: RefreshIndicator(
        onRefresh: () => controller.refreshMissions(),
        child: CustomScrollView(
          physics: const AlwaysScrollableScrollPhysics(),
          slivers: [
            SliverPadding(
              padding: const EdgeInsets.fromLTRB(18, 12, 18, 16),
              sliver: SliverToBoxAdapter(
                child: Column(
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    children: [
                      PageHeading(strings.myMissions, count: visible.length),
                      if (missions.isNotEmpty)
                        MuhoSegments(
                          value: _filter,
                          options: {
                            _MissionFilter.all: strings.all,
                            _MissionFilter.working:
                                strings.nodeStatus('working'),
                            _MissionFilter.attention: strings.attentionFilter,
                          },
                          onChanged: (value) => setState(() => _filter = value),
                        ),
                    ]),
              ),
            ),
            SliverPadding(
              padding: const EdgeInsets.fromLTRB(18, 0, 18, 88),
              sliver: visible.isEmpty
                  ? SliverToBoxAdapter(
                      child: missions.isEmpty && controller.loadingMissions
                          ? const Center(child: CircularProgressIndicator())
                          : EmptyPanel(
                              icon: Icons.layers_outlined,
                              title: missions.isEmpty
                                  ? strings.noMissions
                                  : _filter == _MissionFilter.working
                                      ? strings.noWorking
                                      : strings.noAttention,
                              detail: missions.isEmpty && connected
                                  ? strings.newMissionHint
                                  : null,
                            ),
                    )
                  : SliverList.separated(
                      itemCount: visible.length,
                      separatorBuilder: (_, __) => const SizedBox(height: 12),
                      itemBuilder: (context, idx) {
                        final mission = visible[idx];
                        return _MissionCard(
                          mission: mission,
                          onTap: () => Navigator.of(context).push(
                            MaterialPageRoute<void>(
                              builder: (_) => MissionDetailScreen(
                                controller: controller,
                                missionId: mission.id,
                              ),
                            ),
                          ),
                        );
                      },
                    ),
            ),
          ],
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
    final strings = context.strings;
    final working = mission.workingCount;
    final attention = mission.attentionCount;
    return Card(
      child: InkWell(
        onTap: onTap,
        child: Padding(
          padding: const EdgeInsets.fromLTRB(18, 16, 16, 15),
          child:
              Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Row(children: [
              const Icon(Icons.folder_open_rounded, size: 23),
              const SizedBox(width: 10),
              Expanded(
                  child: Text(
                mission.name.isNotEmpty ? mission.name : mission.id,
                maxLines: 2,
                overflow: TextOverflow.ellipsis,
                style:
                    const TextStyle(fontSize: 17, fontWeight: FontWeight.w700),
              )),
              const Icon(Icons.chevron_right_rounded,
                  size: 22, color: MuhoColors.textSecondary),
            ]),
            if (mission.background.trim().isNotEmpty) ...[
              const SizedBox(height: 8),
              Text(mission.background.trim(),
                  maxLines: 2,
                  overflow: TextOverflow.ellipsis,
                  style: const TextStyle(
                      fontSize: 14,
                      height: 1.45,
                      color: MuhoColors.textSecondary)),
            ],
            const Divider(height: 24),
            Wrap(
                spacing: 16,
                runSpacing: 6,
                crossAxisAlignment: WrapCrossAlignment.center,
                children: [
                  Text(strings.nodeCount(mission.nodes.length),
                      style: const TextStyle(
                          fontSize: 13, color: MuhoColors.textSecondary)),
                  if (working > 0)
                    StatusLabel(
                        strings.working(working), MuhoColors.statusWorking),
                  if (attention > 0)
                    StatusLabel(
                        strings.attention(attention), MuhoColors.statusBlocked),
                ]),
          ]),
        ),
      ),
    );
  }
}

class _CreateMissionSheet extends StatefulWidget {
  const _CreateMissionSheet({required this.controller});
  final MuhoAppController controller;

  @override
  State<_CreateMissionSheet> createState() => _CreateMissionSheetState();
}

class _CreateMissionSheetState extends State<_CreateMissionSheet> {
  final _form = GlobalKey<FormState>();
  final _id = TextEditingController();
  final _name = TextEditingController();
  final _background = TextEditingController();
  bool _submitting = false;
  String? _error;

  @override
  void dispose() {
    _id.dispose();
    _name.dispose();
    _background.dispose();
    super.dispose();
  }

  Future<void> _submit() async {
    if (_submitting || !_form.currentState!.validate()) return;
    setState(() {
      _submitting = true;
      _error = null;
    });
    final controller = widget.controller;
    try {
      final mission = await controller.backend.createMission(
        id: _id.text.trim(),
        name: _name.text.trim(),
        background: _background.text.trim(),
      );
      if (mounted && ModalRoute.of(context)?.isCurrent == true) {
        Navigator.of(context).pop(mission);
      }
    } catch (error) {
      controller.checkAuthRevoked(error);
      if (!mounted) return;
      setState(() {
        _submitting = false;
        _error = error.toString();
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    final strings = context.strings;
    return SafeArea(
      child: SingleChildScrollView(
        padding: EdgeInsets.fromLTRB(
            16, 14, 16, 16 + MediaQuery.viewInsetsOf(context).bottom),
        child: Form(
          key: _form,
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Row(children: [
                Expanded(
                    child: Text(strings.newMission,
                        style: const TextStyle(
                          fontSize: 17,
                          fontWeight: FontWeight.w700,
                        ))),
                IconButton(
                  onPressed:
                      _submitting ? null : () => Navigator.of(context).pop(),
                  tooltip: strings.close,
                  icon: const Icon(Icons.close),
                ),
              ]),
              const SizedBox(height: 8),
              TextFormField(
                controller: _id,
                textInputAction: TextInputAction.next,
                decoration: InputDecoration(
                    labelText: 'Mission ID', hintText: strings.missionIdHint),
                validator: (value) {
                  final id = (value ?? '').trim();
                  if (id.isEmpty) return strings.missionIdRequired;
                  if (!RegExp(r'^[a-zA-Z0-9_-]+$').hasMatch(id)) {
                    return strings.idCharacters;
                  }
                  return null;
                },
              ),
              const SizedBox(height: 10),
              TextFormField(
                controller: _name,
                textInputAction: TextInputAction.next,
                decoration: InputDecoration(
                    labelText: strings.name, hintText: strings.nameHint),
                validator: (value) =>
                    (value ?? '').trim().isEmpty ? strings.nameRequired : null,
              ),
              const SizedBox(height: 10),
              TextFormField(
                controller: _background,
                maxLines: 2,
                decoration: InputDecoration(labelText: strings.background),
              ),
              if (_error != null) ...[
                const SizedBox(height: 8),
                Text(_error!,
                    style: const TextStyle(
                        color: MuhoColors.statusError, fontSize: 13)),
              ],
              const SizedBox(height: 16),
              FilledButton(
                onPressed: _submitting ? null : _submit,
                child: _submitting
                    ? const SizedBox.square(
                        dimension: 16,
                        child: CircularProgressIndicator(strokeWidth: 2))
                    : Text(strings.create),
              ),
            ],
          ),
        ),
      ),
    );
  }
}
