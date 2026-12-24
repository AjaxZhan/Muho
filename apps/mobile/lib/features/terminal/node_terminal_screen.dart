import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:xterm/xterm.dart';

import '../../core/app_state.dart';
import '../../core/models.dart';
import '../../core/storage.dart';
import '../../core/strings.dart';
import '../../core/theme.dart';

/// Two-in-one Node Terminal & Task Composer screen:
/// - Upper pane: `xterm.dart` PTY stream (defaults to `observe = true` virtual wide screen
///   so desktop layouts are never crushed) with instant snapshot fallback for subway drops.
/// - Lower pane: Dual-mode toggle between:
///   1. `发任务` (default): Native multiline Chinese-IME-friendly composer using State-Aware Delivery
///      with automatic draft retention on subway timeout + urgent Steer button.
///   2. `直敲终端`: Direct PTY keyboard input + persistent mobile accessory bar (`Esc/Tab/Ctrl/Arrows`).
class NodeTerminalScreen extends StatefulWidget {
  final MuhoAppController controller;
  final String missionId;
  final NodeModel initialNode;

  const NodeTerminalScreen({
    super.key,
    required this.controller,
    required this.missionId,
    required this.initialNode,
  });

  @override
  State<NodeTerminalScreen> createState() => _NodeTerminalScreenState();
}

class _NodeTerminalScreenState extends State<NodeTerminalScreen> {
  static const int _virtualObserveCols = 100;
  static const int _virtualObserveRows = 36;
  static const double _approxCellWidth = 7.6;
  static const double _approxCellHeight = 16.5;

  late final Terminal _terminal;
  late final TextEditingController _taskCtrl;
  late final FocusNode _termFocusNode;
  late final String _sessionId;

  ByteConversionSink? _utf8Sink;
  StreamSubscription<TerminalStreamEvent>? _termSub;
  Timer? _reconnectTimer;
  int _reconnectAttempt = 0;
  int _lastReconnectNonce = 0;
  int _attachGen = 0;

  double _viewportWidth = 360;
  double _viewportHeight = 420;
  int _remoteCols = _virtualObserveCols;

  bool _observe = true;
  bool _directKeyMode = false;
  bool _ctrlLatched = false;
  bool _attached = false;
  bool _reconnecting = false;
  bool _sendingTask = false;
  bool _stopReconnectOnDone = false;
  LocalizedMessage? _statusBanner;
  String? _sendError;
  bool _receivedAnyOutput = false;
  bool _disposed = false;

  NodeModel get _node {
    for (final m in widget.controller.missions) {
      if (m.id == widget.missionId) {
        for (final n in m.nodes) {
          if (n.id == widget.initialNode.id) return n;
        }
      }
    }
    return widget.initialNode;
  }

  int get _phoneCols => (_viewportWidth / _approxCellWidth).floor().clamp(40, 140);
  int get _phoneRows =>
      (_viewportHeight / _approxCellHeight).floor().clamp(12, 60);

  void _resetUtf8Decoder() {
    _utf8Sink?.close();
    _utf8Sink = const Utf8Decoder(allowMalformed: true).startChunkedConversion(
      StringConversionSink.fromStringSink(_TerminalStringSink(_terminal)),
    );
  }

  @override
  void initState() {
    super.initState();
    _sessionId =
        generateRandomId('term_${widget.missionId}_${widget.initialNode.id}');
    _lastReconnectNonce = widget.controller.reconnectNonce;
    _termFocusNode = FocusNode();
    _terminal = Terminal(maxLines: 3000);
    _resetUtf8Decoder();
    _terminal.onOutput = (data) {
      if (_directKeyMode && !_observe && _attached) {
        final effective = _applyCtrlLatch(data);
        unawaited(
          widget.controller.backend
              .terminalInput(_sessionId, effective)
              .catchError((Object e) {
            widget.controller.checkAuthRevoked(e);
          }),
        );
      }
    };
    _terminal.onResize = (w, h, pw, ph) {
      if (!_observe && _attached) {
        unawaited(
          widget.controller.backend
              .terminalResize(_sessionId, w, h)
              .catchError((Object e) {
            widget.controller.checkAuthRevoked(e);
          }),
        );
      }
    };

    _taskCtrl = TextEditingController(
      text: widget.controller.draftFor(widget.missionId, widget.initialNode.id),
    );
    _taskCtrl.addListener(() {
      widget.controller
          .setDraft(widget.missionId, widget.initialNode.id, _taskCtrl.text);
    });

    widget.controller.addListener(_onControllerChanged);
    unawaited(_loadQuickSnapshotAndAttach(observe: true));
  }

