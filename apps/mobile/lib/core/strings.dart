import 'package:flutter/widgets.dart';

import 'models.dart';

/// Resolve persistent messages during build so changes to the locale apply immediately.
typedef LocalizedMessage = String Function(MuhoStrings strings);

extension MuhoLocalization on BuildContext {
  MuhoStrings get strings =>
      Localizations.maybeLocaleOf(this)?.languageCode == 'zh'
          ? MuhoStrings.zh
          : MuhoStrings.en;
}

enum MuhoStrings {
  en,
  zh;

  bool get _zh => this == zh;

  // Common
  String get language => _zh ? '语言' : 'Language';
  String get systemLanguage => _zh ? '跟随系统' : 'Use system language';
  String get languageSaveFailed =>
      _zh ? '无法保存语言偏好，请重试' : 'Could not save your language. Try again.';
  String get cancel => _zh ? '取消' : 'Cancel';
  String get close => _zh ? '关闭' : 'Close';
  String get delete => _zh ? '删除' : 'Delete';
  String get copy => _zh ? '复制' : 'Copy';
  String get copied => _zh ? '已复制' : 'Copied';
  String get retry => _zh ? '重试' : 'Retry';
  String get refresh => _zh ? '刷新' : 'Refresh';
  String get addMuhoServer => _zh ? '添加 Muho Server' : 'Add Muho Server';
  String get reconnect => _zh ? '重连' : 'Reconnect';
  String get reconnecting => _zh ? '重连中…' : 'Reconnecting…';
  String get tokenExpired =>
      _zh ? '令牌已失效，请重新配对' : 'Client token expired. Pair again.';

  // Home and connection
  String get resetTitle => _zh ? '重置损坏的本地配置？' : 'Reset damaged local settings?';
  String get resetInfo => _zh
      ? '这将清空本机已保存的 Server 列表、Client Token 和默认 SSH 密钥，清空后需重新配对 Server。'
      : 'This will erase the saved servers, client tokens and default SSH keys on this device. You will need to pair your servers again.';
  String get confirmReset => _zh ? '确认重置' : 'Reset';
  String get switchServer => _zh ? '切换 Muho Server' : 'Switch Muho Server';
  String get manageServers => _zh ? '管理 / 添加 Server' : 'Manage or add servers';
  String get disconnected => _zh ? '未连接 Muho Server' : 'No server connected';
  String get refreshOrReconnect => _zh ? '刷新 / 重连' : 'Refresh or reconnect';
  String get resetSettings => _zh ? '重置损坏配置' : 'Reset settings';
  String get myMissions => _zh ? '我的任务' : 'My Missions';
  String get myMachines => _zh ? '执行机' : 'Execution machines';
  String get myServers => _zh ? '我的服务端' : 'My servers';
  String get all => _zh ? '全部' : 'All';
  String get attentionFilter => _zh ? '需关注' : 'Attention';
  String get noWorking => _zh ? '暂无运行中的任务' : 'No Missions running';
  String get noAttention => _zh ? '暂无需要关注的任务' : 'No Missions need attention';
  String get keyAuth => _zh ? '公钥认证' : 'Public key';
  String get missions => _zh ? '任务' : 'Missions';
  String get machines => _zh ? '设备' : 'Machines';
  String get servers => _zh ? '服务端' : 'Servers';
  String get connecting =>
      _zh ? '正在连接 Muho Server…' : 'Connecting to Muho Server…';
  String get invalidToken =>
      _zh ? '客户端令牌已失效，请重新配对' : 'Invalid client token. Pair again.';
  String get pairAgain => _zh ? '去配对' : 'Pair again';
  String get offline => _zh
      ? '连接中断，信号恢复后将自动重连'
      : 'Disconnected. Muho will reconnect when the network returns.';
  String get reconnectNow => _zh ? '立即重连' : 'Reconnect now';
  String get missingToken =>
      _zh ? '缺少客户端令牌，请重新配对' : 'Missing client token. Pair again.';
  String get untrustedKey =>
      _zh ? 'SSH 主机指纹变更或未受信任，请确认' : 'Verify the new or untrusted SSH host key.';
  String get tokenRevoked => _zh
      ? '客户端令牌已被服务端吊销，请重新配对'
      : 'The server revoked the client token. Pair again.';
  String get invalidOrRevoked =>
      _zh ? '令牌已失效或被吊销，请重新配对' : 'Token expired or revoked. Pair again.';
  String get storageProtected => _zh
      ? '本地存储处于损坏保护模式，请先确认重置损坏配置后再修改 Server 列表'
      : 'Local settings are damaged. Reset them before editing the server list.';

