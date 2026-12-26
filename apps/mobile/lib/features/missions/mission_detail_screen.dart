import 'dart:async';

import 'package:flutter/material.dart';

import '../../core/app_state.dart';
import '../../core/components.dart';
import '../../core/models.dart';
import '../../core/storage.dart';
import '../../core/strings.dart';
import '../../core/theme.dart';
import '../terminal/node_terminal_screen.dart';
import 'create_node_sheet.dart';

class MissionDetailScreen extends StatefulWidget {
  final MuhoAppController controller;
  final String missionId;

  const MissionDetailScreen({
    super.key,
    required this.controller,
    required this.missionId,
  });

  @override
  State<MissionDetailScreen> createState() => _MissionDetailScreenState();
}

class _MissionDetailScreenState extends State<MissionDetailScreen> {
  StreamSubscription<MissionStreamEvent>? _eventSub;
  Timer? _refreshDebounce;
  Timer? _resubscribeTimer;
  int _resubscribeAttempt = 0;
  int _lastReconnectNonce = 0;
  late final String _streamId;
  bool _reconciling = false;
  bool _disposed = false;

  @override
  void initState() {
    super.initState();
    _streamId = generateRandomId('ms_${widget.missionId}');
    _lastReconnectNonce = widget.controller.reconnectNonce;
    widget.controller.addListener(_onControllerChanged);
    unawaited(widget.controller.refreshMission(widget.missionId));
    _subscribeEvents();
  }

  void _onControllerChanged() {
    if (_disposed || !mounted) return;
    if (widget.controller.reconnectNonce != _lastReconnectNonce) {
      _lastReconnectNonce = widget.controller.reconnectNonce;
      _resubscribeAttempt = 0;
      _resubscribeTimer?.cancel();
      unawaited(widget.controller.refreshMission(widget.missionId));
      _subscribeEvents();
    }
  }

  void _scheduleResubscribe() {
    if (_disposed ||
        !mounted ||
        widget.controller.connectionState == ConnectionBannerState.authRevoked) {
      return;
    }
    _resubscribeTimer?.cancel();
    _resubscribeAttempt = (_resubscribeAttempt + 1).clamp(1, 5);
    final delaySec = (1 << (_resubscribeAttempt - 1)).clamp(1, 10);
    _resubscribeTimer = Timer(Duration(seconds: delaySec), () {
      if (!_disposed && mounted) {
        _subscribeEvents();
      }
    });
  }

  void _subscribeEvents() {
    _resubscribeTimer?.cancel();
    _eventSub?.cancel();
    _eventSub = widget.controller.backend
        .subscribeMissionEvents(
          missionId: widget.missionId,
          streamId: _streamId,
        )
        .listen(
      (ev) {
        if (!mounted || _disposed) return;
        if (ev.authRevoked) {
          widget.controller.markAuthRevokedFromStream();
          return;
        }
        if (ev.eventType == 'closed') {
          _scheduleResubscribe();
          return;
        }
        _resubscribeAttempt = 0;
        _refreshDebounce?.cancel();
        _refreshDebounce = Timer(const Duration(milliseconds: 350), () {
          if (mounted) {
            unawaited(widget.controller.refreshMission(widget.missionId));
          }
        });
      },
      onError: (Object err) {
        if (!mounted || _disposed) return;
        if (widget.controller.checkAuthRevoked(err)) return;
        _scheduleResubscribe();
      },
      onDone: () {
        if (!mounted || _disposed) return;
        _scheduleResubscribe();
      },
    );
  }

  @override
  void dispose() {
    _disposed = true;
    widget.controller.removeListener(_onControllerChanged);
    _resubscribeTimer?.cancel();
    _refreshDebounce?.cancel();
    _eventSub?.cancel();
    unawaited(widget.controller.backend.unsubscribeMissionEvents(_streamId));
    super.dispose();
  }