  void _onControllerChanged() {
    if (_disposed || !mounted) return;
    if (widget.controller.reconnectNonce != _lastReconnectNonce) {
      _lastReconnectNonce = widget.controller.reconnectNonce;
      _reconnectAttempt = 0;
      _stopReconnectOnDone = false;
      _reconnectTimer?.cancel();
      unawaited(_attach(observe: _observe));
    }
  }

  @override
  void dispose() {
    _disposed = true;
    widget.controller.removeListener(_onControllerChanged);
    _reconnectTimer?.cancel();
    _termSub?.cancel();
    _utf8Sink?.close();
    unawaited(widget.controller.backend.terminalClose(_sessionId));
    _termFocusNode.dispose();
    _taskCtrl.dispose();
    super.dispose();
  }

  String _applyCtrlLatch(String input) {
    if (!_ctrlLatched || input.isEmpty) return input;
    setState(() => _ctrlLatched = false);
    final code = input.codeUnitAt(0);
    final rest = input.length > 1 ? input.substring(1) : '';
    if (code >= 65 && code <= 90) {
      return '${String.fromCharCode(code - 64)}$rest';
    }
    if (code >= 97 && code <= 122) {
      return '${String.fromCharCode(code - 96)}$rest';
    }
    return input;
  }

  Future<void> _loadQuickSnapshotAndAttach({required bool observe}) async {
    // Lightweight snapshot first for instant feedback on subway 4G
    unawaited(_fetchSnapshotIfEmpty());
    await _attach(observe: observe);
  }

  Future<void> _fetchSnapshotIfEmpty() async {
    try {
      final snap = await widget.controller.backend.readTerminalSnapshot(
        missionId: widget.missionId,
        nodeId: widget.initialNode.id,
        lines: 200,
      );
      if (!mounted || _receivedAnyOutput || snap.trim().isEmpty) return;
      _terminal.write(snap.replaceAll('\n', '\r\n'));
    } catch (e) {
      widget.controller.checkAuthRevoked(e);
    }
  }