  // SSH and servers
  String get keyChanged =>
      _zh ? '警告：SSH 主机指纹变更！' : 'Warning! SSH host key changed';
  String get verifyKey => _zh ? '确认 SSH 主机指纹' : 'Verify SSH host key';
  String get savedFingerprint => _zh ? '上次保存的指纹：' : 'Saved fingerprint';
  String get newFingerprint => _zh ? '当前收到的新指纹：' : 'New fingerprint';
  String get reject => _zh ? '拒绝' : 'Reject';
  String get replaceKey => _zh ? '确认替换并继续' : 'Replace and continue';
  String get trustKey => _zh ? '信任并继续' : 'Trust and continue';
  String get redactedLogs => _zh ? '脱敏诊断日志' : 'Redacted diagnostics';
  String get noLogs => _zh ? '暂无诊断日志' : 'No diagnostic logs yet';
  String get clear => _zh ? '清空' : 'Clear';
  String get logsCopied => _zh ? '已复制脱敏诊断日志' : 'Redacted logs copied';
  String get publicKey => _zh ? '本机 Ed25519 公钥' : 'Device Ed25519 public key';
  String get keyInstructions => _zh
      ? '将下方公钥追加到目标主机 ~/.ssh/authorized_keys 即可免密使用 SSH 隧道连接：'
      : 'For passwordless SSH, append this public key to ~/.ssh/authorized_keys on the target host.';
  String get keyCopied =>
      _zh ? '已复制本机 Ed25519 公钥' : 'Device Ed25519 public key copied';
  String get copyKey => _zh ? '复制公钥' : 'Copy public key';
  String get removeServerInfo => _zh
      ? '将移除此配置及其本地保存的 Client Token / SSH 凭据。'
      : 'This removes the profile, client token and SSH credentials saved on this device.';
  String get addServer => _zh ? '添加 Server' : 'Add server';
  String get firstServer =>
      _zh ? '连接你的第一台 Muho Server' : 'Connect your first Muho Server';
  String get connectionOptions => _zh
      ? '使用 SSH 隧道连接，或粘贴 muho-pair:// 配对链接。'
      : 'Use an SSH tunnel or paste a muho-pair:// pairing link.';
  String get connectOrSwitch => _zh ? '连接 / 切换' : 'Connect or switch';
  String get publicKeyInfo => _zh
      ? '查看或复制用于 SSH 隧道免密登录的手机公钥'
      : 'View or copy this device’s public key for passwordless SSH.';
  String get diagnostics => _zh ? '连接诊断日志' : 'Connection logs';
  String get diagnosticsInfo => _zh
      ? '查看已隐藏令牌与私钥的连接记录'
      : 'Review network changes with tokens and private keys redacted.';
  String get hostRequired =>
      _zh ? '请填写 SSH 主机地址与用户名' : 'Enter the SSH host and username.';
  String get invalidSshPort => _zh
      ? 'SSH 端口必须是 1-65535 之间的数字'
      : 'Enter an SSH port between 1 and 65535.';
  String get invalidMuhoPort => _zh
      ? 'Muho 端口必须是 1-65535 之间的数字'
      : 'Enter a Muho port between 1 and 65535.';
  String get keyNotReady => _zh
      ? '本机 Ed25519 密钥尚未就绪，请稍候重试'
      : 'The Ed25519 key is still being generated. Try again shortly.';
  String get passwordRequired =>
      _zh ? '请输入 SSH 密码' : 'Enter your SSH password.';
  String get pairingRequired =>
      _zh ? '请粘贴 muho-pair:// 配对串' : 'Paste a muho-pair:// link.';
  String get sshTunnel => _zh ? 'SSH 隧道' : 'SSH tunnel';
  String get directPair => _zh ? 'Direct 配对串' : 'Direct pairing';
  String get nickname => _zh ? '备注名称（可选）' : 'Nickname (optional)';
  String get nicknameHint => _zh ? '如 家里 Mac Mini' : 'e.g. Home Mac Mini';
  String get sshHost =>
      _zh ? 'SSH 主机 / Tailscale IP *' : 'SSH host or Tailscale IP *';
  String get hostHint => _zh
      ? '如 100.64.0.12 或 mac-mini.tailnet.ts.net'
      : 'e.g. 100.64.0.12 or mac-mini.tailnet.ts.net';
  String get sshUser => _zh ? 'SSH 用户名 *' : 'SSH user *';
  String get userHint => _zh ? '如 alice' : 'e.g. alice';
  String get sshPort => _zh ? 'SSH 端口' : 'SSH port';
  String get muhoPort => _zh ? 'Muho 端口' : 'Muho port';
  String get passwordAuth => _zh ? '密码认证' : 'Password';
  String get installKey => _zh
      ? '将下方公钥加入家里电脑 ~/.ssh/authorized_keys'
      : 'Add this public key to ~/.ssh/authorized_keys on the host.';
  String get generatingKey =>
      _zh ? '正在生成 Ed25519 密钥…' : 'Generating Ed25519 key…';
  String get sshPassword => _zh ? 'SSH 密码 *' : 'SSH password *';
  String get pasteLink =>
      _zh ? '粘贴 muho-pair:// 配对串 *' : 'Paste a muho-pair:// link *';
  String get linkHint => _zh
      ? '在电脑终端执行 muho server pair 获取'
      : 'Run muho server pair on your computer';
  String get pairSsh => _zh ? 'SSH 一键配对并连接' : 'Pair and connect via SSH';
  String get pairDirect => _zh ? '验证配对并连接' : 'Verify and connect';