  MissionModel? _currentMission() {
    for (final m in widget.controller.missions) {
      if (m.id == widget.missionId) return m;
    }
    return null;
  }

  Future<void> _reconcile() async {
    setState(() => _reconciling = true);
    try {
      await widget.controller.backend.reconcileMission(widget.missionId);
      await widget.controller.refreshMission(widget.missionId);
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text(context.strings.reconciled)),
        );
      }
    } catch (e) {
      widget.controller.checkAuthRevoked(e);
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text(context.strings.reconcileFailed(e))),
        );
      }
    } finally {
      if (mounted) setState(() => _reconciling = false);
    }
  }

  Future<void> _openCreateNode(MissionModel mission) async {
    final outcome = await showModalBottomSheet<CreateNodeSheetOutcome>(
      context: context,
      isScrollControlled: true,
      useSafeArea: true,
      builder: (_) => CreateNodeSheet(
        controller: widget.controller,
        mission: mission,
      ),
    );
    if (outcome != null && mounted) {
      final created = outcome.result;
      if (created.sendError != null &&
          outcome.initialPrompt != null &&
          outcome.initialPrompt!.isNotEmpty) {
        widget.controller.setDraft(
          widget.missionId,
          created.nodeId,
          outcome.initialPrompt!,
        );
      }
      if (!created.spawnOk || created.sendError != null) {
        final warnMsg = !created.spawnOk
            ? context.strings
                .startFailed(created.reconcileState, created.sendError != null)
            : context.strings.firstTaskFailed(created.sendError!);
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(
              content: Text(warnMsg), duration: const Duration(seconds: 4)),
        );
      }
      await widget.controller.refreshMission(widget.missionId);
      if (!mounted) return;
      final refreshed = _currentMission();
      final newNode =
          refreshed?.nodes.where((n) => n.id == created.nodeId).firstOrNull;
      if (newNode != null) {
        await Navigator.of(context).push(
          MaterialPageRoute<void>(
            builder: (_) => NodeTerminalScreen(
              controller: widget.controller,
              missionId: widget.missionId,
              initialNode: newNode,
            ),
          ),
        );
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    return AnimatedBuilder(
      animation: widget.controller,
      builder: (context, _) {
        final mission = _currentMission();
        final flattened = mission == null
            ? const <({NodeModel node, int depth})>[]
            : flattenNodeTree(mission.nodes);

        return Scaffold(
          appBar: AppBar(
            title: Text(mission?.name ?? widget.missionId,
                maxLines: 1, overflow: TextOverflow.ellipsis),
            actions: [
              IconButton(
                tooltip: context.strings.reconcile,
                icon: _reconciling
                    ? const SizedBox(
                        width: 18,
                        height: 18,
                        child: CircularProgressIndicator(strokeWidth: 2),
                      )
                    : const Icon(Icons.sync),
                onPressed: _reconciling ? null : _reconcile,
              ),
            ],
          ),
          floatingActionButton: mission != null
              ? FloatingActionButton.extended(
                  heroTag: 'create_node_fab',
                  onPressed: () => _openCreateNode(mission),
                  icon: const Icon(Icons.add),
                  label: Text(context.strings.createNode),
                )
              : null,
          body: RefreshIndicator(
            onRefresh: () => widget.controller.refreshMission(widget.missionId),
            child: flattened.isEmpty
                ? ListView(
                    padding: const EdgeInsets.fromLTRB(18, 12, 18, 92),
                    physics: const AlwaysScrollableScrollPhysics(),
                    children: [
                      EmptyPanel(
                        icon: Icons.account_tree_outlined,
                        title: context.strings.noNodes,
                        detail: context.strings.createNodeHint,
                      ),
                    ],
                  )
                : ListView.builder(
                    physics: const AlwaysScrollableScrollPhysics(),
                    padding: const EdgeInsets.fromLTRB(18, 0, 18, 92),
                    itemCount: flattened.length,
                    itemBuilder: (context, idx) {
                      final entry = flattened[idx];
                      return _NodeTreeTile(
                        node: entry.node,
                        depth: entry.depth,
                        lastInGroup: idx == flattened.length - 1 ||
                            flattened[idx + 1].depth == 0,
                        serverDisplayName: widget.controller.serverDisplayName,
                        onTap: () {
                          Navigator.of(context).push(
                            MaterialPageRoute<void>(
                              builder: (_) => NodeTerminalScreen(
                                controller: widget.controller,
                                missionId: widget.missionId,
                                initialNode: entry.node,
                              ),
                            ),
                          );
                        },
                      );
                    },
                  ),
          ),
        );
      },
    );
  }
}