  Future<void> _attach({required bool observe}) async {
    final gen = ++_attachGen;
    _reconnectTimer?.cancel();
    final prevSub = _termSub;
    _termSub = null;
    if (prevSub != null) {
      await prevSub.cancel();
    }
    if (!mounted || _disposed || gen != _attachGen) return;

    _receivedAnyOutput = false;
    _stopReconnectOnDone = false;
    _resetUtf8Decoder();

    setState(() {
      _reconnecting = true;
      _statusBanner = (strings) => strings.connectingTerminal;
    });

    final cols = observe ? _virtualObserveCols : _phoneCols;
    final rows = observe ? _virtualObserveRows : _phoneRows;

    _termSub = widget.controller.backend
        .attachTerminal(
          sessionId: _sessionId,
          missionId: widget.missionId,
          nodeId: widget.initialNode.id,
          cols: cols,
          rows: rows,
          observe: observe,
          windowId: widget.controller.windowId,
        )
        .listen(
      (ev) {
        if (!mounted || _disposed || gen != _attachGen) return;
        switch (ev) {
          case TerminalAttachedEvent(:final observe, :final cols):
            _reconnectAttempt = 0;
            setState(() {
              _attached = true;
              _reconnecting = false;
              _observe = observe;
              if (observe) _directKeyMode = false;
              if (cols > 0) _remoteCols = cols;
              _statusBanner = null;
            });
          case TerminalOutputEvent(:final data):
            if (!_receivedAnyOutput) {
              _receivedAnyOutput = true;
              _terminal.buffer.clear();
              _terminal.write('\x1b[2J\x1b[H');
            }
            _utf8Sink?.add(data);
          case TerminalModeEvent(:final observe):
            setState(() {
              _observe = observe;
              if (observe) {
                _directKeyMode = false;
                _termFocusNode.unfocus();
              }
            });
          case TerminalResizeEvent(:final cols):
            if (cols > 0 && cols != _remoteCols) {
              setState(() => _remoteCols = cols);
            }
          case TerminalAuthRevokedEvent():
            _stopReconnectOnDone = true;
            widget.controller.markAuthRevokedFromStream();
            setState(() {
              _attached = false;
              _reconnecting = false;
              _statusBanner = (strings) => strings.terminalRevoked;
            });
          case TerminalErrorEvent(:final message):
            // Stop reconnect storm on explicit terminal error (LESSONS_LEARNED §4)
            _stopReconnectOnDone = true;
            setState(() {
              _attached = false;
              _reconnecting = false;
              _statusBanner = (strings) => strings.terminalError(message);
            });
          case TerminalClosedEvent(:final reason):
            _stopReconnectOnDone = true;
            setState(() {
              _attached = false;
              _statusBanner = (strings) => strings.closed(reason);
            });
            _scheduleReconnect();
        }
      },
      onError: (Object err) {
        if (!mounted || _disposed || gen != _attachGen) return;
        _termSub = null;
        _stopReconnectOnDone = true;
        if (widget.controller.checkAuthRevoked(err)) {
          setState(() {
            _attached = false;
            _reconnecting = false;
            _statusBanner = (strings) => strings.tokenExpired;
          });
          return;
        }
        setState(() {
          _attached = false;
          _statusBanner = (strings) => strings.networkInterrupted;
        });
        _scheduleReconnect();
      },
      onDone: () {
        if (!mounted || _disposed || gen != _attachGen || _stopReconnectOnDone) {
          return;
        }
        _termSub = null;
        setState(() {
          _attached = false;
          _statusBanner = (strings) => strings.streamInterrupted;
        });
        _scheduleReconnect();
      },
    );
  }

  void _scheduleReconnect() {
    if (_disposed ||
        widget.controller.connectionState == ConnectionBannerState.authRevoked) {
      return;
    }
    _reconnectTimer?.cancel();
    _reconnectAttempt = (_reconnectAttempt + 1).clamp(1, 5);
    final delaySec = (1 << (_reconnectAttempt - 1)).clamp(1, 10);
    setState(() => _reconnecting = true);
    _reconnectTimer = Timer(Duration(seconds: delaySec), () {
      if (!_disposed && mounted) {
        unawaited(_attach(observe: _observe));
      }
    });
  }

  Future<bool> _toggleObserveTakeover() async {
    if (!_attached) {
      await _attach(observe: !_observe);
      return !_observe;
    }
    if (_observe) {
      try {
        await widget.controller.backend
            .terminalTakeover(_sessionId, _phoneCols, _phoneRows);
        if (!mounted) return false;
        setState(() => _observe = false);
        return true;
      } catch (e) {
        widget.controller.checkAuthRevoked(e);
        _showSnack((strings) => strings.takeoverFailed(e));
        return false;
      }
    } else {
      try {
        await widget.controller.backend.terminalRelease(_sessionId);
        if (!mounted) return false;
        _termFocusNode.unfocus();
        setState(() {
          _observe = true;
          _directKeyMode = false;
        });
        return true;
      } catch (e) {
        widget.controller.checkAuthRevoked(e);
        _showSnack((strings) => strings.releaseFailed(e));
        return false;
      }
    }
  }

  Future<void> _sendKeySequence(String seq) async {
    if (_observe) {
      final ok = await _toggleObserveTakeover();
      if (!ok) return;
    }
    final effective = _applyCtrlLatch(seq);
    try {
      await widget.controller.backend.terminalInput(_sessionId, effective);
    } catch (e) {
      widget.controller.checkAuthRevoked(e);
      _showSnack((strings) => strings.inputFailed(e));
    }
  }