  // Machines
  String get noMachines =>
      _zh ? '暂无执行机数据，下拉刷新' : 'No machine data. Pull down to refresh.';
  String get telemetry => _zh ? '硬件遥测' : 'Telemetry';
  String get unreachable =>
      _zh ? '该执行机当前离线或不可达' : 'This machine is offline or unreachable.';
  String get system => _zh ? '系统' : 'System';
  String get memory => _zh ? '内存' : 'Memory';

  // Missions and nodes
  String get newMission => _zh ? '新建 Mission' : 'New Mission';
  String get missionIdHint => _zh ? '如 Muho-Mobile' : 'e.g. Muho-Mobile';
  String get missionIdRequired =>
      _zh ? '请输入 Mission ID' : 'Enter a Mission ID.';
  String get idCharacters =>
      _zh ? '仅允许字母、数字、下划线和短横线' : 'Use letters, digits, underscores or hyphens.';
  String get name => _zh ? '名称' : 'Name';
  String get nameHint => _zh ? '如 移动端研发' : 'e.g. Mobile development';
  String get nameRequired => _zh ? '请输入名称' : 'Enter a name.';
  String get background => _zh ? '背景说明（可选）' : 'Background (optional)';
  String get create => _zh ? '创建' : 'Create';
  String get noServer =>
      _zh ? '还没有配置 Muho Server' : 'No Muho Server configured';
  String get connectInfo => _zh
      ? '连接电脑上的 Muho Server，查看设备、派发任务并操作终端。'
      : 'Connect to your Muho Server to check machines, send tasks and open terminals.';
  String get noMissions =>
      _zh ? '当前 Server 暂无 Mission' : 'No Missions on this server';
  String get newMissionHint => _zh
      ? '创建 Mission 来组织节点和任务，或下拉刷新。'
      : 'Tap + to create a Mission or pull down to refresh.';
  String get reconciled => _zh ? '已完成 Reconcile 对齐' : 'Reconciliation complete';
  String get reconcile => _zh ? 'Reconcile 对齐' : 'Reconcile';
  String get createNode => _zh ? '创建节点' : 'Create node';
  String get noNodes => _zh ? '该 Mission 暂无节点' : 'No nodes in this Mission';
  String get createNodeHint => _zh
      ? '点击右下角「创建节点」，可一步创建并派发首条任务'
      : 'Tap Create node to start a node and send its first task.';
  String get agentNode => _zh ? '智能体节点' : 'Agent Node';
  String get pureTerminal => _zh ? '纯终端' : 'Pure Terminal';
  String get terminal => _zh ? '终端' : 'Terminal';
  String get agent => _zh ? '智能体' : 'Agent';
  String get nodeId => _zh ? '节点 ID *' : 'Node ID *';
  String get nodeIdHint => _zh ? '如 subway_fix（字母/数字/_/-）' : 'e.g. subway_fix';
  String get nodeIdRequired => _zh ? '请输入节点 ID' : 'Enter a node ID.';
  String get workspace => _zh ? '工作目录 *' : 'Working directory *';
  String get workspaceRequired =>
      _zh ? '请选择或输入工作目录' : 'Select or enter a working directory.';
  String get browse => _zh ? '浏览远端目录' : 'Browse remote directories';
  String get firstCommand =>
      _zh ? '创建后立即执行的命令（可选）' : 'Initial command (optional)';
  String get firstPrompt =>
      _zh ? '首条任务指令（可选，建完自动派活）' : 'First task to send on launch (optional)';
  String get commandHint =>
      _zh ? '如 tail -f train.log' : 'e.g. tail -f train.log';
  String get promptHint => _zh
      ? '如 帮我排查登录接口超时并补一个回归测试'
      : 'e.g. Investigate login timeouts and add a regression test';
  String get machine => _zh ? '执行机' : 'Execution machine';
  String get harness => _zh ? '智能体工具' : 'Harness';
  String get model => _zh ? '模型（可选）' : 'Model (optional)';
  String get defaultModel => _zh ? '使用默认模型' : 'Use default model';
  String get effort => _zh ? '推理强度（可选）' : 'Reasoning effort (optional)';
  String get defaultOption => _zh ? '默认' : 'Default';
  String get role => _zh ? '节点角色' : 'Node role';
  String get startupCommand => _zh ? '启动命令（持久化）' : 'Saved startup command';
  String get startupHint => _zh ? '可选，如 bash' : 'Optional, e.g. bash';
  String get displayName => _zh ? '显示名称（可选）' : 'Display name (optional)';
  String get parent => _zh ? '父节点（可选）' : 'Parent node (optional)';
  String get rootNode => _zh ? '无（根节点）' : 'None (root node)';
  String get worktree =>
      _zh ? '使用 git-worktree 隔离目录' : 'Isolate with a Git worktree';
  String get createAndSend => _zh ? '创建节点并派发任务' : 'Create node and send task';
  String get createAndStart => _zh ? '创建并启动节点' : 'Create and start node';
  String get homeDirectory => _zh ? '返回主目录 (~)' : 'Home directory (~)';
  String get parentDirectory => _zh ? '..（上一级）' : '.. (parent directory)';
  String get selectDirectory => _zh ? '选择当前目录' : 'Select this directory';

