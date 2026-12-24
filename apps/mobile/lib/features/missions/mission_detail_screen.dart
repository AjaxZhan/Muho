import 'dart:async';

import 'package:flutter/material.dart';

import '../../core/app_state.dart';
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
      backgroundColor: MuhoColors.surface,
      shape: const RoundedRectangleBorder(
        borderRadius: BorderRadius.vertical(top: Radius.circular(18)),
      ),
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
          SnackBar(content: Text(warnMsg), duration: const Duration(seconds: 4)),
        );
      }
      await widget.controller.refreshMission(widget.missionId);
      if (!mounted) return;
      final refreshed = _currentMission();
      final newNode = refreshed?.nodes
          .where((n) => n.id == created.nodeId)
          .firstOrNull;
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
            title: Text(mission?.name ?? widget.missionId),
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
                    physics: const AlwaysScrollableScrollPhysics(),
                    children: [
                      SizedBox(
                        height: MediaQuery.of(context).size.height * 0.55,
                        child: Center(
                          child: Column(
                            mainAxisSize: MainAxisSize.min,
                            children: [
                              const Icon(Icons.account_tree_outlined,
                                  size: 44, color: MuhoColors.textSecondary),
                              const SizedBox(height: 10),
                              Text(
                                context.strings.noNodes,
                                style: const TextStyle(
                                  fontSize: 15,
                                  fontWeight: FontWeight.w600,
                                ),
                              ),
                              const SizedBox(height: 6),
                              Text(
                                context.strings.createNodeHint,
                                textAlign: TextAlign.center,
                                style: const TextStyle(
                                  fontSize: 12.5,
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
                    padding: const EdgeInsets.fromLTRB(12, 12, 12, 92),
                    itemCount: flattened.length,
                    separatorBuilder: (_, __) => const SizedBox(height: 8),
                    itemBuilder: (context, idx) {
                      final entry = flattened[idx];
                      return _NodeTreeTile(
                        node: entry.node,
                        depth: entry.depth,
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
  final String? serverDisplayName;
  final VoidCallback onTap;

  const _NodeTreeTile({
    required this.node,
    required this.depth,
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

    return Padding(
      padding: EdgeInsets.only(left: depth * 14.0),
      child: Card(
        shape: RoundedRectangleBorder(
          borderRadius: BorderRadius.circular(12),
          side: BorderSide(
            color: node.needsAttention
                ? statusColor.withValues(alpha: 0.7)
                : MuhoColors.border,
          ),
        ),
        child: InkWell(
          onTap: onTap,
          borderRadius: BorderRadius.circular(12),
          child: Padding(
            padding: const EdgeInsets.all(12),
            child: Row(
              children: [
                Container(
                  width: 10,
                  height: 10,
                  decoration: BoxDecoration(
                    color: statusColor,
                    shape: BoxShape.circle,
                  ),
                ),
                const SizedBox(width: 10),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Row(
                        children: [
                          Expanded(
                            child: Text(
                              node.displayName,
                              maxLines: 1,
                              overflow: TextOverflow.ellipsis,
                              style: const TextStyle(
                                fontSize: 15,
                                fontWeight: FontWeight.w600,
                              ),
                            ),
                          ),
                          const SizedBox(width: 6),
                          Container(
                            padding: const EdgeInsets.symmetric(
                                horizontal: 6, vertical: 2),
                            decoration: BoxDecoration(
                              color: statusColor.withValues(alpha: 0.14),
                              borderRadius: BorderRadius.circular(5),
                            ),
                            child: Text(
                              context.strings.nodeStatus(status),
                              style: TextStyle(
                                fontSize: 11,
                                fontWeight: FontWeight.w600,
                                color: statusColor,
                              ),
                            ),
                          ),
                        ],
                      ),
                      const SizedBox(height: 5),
                      Wrap(
                        spacing: 8,
                        runSpacing: 4,
                        children: [
                          Text(
                            context.strings.nodeKind(node),
                            style: const TextStyle(
                              fontSize: 12,
                              color: MuhoColors.accent,
                              fontWeight: FontWeight.w500,
                            ),
                          ),
                          Text(
                            machineLabel,
                            style: const TextStyle(
                              fontSize: 12,
                              color: MuhoColors.textSecondary,
                            ),
                          ),
                          if (node.queuedMessages > 0)
                            Text(
                              context.strings.queued(node.queuedMessages),
                              style: const TextStyle(
                                fontSize: 12,
                                color: MuhoColors.statusBlocked,
                              ),
                            ),
                        ],
                      ),
                      if (node.effectivePath.isNotEmpty) ...[
                        const SizedBox(height: 3),
                        Text(
                          node.effectivePath,
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: const TextStyle(
                            fontSize: 11,
                            fontFamily: 'monospace',
                            color: MuhoColors.textSecondary,
                          ),
                        ),
                      ],
                    ],
                  ),
                ),
                const SizedBox(width: 6),
                const Icon(Icons.terminal,
                    size: 18, color: MuhoColors.textSecondary),
              ],
            ),
          ),
        ),
      ),
    );
  }
}