  Future<void> _sendTask({required bool urgent}) async {
    final text = _taskCtrl.text.trim();
    if (text.isEmpty || _sendingTask) return;
    setState(() {
      _sendingTask = true;
      _sendError = null;
    });
    try {
      if (_node.isPureTerminal) {
        await widget.controller.backend.execTerminalCommand(
          missionId: widget.missionId,
          nodeId: _node.id,
          command: text,
        );
        // Only clear draft AFTER server confirms success (subway draft safety!)
        widget.controller.clearDraft(widget.missionId, _node.id);
        if (mounted) {
          _taskCtrl.clear();
          _showSnack((strings) => strings.commandSent);
        }
      } else {
        final receipt = await widget.controller.backend.sendNodeTask(
          missionId: widget.missionId,
          nodeId: _node.id,
          content: text,
          urgent: urgent,
        );
        // Only clear draft AFTER server returns 202 receipt!
        widget.controller.clearDraft(widget.missionId, _node.id);
        if (mounted) {
          _taskCtrl.clear();
          _showSnack((strings) => receipt.status == 'queued'
              ? strings.taskQueued
              : (urgent ? strings.urgentDelivered : strings.delivered));
        }
      }
      unawaited(widget.controller.refreshMission(widget.missionId));
    } catch (e) {
      widget.controller.checkAuthRevoked(e);
      // Preserve draft in `_taskCtrl` so subway user can retry with 1 tap!
      if (mounted) {
        setState(() => _sendError = e.toString());
      }
    } finally {
      if (mounted) setState(() => _sendingTask = false);
    }
  }

  Future<void> _handleMenuAction(String action) async {
    try {
      switch (action) {
        case 'snapshot':
          final text = await widget.controller.backend.readTerminalSnapshot(
            missionId: widget.missionId,
            nodeId: _node.id,
            lines: 300,
          );
          _terminal.buffer.clear();
          _terminal.write('\x1b[2J\x1b[H');
          _terminal.write(text.replaceAll('\n', '\r\n'));
          _showSnack((strings) => strings.snapshotRefreshed);
        case 'resume':
          await widget.controller.backend
              .resumeNode(missionId: widget.missionId, nodeId: _node.id);
          await widget.controller.refreshMission(widget.missionId);
          await _attach(observe: _observe);
          _showSnack((strings) => strings.resumeRequested);
        case 'ensure_alive':
          await widget.controller.backend
              .ensureNodeAlive(missionId: widget.missionId, nodeId: _node.id);
          await widget.controller.refreshMission(widget.missionId);
          await _attach(observe: _observe);
          _showSnack((strings) => strings.recoverRequested);
        case 'delete':
          final confirm = await showDialog<bool>(
            context: context,
            builder: (ctx) => AlertDialog(
              backgroundColor: MuhoColors.surface,
              title: Text(ctx.strings.confirmDelete(_node.displayName)),
              content: Text(ctx.strings.deleteNodeInfo),
              actions: [
                TextButton(
                  onPressed: () => Navigator.of(ctx).pop(false),
                  child: Text(ctx.strings.cancel),
                ),
                FilledButton(
                  style: FilledButton.styleFrom(
                      backgroundColor: MuhoColors.statusError),
                  onPressed: () => Navigator.of(ctx).pop(true),
                  child: Text(ctx.strings.delete),
                ),
              ],
            ),
          );
          if (confirm == true) {
            await widget.controller.backend.deleteNode(
              missionId: widget.missionId,
              nodeId: _node.id,
              killTerminal: true,
            );
            await widget.controller.refreshMission(widget.missionId);
            if (mounted) Navigator.of(context).pop();
          }
      }
    } catch (e) {
      widget.controller.checkAuthRevoked(e);
      _showSnack((strings) => strings.operationFailed(e));
    }
  }