  // Terminal
  String get connectingTerminal => _zh ? '正在连接终端…' : 'Connecting to terminal…';
  String get terminalRevoked =>
      _zh ? '客户端令牌已吊销，请重新配对' : 'Client token revoked. Pair again.';
  String get networkInterrupted =>
      _zh ? '网络抖动，正在重连…' : 'Network interrupted. Reconnecting…';
  String get streamInterrupted =>
      _zh ? '终端流已中断，正在重连…' : 'Terminal stream interrupted. Reconnecting…';
  String get commandSent => _zh ? '命令已发送至终端' : 'Command sent to terminal';
  String get taskQueued => _zh ? '已入队等待送达' : 'Queued for delivery';
  String get urgentDelivered => _zh ? '已紧急插队送达' : 'Delivered with priority';
  String get delivered => _zh ? '已送达节点' : 'Delivered to node';
  String get snapshotRefreshed =>
      _zh ? '已刷新终端快照' : 'Terminal snapshot refreshed';
  String get resumeRequested => _zh ? '已触发节点 Resume' : 'Node resume requested';
  String get recoverRequested => _zh ? '已触发节点健康恢复' : 'Node recovery requested';
  String get deleteNodeInfo => _zh
      ? '将从 Mission 中移除该节点并终止其远端终端。'
      : 'This removes the node from the Mission and closes its remote terminal.';
  String get observe => _zh ? '只读观察' : 'Read only';
  String get takenOver => _zh ? '已接管' : 'In control';
  String get snapshot => _zh ? '刷新终端快照' : 'Refresh terminal snapshot';
  String get resume => _zh ? '复活节点 (--resume)' : 'Resume node (--resume)';
  String get recover => _zh ? '健康检查并恢复' : 'Check and recover node';
  String get deleteNode => _zh ? '删除节点' : 'Delete node';
  String get sendCommand => _zh ? '发命令' : 'Command';
  String get sendTask => _zh ? '发任务' : 'Task';
  String get directInput => _zh ? '直敲终端' : 'Type in terminal';
  String get shellHint =>
      _zh ? '输入 Shell 命令（自动回车执行）…' : 'Enter a shell command to run…';
  String get steer => _zh ? '紧急 Steer 插队发送' : 'Send urgently (Steer)';
  String get paste => _zh ? '粘贴' : 'Paste';