class _NodeTreeTile extends StatelessWidget {
  final NodeModel node;
  final int depth;
  final bool lastInGroup;
  final String? serverDisplayName;
  final VoidCallback onTap;

  const _NodeTreeTile({
    required this.node,
    required this.depth,
    required this.lastInGroup,
    required this.serverDisplayName,
    required this.onTap,
  });

  @override
  Widget build(BuildContext context) {
    final status = node.effectiveStatusLabel;
    final statusColor = MuhoColors.forNodeStatus(status);
    final machineLabel = node.machine == 'local' &&
            serverDisplayName != null &&
            serverDisplayName!.isNotEmpty
        ? '$serverDisplayName (Server)'
        : node.machine;

    const round = Radius.circular(20);
    final root = depth == 0;
    return Padding(
      padding: EdgeInsets.only(top: root ? 12 : 0),
      child: Material(
        color: MuhoColors.surface,
        borderRadius: BorderRadius.vertical(
          top: root ? round : Radius.zero,
          bottom: lastInGroup ? round : Radius.zero,
        ),
        clipBehavior: Clip.antiAlias,
        child: InkWell(
          onTap: onTap,
          child: Column(children: [
            if (!root) const Divider(height: 1, indent: 44, endIndent: 16),
            Padding(
              padding: EdgeInsets.fromLTRB(
                  16 + depth.clamp(0, 4) * 12.0, 15, 14, 15),
              child:
                  Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
                Icon(
                    root
                        ? Icons.terminal_rounded
                        : Icons.subdirectory_arrow_right_rounded,
                    size: 21,
                    color: root
                        ? MuhoColors.textPrimary
                        : MuhoColors.textSecondary),
                const SizedBox(width: 10),
                Expanded(
                    child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                      Text(node.displayName,
                          maxLines: 2,
                          overflow: TextOverflow.ellipsis,
                          style: const TextStyle(
                              fontSize: 16, fontWeight: FontWeight.w700)),
                      const SizedBox(height: 5),
                      Wrap(
                          spacing: 10,
                          runSpacing: 4,
                          crossAxisAlignment: WrapCrossAlignment.center,
                          children: [
                            StatusLabel(context.strings.nodeStatus(status),
                                statusColor),
                            Text(context.strings.nodeKind(node),
                                style: const TextStyle(
                                    fontSize: 13,
                                    color: MuhoColors.textSecondary)),
                            if (node.queuedMessages > 0)
                              Text(context.strings.queued(node.queuedMessages),
                                  style: const TextStyle(
                                      fontSize: 13,
                                      color: MuhoColors.statusBlocked)),
                          ]),
                      const SizedBox(height: 5),
                      Text(machineLabel,
                          style: const TextStyle(
                              fontSize: 13, color: MuhoColors.textSecondary)),
                      if (node.effectivePath.isNotEmpty)
                        Text(node.effectivePath,
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: const TextStyle(
                                fontSize: 12,
                                fontFamily: 'monospace',
                                color: MuhoColors.textSecondary)),
                    ])),
                const Icon(Icons.chevron_right_rounded,
                    size: 20, color: MuhoColors.textSecondary),
              ]),
            ),
          ]),
        ),
      ),
    );
  }
}
