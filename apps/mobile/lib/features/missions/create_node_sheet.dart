import 'dart:async';

import 'package:flutter/material.dart';

import '../../core/app_state.dart';
import '../../core/components.dart';
import '../../core/models.dart';
import '../../core/strings.dart';
import '../../core/theme.dart';

class CreateNodeSheetOutcome {
  final CreateNodeResultModel result;
  final String? initialPrompt;

  const CreateNodeSheetOutcome({
    required this.result,
    this.initialPrompt,
  });
}

/// Subway-optimized one-handed Bottom Sheet to create a Node and optionally dispatch
/// its initial task prompt in a single tap.
class CreateNodeSheet extends StatefulWidget {
  final MuhoAppController controller;
  final MissionModel mission;

  const CreateNodeSheet({
    super.key,
    required this.controller,
    required this.mission,
  });

  @override
  State<CreateNodeSheet> createState() => _CreateNodeSheetState();
}

class _CreateNodeSheetState extends State<CreateNodeSheet> {
  final _formKey = GlobalKey<FormState>();
  final _idCtrl = TextEditingController();
  final _nameCtrl = TextEditingController();
  final _pathCtrl = TextEditingController();
  final _promptCtrl = TextEditingController();
  final _roleCtrl = TextEditingController(text: 'developer');
  final _cmdCtrl = TextEditingController();

  bool _isPureTerminal = false;
  bool _useWorktree = false;
  bool _showAdvanced = false;
  bool _submitting = false;
  String? _error;

  String _selectedMachine = 'local';
  String? _selectedParent;
  String _selectedClient = 'codex';
  String? _selectedModel;
  String? _selectedEffort;
  CreateNodeOptionsModel _options = const CreateNodeOptionsModel();

  static const List<String> _fallbackHarnesses = [
    'codex',
    'claude',
    'agy',
    'pi',
    'opencode',
    'kimi',
    'omp',
    'mcode',
  ];
  static const List<String> _effortChoices = ['low', 'medium', 'high', 'xhigh'];

  @override
  void initState() {
    super.initState();
    final knownPaths = widget.mission.knownWorkspacePaths;
    if (knownPaths.isNotEmpty) {
      _pathCtrl.text = knownPaths.first;
    }
    final machines = widget.controller.machines;
    if (machines.isNotEmpty && !machines.any((m) => m.name == _selectedMachine)) {
      _selectedMachine = machines.first.name;
    }
    unawaited(_loadOptions());
  }

  Future<void> _loadOptions() async {
    try {
      final opts = await widget.controller.backend.fetchCreateNodeOptions();
      if (!mounted) return;
      final harnesses =
          opts.harnesses.isNotEmpty ? opts.harnesses : _fallbackHarnesses;
      final client = harnesses.contains(opts.defaultClient)
          ? opts.defaultClient
          : harnesses.first;
      final modelsForClient =
          opts.models.where((m) => m.client == client).toList();
      final model = opts.defaultModel != null &&
              modelsForClient.any((m) => m.modelName == opts.defaultModel)
          ? opts.defaultModel
          : null;
      final effort = opts.defaultEffort != null &&
              _effortChoices.contains(opts.defaultEffort)
          ? opts.defaultEffort
          : null;
      setState(() {
        _options = opts;
        _selectedClient = client;
        _selectedModel = model;
        _selectedEffort = effort;
      });
    } catch (e) {
      widget.controller.checkAuthRevoked(e);
    }
  }

  @override
  void dispose() {
    _idCtrl.dispose();
    _nameCtrl.dispose();
    _pathCtrl.dispose();
    _promptCtrl.dispose();
    _roleCtrl.dispose();
    _cmdCtrl.dispose();
    super.dispose();
  }

  Future<void> _pickRemoteDir() async {
    final chosen = await showDialog<String>(
      context: context,
      builder: (_) => _RemoteDirPickerDialog(
        controller: widget.controller,
        machine: _selectedMachine,
        initialPath: _pathCtrl.text.trim().isEmpty ? null : _pathCtrl.text.trim(),
      ),
    );
    if (chosen != null && mounted) {
      setState(() => _pathCtrl.text = chosen);
    }
  }