  String secureReadFailed(Object error) => _zh
      ? '安全存储读取失败（已保护未覆盖）: $error'
      : 'Could not read secure storage. Saved data is protected. $error';
  String profilesFailed(Object error) => _zh
      ? '本地 Server 配置解析失败（已保护未覆盖）: $error'
      : 'Could not parse server profiles. Saved data is protected. $error';
  String localReadFailed(Object error) => _zh
      ? '本地状态读取失败（已保护未覆盖）: $error'
      : 'Could not read local settings. Saved data is protected. $error';
  String keyMismatch(String host, int port) => _zh
      ? '主机 $host:$port 返回的指纹与上次保存不一致，可能存在中间人攻击或目标机器重装系统：'
      : 'The fingerprint for $host:$port has changed. This may indicate a man-in-the-middle attack or a reinstalled host. Verify the new fingerprint before continuing.';
  String firstConnection(String host, int port, String keyType) => _zh
      ? '首次连接 $host:$port（$keyType），请核对 SHA-256 指纹：'
      : 'First connection to $host:$port ($keyType). Verify the SHA-256 fingerprint.';
  String keyFailed(Object error) => _zh
      ? '读取或生成公钥失败: $error'
      : 'Could not read or generate the public key. $error';
  String generateFailed(Object error) =>
      _zh ? '生成本机 SSH 密钥失败: $error' : 'Could not generate the SSH key. $error';
  String removeServer(String name) =>
      _zh ? '删除 Server「$name」？' : 'Remove server “$name”?';
  String pairingTarget(String target) =>
      _zh ? '目标: $target' : 'Target: $target';
  String reconnectingTo(String name) =>
      _zh ? '已向 $name 发起重连' : 'Reconnecting to $name';
  String reconnectFailed(Object error) =>
      _zh ? '重连失败: $error' : 'Reconnect failed: $error';
  String activeNodes(int active, int total) =>
      _zh ? '活跃节点 $active/$total' : 'Active nodes: $active/$total';
  String liveTelemetry(String name) =>
      _zh ? '实时遥测 · $name' : 'Live telemetry · $name';
  String nodeCount(int count) =>
      _zh ? '$count 节点' : '$count ${count == 1 ? "node" : "nodes"}';
  String working(int count) => _zh ? '$count 运行中' : '$count working';
  String attention(int count) =>
      _zh ? '$count 需关注' : '$count ${count == 1 ? "needs" : "need"} attention';
  String queued(int count) => _zh ? '排队 $count' : '$count queued';
  String reconcileFailed(Object error) =>
      _zh ? 'Reconcile 失败: $error' : 'Reconcile failed: $error';
  String firstTaskFailed(String error) => _zh
      ? '节点已启动，但首条任务发送失败（草稿已保留）: $error'
      : 'Node started. The first task failed to send and was saved as a draft. $error';
  String chooseDirectory(String name) =>
      _zh ? '选择目录 · $name' : 'Select directory · $name';
  String terminalError(String message) =>
      _zh ? '终端错误: $message' : 'Terminal error: $message';
  String closed(String reason) =>
      _zh ? '连接已断开 ($reason)，准备重连…' : 'Disconnected ($reason). Reconnecting…';
  String takeoverFailed(Object error) =>
      _zh ? '接管失败: $error' : 'Could not take control. $error';
  String releaseFailed(Object error) =>
      _zh ? '释放控制权失败: $error' : 'Could not release control. $error';
  String inputFailed(Object error) =>
      _zh ? '按键发送失败: $error' : 'Could not send input. $error';
  String sendFailed(Object error) => _zh
      ? '发送失败（草稿已保留，点击重试）: $error'
      : 'Send failed. Draft saved. Tap to retry. $error';
  String operationFailed(Object error) =>
      _zh ? '操作失败: $error' : 'Operation failed: $error';
  String confirmDelete(String name) =>
      _zh ? '删除节点 $name？' : 'Delete node $name?';
  String taskHint(String name) =>
      _zh ? '给 $name 发任务…' : 'Send a task to $name…';