  void _showSnack(LocalizedMessage message) {
    if (!mounted) return;
    ScaffoldMessenger.of(context).showSnackBar(
      SnackBar(
          content: Text(message(context.strings)),
          duration: const Duration(seconds: 2)),
    );
  }

  @override
  Widget build(BuildContext context) {
    return AnimatedBuilder(
      animation: widget.controller,
      builder: (context, _) {
        final node = _node;
        final status = node.effectiveStatusLabel;
        final statusColor = MuhoColors.forNodeStatus(status);

        return Scaffold(
          appBar: AppBar(
            titleSpacing: 4,
            title: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  node.displayName,
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: const TextStyle(
                      fontSize: 15, fontWeight: FontWeight.w600),
                ),
                Row(
                  children: [
                    Container(
                      width: 7,
                      height: 7,
                      decoration: BoxDecoration(
                        color: statusColor,
                        shape: BoxShape.circle,
                      ),
                    ),
                    const SizedBox(width: 5),
                    Flexible(
                      child: Text(
                        '${context.strings.nodeStatus(status)} · ${context.strings.nodeKind(node)}',
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: const TextStyle(
                          fontSize: 11,
                          color: MuhoColors.textSecondary,
                        ),
                      ),
                    ),
                  ],
                ),
              ],
            ),
            actions: [
              Padding(
                padding: const EdgeInsets.only(right: 4),
                child: ActionChip(
                  label: Text(
                    _observe
                        ? context.strings.observe
                        : context.strings.takenOver,
                    style: TextStyle(
                      fontSize: 11.5,
                      fontWeight: FontWeight.w600,
                      color: _observe
                          ? MuhoColors.textSecondary
                          : MuhoColors.statusIdle,
                    ),
                  ),
                  visualDensity: VisualDensity.compact,
                  side: BorderSide(
                    color: _observe ? MuhoColors.border : MuhoColors.statusIdle,
                  ),
                  onPressed: _toggleObserveTakeover,
                ),
              ),
              PopupMenuButton<String>(
                onSelected: _handleMenuAction,
                itemBuilder: (_) => [
                  PopupMenuItem(
                    value: 'snapshot',
                    child: Text(context.strings.snapshot),
                  ),
                  if (!node.isPureTerminal)
                    PopupMenuItem(
                      value: 'resume',
                      child: Text(context.strings.resume),
                    ),
                  if (!node.isPureTerminal)
                    PopupMenuItem(
                      value: 'ensure_alive',
                      child: Text(context.strings.recover),
                    ),
                  const PopupMenuDivider(),
                  PopupMenuItem(
                    value: 'delete',
                    child: Text(
                      context.strings.deleteNode,
                      style: const TextStyle(color: MuhoColors.statusError),
                    ),
                  ),
                ],
              ),
            ],
          ),
          body: Column(
            children: [
              if (_statusBanner != null)
                Container(
                  width: double.infinity,
                  color: MuhoColors.statusBlocked.withValues(alpha: 0.16),
                  padding:
                      const EdgeInsets.symmetric(horizontal: 12, vertical: 5),
                  child: Row(
                    children: [
                      if (_reconnecting)
                        const SizedBox(
                          width: 12,
                          height: 12,
                          child: CircularProgressIndicator(strokeWidth: 1.8),
                        )
                      else
                        const Icon(Icons.info_outline,
                            size: 14, color: MuhoColors.statusBlocked),
                      const SizedBox(width: 8),
                      Expanded(
                        child: Text(
                          _statusBanner!(context.strings),
                          style: const TextStyle(fontSize: 11.5),
                        ),
                      ),
                      if (!_attached)
                        TextButton(
                          onPressed: () => _attach(observe: _observe),
                          child: Text(context.strings.reconnect,
                              style: const TextStyle(fontSize: 12)),
                        ),
                    ],
                  ),
                ),
              // Upper pane: xterm.dart PTY canvas (virtual wide screen while observing)
              Expanded(
                child: LayoutBuilder(
                  builder: (context, constraints) {
                    if (constraints.maxWidth > 0 && constraints.maxHeight > 0) {
                      _viewportWidth = constraints.maxWidth;
                      _viewportHeight = constraints.maxHeight;
                    }
                    final observeWidth = (_remoteCols * 7.8)
                        .clamp(760.0, 2200.0)
                        .toDouble();
                    return Container(
                      color: const Color(0xFF0A0D12),
                      child: _observe
                          ? SingleChildScrollView(
                              scrollDirection: Axis.horizontal,
                              child: SizedBox(
                                width: observeWidth,
                                child: TerminalView(
                                  _terminal,
                                  readOnly: true,
                                  autofocus: false,
                                  textStyle: const TerminalStyle(
                                    fontSize: 12.5,
                                    fontFamily: 'monospace',
                                  ),
                                ),
                              ),
                            )
                          : TerminalView(
                              _terminal,
                              focusNode: _termFocusNode,
                              readOnly: !_directKeyMode,
                              autofocus: _directKeyMode,
                              textStyle: const TerminalStyle(
                                fontSize: 12.5,
                                fontFamily: 'monospace',
                              ),
                            ),
                    );
                  },
                ),
              ),
              const Divider(height: 1),
              // Dual-mode bottom panel: Send Task (default) vs Direct Keyboard
              Container(
                color: MuhoColors.surface,
                child: SafeArea(
                  top: false,
                  child: Column(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      Padding(
                        padding: const EdgeInsets.fromLTRB(10, 6, 10, 4),
                        child: Wrap(
                          spacing: 8,
                          crossAxisAlignment: WrapCrossAlignment.center,
                          children: [
                            ChoiceChip(
                              label: Text(
                                node.isPureTerminal
                                    ? context.strings.sendCommand
                                    : context.strings.sendTask,
                                style: const TextStyle(fontSize: 12),
                              ),
                              selected: !_directKeyMode,
                              visualDensity: VisualDensity.compact,
                              onSelected: (_) =>
                                  setState(() => _directKeyMode = false),
                            ),
                            ChoiceChip(
                              label: Text(
                                context.strings.directInput,
                                style: const TextStyle(fontSize: 12),
                              ),
                              selected: _directKeyMode,
                              visualDensity: VisualDensity.compact,
                              onSelected: (_) async {
                                ScaffoldMessenger.of(context).clearSnackBars();
                                if (_observe) {
                                  final ok = await _toggleObserveTakeover();
                                  if (!ok || !mounted) return;
                                }
                                setState(() => _directKeyMode = true);
                                _termFocusNode.requestFocus();
                              },
                            ),
                            if (node.queuedMessages > 0)
                              Text(
                                context.strings.queued(node.queuedMessages),
                                style: const TextStyle(
                                  fontSize: 11.5,
                                  color: MuhoColors.statusBlocked,
                                ),
                              ),
                          ],
                        ),
                      ),
                      if (!_directKeyMode)
                        _buildTaskComposer(node)
                      else
                        _buildDirectKeyAccessoryBar(),
                    ],
                  ),
                ),
              ),
            ],
          ),
        );
      },
    );
  }

  Widget _buildTaskComposer(NodeModel node) {
    return Padding(
      padding: const EdgeInsets.fromLTRB(10, 2, 10, 10),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          if (_sendError != null)
            Padding(
              padding: const EdgeInsets.only(bottom: 6),
              child: Text(
                context.strings.sendFailed(_sendError!),
                style: const TextStyle(
                  fontSize: 11.5,
                  color: MuhoColors.statusError,
                ),
              ),
            ),
          Row(
            crossAxisAlignment: CrossAxisAlignment.end,
            children: [
              Expanded(
                child: TextField(
                  controller: _taskCtrl,
                  minLines: 1,
                  maxLines: 4,
                  textInputAction: TextInputAction.newline,
                  decoration: InputDecoration(
                    hintText: node.isPureTerminal
                        ? context.strings.shellHint
                        : context.strings.taskHint(node.displayName),
                    hintStyle: const TextStyle(fontSize: 13),
                  ),
                ),
              ),
              const SizedBox(width: 6),
              if (!node.isPureTerminal)
                IconButton.outlined(
                  tooltip: context.strings.steer,
                  onPressed:
                      _sendingTask ? null : () => _sendTask(urgent: true),
                  icon: const Icon(Icons.bolt,
                      size: 18, color: MuhoColors.statusBlocked),
                ),
              const SizedBox(width: 4),
              FilledButton(
                onPressed:
                    _sendingTask ? null : () => _sendTask(urgent: false),
                style: FilledButton.styleFrom(
                  padding:
                      const EdgeInsets.symmetric(horizontal: 14, vertical: 12),
                ),
                child: _sendingTask
                    ? const SizedBox(
                        width: 16,
                        height: 16,
                        child: CircularProgressIndicator(strokeWidth: 2),
                      )
                    : const Icon(Icons.send, size: 18),
              ),
            ],
          ),
        ],
      ),
    );
  }

  Widget _buildDirectKeyAccessoryBar() {
    final keys = <(String label, VoidCallback onTap, bool active)>[
      ('Esc', () => _sendKeySequence('\x1b'), false),
      ('Tab', () => _sendKeySequence('\t'), false),
      (
        'Ctrl',
        () => setState(() => _ctrlLatched = !_ctrlLatched),
        _ctrlLatched,
      ),
      ('Ctrl+C', () => _sendKeySequence('\x03'), false),
      ('↑', () => _sendKeySequence('\x1b[A'), false),
      ('↓', () => _sendKeySequence('\x1b[B'), false),
      ('←', () => _sendKeySequence('\x1b[D'), false),
      ('→', () => _sendKeySequence('\x1b[C'), false),
      ('y', () => _sendKeySequence('y\r'), false),
      ('n', () => _sendKeySequence('n\r'), false),
      ('/', () => _sendKeySequence('/'), false),
      ('-', () => _sendKeySequence('-'), false),
      ('|', () => _sendKeySequence('|'), false),
      ('↵', () => _sendKeySequence('\r'), false),
      (
        context.strings.paste,
        () async {
          final clip = await Clipboard.getData(Clipboard.kTextPlain);
          final txt = clip?.text;
          if (txt != null && txt.isNotEmpty) {
            await _sendKeySequence(txt);
          }
        },
        false,
      ),
    ];

    return SizedBox(
      height: 46,
      child: ListView.separated(
        scrollDirection: Axis.horizontal,
        padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
        itemCount: keys.length,
        separatorBuilder: (_, __) => const SizedBox(width: 6),
        itemBuilder: (_, idx) {
          final item = keys[idx];
          return OutlinedButton(
            onPressed: item.$2,
            style: OutlinedButton.styleFrom(
              padding: const EdgeInsets.symmetric(horizontal: 10),
              minimumSize: const Size(38, 32),
              backgroundColor: item.$3
                  ? MuhoColors.accent.withValues(alpha: 0.22)
                  : MuhoColors.surfaceElevated,
              side: BorderSide(
                color: item.$3 ? MuhoColors.accent : MuhoColors.border,
              ),
            ),
            child: Text(
              item.$1,
              style: TextStyle(
                fontSize: 12,
                fontFamily: 'monospace',
                color: item.$3 ? MuhoColors.accent : MuhoColors.textPrimary,
              ),
            ),
          );
        },
      ),
    );
  }
}

class _TerminalStringSink implements StringSink {
  final Terminal _terminal;
  _TerminalStringSink(this._terminal);

  @override
  void write(Object? object) {
    if (object != null) {
      final s = object.toString();
      if (s.isNotEmpty) _terminal.write(s);
    }
  }

  @override
  void writeAll(Iterable<dynamic> objects, [String separator = '']) {
    final buf = StringBuffer();
    buf.writeAll(objects, separator);
    if (buf.isNotEmpty) _terminal.write(buf.toString());
  }

  @override
  void writeCharCode(int charCode) {
    _terminal.write(String.fromCharCode(charCode));
  }

  @override
  void writeln([Object? object = '']) {
    _terminal.write('${object ?? ''}\n');
  }
}