  Future<void> _submit() async {
    if (!_formKey.currentState!.validate()) return;
    setState(() {
      _submitting = true;
      _error = null;
    });
    final trimmedPrompt =
        _promptCtrl.text.trim().isEmpty ? null : _promptCtrl.text.trim();
    try {
      final res = await widget.controller.backend.createNodeAndSend(
        CreateNodeInput(
          missionId: widget.mission.id,
          id: _idCtrl.text.trim(),
          name: _nameCtrl.text.trim().isEmpty ? null : _nameCtrl.text.trim(),
          parent: _selectedParent,
          machine: _selectedMachine,
          workspacePath: _pathCtrl.text.trim(),
          useGitWorktree: _useWorktree,
          isPureTerminal: _isPureTerminal,
          agentClient: _isPureTerminal ? null : _selectedClient,
          agentRole: _isPureTerminal ? null : _roleCtrl.text.trim(),
          agentModel: _isPureTerminal ? null : _selectedModel,
          agentEffort: _isPureTerminal ? null : _selectedEffort,
          startupCmd:
              _isPureTerminal && _cmdCtrl.text.trim().isNotEmpty
                  ? _cmdCtrl.text.trim()
                  : null,
          initialPrompt: trimmedPrompt,
        ),
      );
      if (!mounted) return;
      Navigator.of(context).pop(
        CreateNodeSheetOutcome(result: res, initialPrompt: trimmedPrompt),
      );
    } catch (e) {
      widget.controller.checkAuthRevoked(e);
      if (!mounted) return;
      setState(() {
        _submitting = false;
        _error = e.toString();
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    final bottomInset = MediaQuery.of(context).viewInsets.bottom;
    final knownPaths = widget.mission.knownWorkspacePaths;
    final machines = widget.controller.machines.isNotEmpty
        ? widget.controller.machines
        : const [MachineModel(name: 'local', isHub: true, state: 'connected')];
    final effectiveMachine = machines.any((m) => m.name == _selectedMachine)
        ? _selectedMachine
        : machines.first.name;
    final machineSummary = machines
        .firstWhere((m) => m.name == effectiveMachine)
        .labelForServer(widget.controller.serverDisplayName);

    final harnesses = _options.harnesses.isNotEmpty
        ? _options.harnesses
        : _fallbackHarnesses;
    final effectiveClient =
        harnesses.contains(_selectedClient) ? _selectedClient : harnesses.first;

    final modelsForClient = <String>[];
    for (final m in _options.models) {
      if (m.client == effectiveClient &&
          m.modelName.isNotEmpty &&
          !modelsForClient.contains(m.modelName)) {
        modelsForClient.add(m.modelName);
      }
    }
    final effectiveModel =
        _selectedModel != null && modelsForClient.contains(_selectedModel)
            ? _selectedModel
            : null;
    final effectiveEffort =
        _selectedEffort != null && _effortChoices.contains(_selectedEffort)
            ? _selectedEffort
            : null;

    final summary = [
      machineSummary,
      if (!_isPureTerminal)
        effectiveModel == null
            ? effectiveClient
            : '$effectiveClient / $effectiveModel',
    ].join(' · ');

    return SafeArea(
      child: Padding(
        padding: EdgeInsets.fromLTRB(16, 14, 16, 16 + bottomInset),
        child: SingleChildScrollView(
          child: Form(
            key: _formKey,
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Row(
                  children: [
                    Expanded(
                      child: Text(
                        context.strings.createNode,
                        style: const TextStyle(
                          fontSize: 17,
                          fontWeight: FontWeight.w700,
                        ),
                      ),
                    ),
                    IconButton(
                      onPressed: _submitting
                          ? null
                          : () => Navigator.of(context).pop(),
                      tooltip: context.strings.close,
                      icon: const Icon(Icons.close),
                    ),
                  ],
                ),
                const SizedBox(height: 8),
                MuhoSegments(
                  options: {
                    false: context.strings.agentNode,
                    true: context.strings.pureTerminal,
                  },
                  value: _isPureTerminal,
                  onChanged: (terminal) =>
                      setState(() => _isPureTerminal = terminal),
                ),
                const SizedBox(height: 12),
                TextFormField(
                  controller: _idCtrl,
                  decoration: InputDecoration(
                    labelText: context.strings.nodeId,
                    hintText: context.strings.nodeIdHint,
                  ),
                  validator: (v) {
                    final s = (v ?? '').trim();
                    if (s.isEmpty) return context.strings.nodeIdRequired;
                    if (!RegExp(r'^[a-zA-Z0-9_-]+$').hasMatch(s)) {
                      return context.strings.idCharacters;
                    }
                    return null;
                  },
                ),
                const SizedBox(height: 10),
                Row(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Expanded(
                      child: TextFormField(
                        controller: _pathCtrl,
                        decoration: InputDecoration(
                          labelText: context.strings.workspace,
                          hintText: '/path/to/repo',
                        ),
                        validator: (v) => (v ?? '').trim().isEmpty
                            ? context.strings.workspaceRequired
                            : null,
                      ),
                    ),
                    const SizedBox(width: 8),
                    IconButton.filledTonal(
                      tooltip: context.strings.browse,
                      onPressed: _pickRemoteDir,
                      icon: const Icon(Icons.folder_open),
                    ),
                  ],
                ),
                if (knownPaths.isNotEmpty) ...[
                  const SizedBox(height: 6),
                  SizedBox(
                    height: 32,
                    child: ListView.separated(
                      scrollDirection: Axis.horizontal,
                      itemCount: knownPaths.length,
                      separatorBuilder: (_, __) => const SizedBox(width: 6),
                      itemBuilder: (_, idx) {
                        final p = knownPaths[idx];
                        final short = p
                                .split('/')
                                .where((s) => s.isNotEmpty)
                                .lastOrNull ??
                            p;
                        return ActionChip(
                          label: Text(
                            short,
                            style: const TextStyle(fontSize: 11.5),
                          ),
                          visualDensity: VisualDensity.compact,
                          onPressed: () => setState(() => _pathCtrl.text = p),
                        );
                      },
                    ),
                  ),
                ],
                const SizedBox(height: 10),
                TextFormField(
                  controller: _promptCtrl,
                  minLines: 2,
                  maxLines: 4,
                  decoration: InputDecoration(
                    labelText: _isPureTerminal
                        ? context.strings.firstCommand
                        : context.strings.firstPrompt,
                    hintText: _isPureTerminal
                        ? context.strings.commandHint
                        : context.strings.promptHint,
                  ),
                ),
                const SizedBox(height: 8),
                InkWell(
                  onTap: () => setState(() => _showAdvanced = !_showAdvanced),
                  borderRadius: BorderRadius.circular(8),
                  child: Padding(
                    padding: const EdgeInsets.symmetric(vertical: 6),
                    child: Row(
                      children: [
                        Icon(
                          _showAdvanced
                              ? Icons.expand_less
                              : Icons.expand_more,
                          size: 18,
                          color: MuhoColors.textSecondary,
                        ),
                        const SizedBox(width: 6),
                        Expanded(
                          child: Text(
                            context.strings.advanced(summary),
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: const TextStyle(
                              fontSize: 12.5,
                              color: MuhoColors.textSecondary,
                            ),
                          ),
                        ),
                      ],
                    ),
                  ),
                ),
                if (_showAdvanced) ...[
                  const SizedBox(height: 6),
                  DropdownButtonFormField<String>(
                    isExpanded: true,
                    key: ValueKey('machine_$effectiveMachine'),
                    initialValue: effectiveMachine,
                    decoration:
                        InputDecoration(labelText: context.strings.machine),
                    items: machines
                        .map(
                          (m) => DropdownMenuItem(
                            value: m.name,
                            child: Text(
                              m.labelForServer(
                                  widget.controller.serverDisplayName),
                            ),
                          ),
                        )
                        .toList(),
                    onChanged: (v) {
                      if (v != null) setState(() => _selectedMachine = v);
                    },
                  ),
                  const SizedBox(height: 10),
                  if (!_isPureTerminal) ...[
                    DropdownButtonFormField<String>(
                      isExpanded: true,
                      key: ValueKey('harness_$effectiveClient'),
                      initialValue: effectiveClient,
                      decoration:
                          InputDecoration(labelText: context.strings.harness),
                      items: harnesses
                          .map(
                              (h) => DropdownMenuItem(value: h, child: Text(h)))
                          .toList(),
                      onChanged: (v) {
                        if (v != null && v != _selectedClient) {
                          setState(() {
                            _selectedClient = v;
                            _selectedModel = null;
                            _selectedEffort = null;
                          });
                        }
                      },
                    ),
                    if (modelsForClient.isNotEmpty) ...[
                      const SizedBox(height: 10),
                      DropdownButtonFormField<String?>(
                        isExpanded: true,
                        key: ValueKey(
                            'model_${effectiveClient}_$effectiveModel'),
                        initialValue: effectiveModel,
                        decoration:
                            InputDecoration(labelText: context.strings.model),
                        items: [
                          DropdownMenuItem<String?>(
                            value: null,
                            child: Text(context.strings.defaultModel),
                          ),
                          ...modelsForClient.map(
                            (m) => DropdownMenuItem<String?>(
                              value: m,
                              child: Text(m),
                            ),
                          ),
                        ],
                        onChanged: (v) => setState(() => _selectedModel = v),
                      ),
                    ],
                    const SizedBox(height: 10),
                    DropdownButtonFormField<String?>(
                      isExpanded: true,
                      key: ValueKey(
                          'effort_${effectiveClient}_$effectiveEffort'),
                      initialValue: effectiveEffort,
                      decoration:
                          InputDecoration(labelText: context.strings.effort),
                      items: [
                        DropdownMenuItem<String?>(
                          value: null,
                          child: Text(context.strings.defaultOption),
                        ),
                        ..._effortChoices.map(
                          (e) => DropdownMenuItem<String?>(
                            value: e,
                            child: Text(context.strings.effortLabel(e)),
                          ),
                        ),
                      ],
                      onChanged: (v) => setState(() => _selectedEffort = v),
                    ),
                    const SizedBox(height: 10),
                    TextFormField(
                      controller: _roleCtrl,
                      decoration:
                          InputDecoration(labelText: context.strings.role),
                    ),
                  ] else ...[
                    TextFormField(
                      controller: _cmdCtrl,
                      decoration: InputDecoration(
                        labelText: context.strings.startupCommand,
                        hintText: context.strings.startupHint,
                      ),
                    ),
                  ],
                  const SizedBox(height: 10),
                  TextFormField(
                    controller: _nameCtrl,
                    decoration:
                        InputDecoration(labelText: context.strings.displayName),
                  ),
                  const SizedBox(height: 10),
                  DropdownButtonFormField<String?>(
                    isExpanded: true,
                    initialValue: _selectedParent,
                    decoration:
                        InputDecoration(labelText: context.strings.parent),
                    items: [
                      DropdownMenuItem<String?>(
                        value: null,
                        child: Text(context.strings.rootNode),
                      ),
                      ...widget.mission.nodes.map(
                        (n) => DropdownMenuItem<String?>(
                          value: n.id,
                          child: Text(n.displayName),
                        ),
                      ),
                    ],
                    onChanged: (v) => setState(() => _selectedParent = v),
                  ),
                  SwitchListTile(
                    contentPadding: EdgeInsets.zero,
                    title: Text(context.strings.worktree,
                        style: const TextStyle(fontSize: 13.5)),
                    value: _useWorktree,
                    onChanged: (v) => setState(() => _useWorktree = v),
                  ),
                ],
                if (_error != null) ...[
                  const SizedBox(height: 8),
                  Text(
                    _error!,
                    style: const TextStyle(
                      color: MuhoColors.statusError,
                      fontSize: 12,
                    ),
                  ),
                ],
                const SizedBox(height: 14),
                ValueListenableBuilder<TextEditingValue>(
                  valueListenable: _promptCtrl,
                  builder: (_, val, __) {
                    final hasPrompt = val.text.trim().isNotEmpty;
                    return FilledButton.icon(
                      onPressed: _submitting ? null : _submit,
                      icon: _submitting
                          ? const SizedBox(
                              width: 16,
                              height: 16,
                              child: CircularProgressIndicator(strokeWidth: 2),
                            )
                          : const Icon(Icons.rocket_launch_outlined),
                      label: Text(
                        hasPrompt
                            ? context.strings.createAndSend
                            : context.strings.createAndStart,
                      ),
                    );
                  },
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}

class _RemoteDirPickerDialog extends StatefulWidget {
  final MuhoAppController controller;
  final String machine;
  final String? initialPath;

  const _RemoteDirPickerDialog({
    required this.controller,
    required this.machine,
    this.initialPath,
  });

  @override
  State<_RemoteDirPickerDialog> createState() => _RemoteDirPickerDialogState();
}

class _RemoteDirPickerDialogState extends State<_RemoteDirPickerDialog> {
  DirListingModel? _listing;
  bool _loading = true;
  String? _error;
  String? _lastRequestedPath;

  @override
  void initState() {
    super.initState();
    unawaited(_load(widget.initialPath));
  }

  Future<void> _load(String? path) async {
    _lastRequestedPath = path;
    setState(() {
      _loading = true;
      _error = null;
    });
    try {
      final res = await widget.controller.backend.fetchRemoteDirs(
        machine: widget.machine,
        path: path,
      );
      if (!mounted) return;
      setState(() {
        _listing = res;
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
    final machineLabel = widget.machine == 'local' &&
            widget.controller.serverDisplayName != null
        ? '${widget.controller.serverDisplayName} (Server)'
        : widget.machine;
    return AlertDialog(
      backgroundColor: MuhoColors.surface,
      title: Text(
        context.strings.chooseDirectory(machineLabel),
        style: const TextStyle(fontSize: 15),
      ),
      content: SizedBox(
        width: double.maxFinite,
        height: 340,
        child: _loading
            ? const Center(child: CircularProgressIndicator())
            : _error != null
                ? Center(
                    child: Column(
                      mainAxisSize: MainAxisSize.min,
                      children: [
                        Text(
                          _error!,
                          textAlign: TextAlign.center,
                          style: const TextStyle(
                            color: MuhoColors.statusError,
                            fontSize: 12.5,
                          ),
                        ),
                        const SizedBox(height: 12),
                        Wrap(
                          spacing: 8,
                          children: [
                            OutlinedButton(
                              onPressed: () => _load(null),
                              child: Text(context.strings.homeDirectory),
                            ),
                            FilledButton.tonal(
                              onPressed: () => _load(_lastRequestedPath),
                              child: Text(context.strings.retry),
                            ),
                          ],
                        ),
                      ],
                    ),
                  )
                : Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        _listing?.path ?? '',
                        style: const TextStyle(
                          fontSize: 11.5,
                          fontFamily: 'monospace',
                          color: MuhoColors.accent,
                        ),
                      ),
                      const Divider(),
                      Expanded(
                        child: ListView(
                          children: [
                            if (_listing?.parent != null)
                              ListTile(
                                dense: true,
                                leading:
                                    const Icon(Icons.arrow_upward, size: 18),
                                title: Text(context.strings.parentDirectory),
                                onTap: () => _load(_listing!.parent),
                              ),
                            for (final d in _listing?.dirs ?? const <DirEntryModel>[])
                              ListTile(
                                dense: true,
                                leading: const Icon(Icons.folder_outlined,
                                    size: 18, color: MuhoColors.accent),
                                title: Text(d.name),
                                enabled: d.accessible,
                                onTap: () => _load(d.path),
                              ),
                          ],
                        ),
                      ),
                    ],
                  ),
      ),
      actions: [
        TextButton(
          onPressed: () => Navigator.of(context).pop(),
          child: Text(context.strings.cancel),
        ),
        FilledButton(
          onPressed: _listing == null
              ? null
              : () => Navigator.of(context).pop(_listing!.path),
          child: Text(context.strings.selectDirectory),
        ),
      ],
    );
  }
}