  String renderFailed(String error) => _zh
      ? '界面渲染异常，请返回重试\n$error'
      : 'Could not display this screen. Go back and try again.\n$error';
  String get direct => _zh ? '直连' : 'Direct';
  String serverSubtitle(ServerProfileModel profile) =>
      profile.mode == TransportMode.sshTunnel
          ? profile.subtitle
          : '$direct · ${profile.url ?? ''}';

  String machineState(String state) => switch (state) {
        'connected' => _zh ? '已连接' : 'Connected',
        'connecting' => _zh ? '连接中' : 'Connecting',
        'needs_login' => _zh ? '需要登录' : 'Login required',
        'unreachable' => _zh ? '不可达' : 'Unreachable',
        _ => state,
      };
  String harnesses(List<String> values) =>
      _zh ? '智能体工具：${values.join("、")}' : 'Harnesses: ${values.join(", ")}';
  String cpuUsage(String usage, int? cores) {
    final count = cores ?? "--";
    if (_zh) return '$usage% ($count 核)';
    return '$usage% ($count ${cores == 1 ? "core" : "cores"})';
  }

  String nodeStatus(String status) => switch (status) {
        'idle' => _zh ? '空闲' : 'Idle',
        'working' => _zh ? '运行中' : 'Working',
        'done' => _zh ? '已完成' : 'Done',
        'blocked' => _zh ? '受阻' : 'Blocked',
        'need_human' => _zh ? '需人工处理' : 'Needs attention',
        'error' => _zh ? '错误' : 'Error',
        'machine_offline' => _zh ? '执行机离线' : 'Machine offline',
        'stopped' => _zh ? '已停止' : 'Stopped',
        'missing' => _zh ? '缺失' : 'Missing',
        'drifted' => _zh ? '已偏离' : 'Drifted',
        'orphaned' => _zh ? '孤立' : 'Orphaned',
        'synced' => _zh ? '已对齐' : 'Synced',
        _ => status,
      };
  String nodeKind(NodeModel node) =>
      node.isPureTerminal ? terminal : (node.agentClient ?? agent);
  String startFailed(String? state, bool draftSaved) {
    final reason = state == null ? '' : ' (${nodeStatus(state)})';
    if (_zh) return '节点已创建但启动异常$reason${draftSaved ? "，首条任务草稿已保留" : ""}';
    return 'Node created but failed to start$reason.${draftSaved ? " First task saved as a draft." : ""}';
  }

  String advanced(String summary) =>
      _zh ? '高级配置（执行机: $summary）' : 'Advanced (machine: $summary)';
  String effortLabel(String value) => switch (value) {
        'low' => _zh ? '低' : 'Low',
        'medium' => _zh ? '中' : 'Medium',
        'high' => _zh ? '高' : 'High',
        'xhigh' => _zh ? '极高' : 'Extra high',
        _ => value,
      };
}
