import { getLocale, type Locale } from '../../i18n';

const DICTIONARY = {
  // Connection states
  'conn.ready': { 'zh-CN': '已连接', en: 'Connected' },
  'conn.offline': { 'zh-CN': '离线', en: 'Offline' },
  'conn.expired': { 'zh-CN': '登录已过期', en: 'Session expired' },
  'conn.unknown': { 'zh-CN': '写入待核对', en: 'Verify required' },

  // Toolbar labels & hints
  'toolbar.sync': { 'zh-CN': '同步', en: 'Sync' },
  'toolbar.check': { 'zh-CN': '检查', en: 'Check' },
  'toolbar.scheduled': { 'zh-CN': '定时', en: 'Auto' },
  'toolbar.history': { 'zh-CN': '修改历史', en: 'History' },
  'toolbar.status': { 'zh-CN': '同步状态', en: 'Sync status' },
  'toolbar.reconnect': { 'zh-CN': '重新连接', en: 'Reconnect' },
  'toolbar.relogin': { 'zh-CN': '重新登录', en: 'Sign in again' },
  'toolbar.checkNow': { 'zh-CN': '立即检查', en: 'Check now' },
  'toolbar.cancelSchedule': { 'zh-CN': '取消定时', en: 'Cancel schedule' },
  'toolbar.lastCheck': { 'zh-CN': '上次检查 {0}', en: 'Last checked {0}' },
  'toolbar.neverChecked': { 'zh-CN': '尚未检查', en: 'Not checked yet' },
  'toolbar.interval': { 'zh-CN': '每 {0} 分钟', en: 'Every {0}m' },
  'toolbar.manualOnly': { 'zh-CN': '手动检查', en: 'Manual check' },
  'toolbar.scheduledHint': { 'zh-CN': '已安排下次定时同步', en: 'Scheduled for next sync' },
  'toolbar.changedCount': { 'zh-CN': '{0} 项待同步', en: '{0} pending' },
  'toolbar.syncedClean': { 'zh-CN': '已同步', en: 'Up to date' },

  // Prompt bar
  'prompt.title': { 'zh-CN': '论文有 {0} 处修改', en: '{0} paper changes' },
  'prompt.titleSingle': { 'zh-CN': '论文有新修改', en: 'Paper updated' },
  'prompt.subtitle': { 'zh-CN': '现在同步到 Overleaf 吗？', en: 'Sync to Overleaf now?' },
  'prompt.dirtyHint': { 'zh-CN': '编辑器有未保存修改，同步前请先保存', en: 'Save editor changes before syncing' },
  'prompt.later': { 'zh-CN': '稍后', en: 'Later' },
  'prompt.reviewAndSync': { 'zh-CN': '查看并同步', en: 'Review & sync' },
  'prompt.dismissing': { 'zh-CN': '处理中…', en: 'Dismissing…' },

  // Diff modal
  'diff.title': { 'zh-CN': '确认同步', en: 'Review Sync' },
  'diff.titleConflict': { 'zh-CN': '解决冲突并同步', en: 'Resolve Conflicts' },
  'diff.loading': { 'zh-CN': '正在比对本地与远端…', en: 'Comparing local and remote…' },
  'diff.empty': { 'zh-CN': '两端内容一致，无需同步', en: 'Local and remote are already in sync' },
  'diff.identical': { 'zh-CN': '两版内容一致', en: 'Content is identical' },
  'diff.selectSafe': { 'zh-CN': '全选安全项', en: 'Select safe' },
  'diff.clearAll': { 'zh-CN': '清空', en: 'None' },
  'diff.selectedCount': { 'zh-CN': '已选 {0}/{1}', en: '{0}/{1} selected' },
  'diff.refresh': { 'zh-CN': '重新比对', en: 'Refresh' },
  'diff.cancel': { 'zh-CN': '取消', en: 'Cancel' },
  'diff.close': { 'zh-CN': '关闭', en: 'Close' },
  'diff.confirmSync': { 'zh-CN': '确认同步', en: 'Confirm Sync' },
  'diff.publishMerged': { 'zh-CN': '同步合并稿', en: 'Publish Merged' },
  'diff.scheduleNext': { 'zh-CN': '下次定时同步', en: 'Schedule Next Sync' },
  'diff.publishing': { 'zh-CN': '正在同步…', en: 'Syncing…' },
  'diff.scheduling': { 'zh-CN': '正在安排…', en: 'Scheduling…' },
  'diff.remoteToLocal': { 'zh-CN': '云端 → 本地', en: 'Remote → Local' },
  'diff.baseToRemote': { 'zh-CN': '原稿 → 云端', en: 'Base → Remote' },
  'diff.baseToLocal': { 'zh-CN': '原稿 → 本地', en: 'Base → Local' },
  'diff.mergedResult': { 'zh-CN': '合并结果', en: 'Merged Result' },
  'diff.newFile': { 'zh-CN': '新增文件', en: 'New file' },
  'diff.remoteOnlyNote': {
    'zh-CN': '此文件仅远端更新，默认不勾选；勾选后将拉取云端版本覆盖本地。',
    en: 'Updated on remote only; unselected by default. Selecting pulls remote changes locally.',
  },
  'diff.safeScopeHint': {
    'zh-CN': '安全范围：仅自动勾选受版本保护的文本修改/新增；冲突、合并、二进制、改名与删除需逐项审阅确认。',
    en: 'Safe scope: only version-protected text edits/additions are preselected. Conflicts, merges, binary, renamed, and deleted files require explicit review.',
  },
  'diff.staleFrozen': {
    'zh-CN': '预览已过期或刷新失败，已冻结提交，请重新比对。',
    en: 'Preview is stale or refresh failed. Refresh before syncing.',
  },
  'diff.dirtyBlock': {
    'zh-CN': '编辑器有未保存修改，请先保存后再同步。',
    en: 'Unsaved editor changes detected. Save before syncing.',
  },
  'diff.scheduleScopeHint': {
    'zh-CN': '定时同步仅支持修改、新增或已审阅的自动合并文件。',
    en: 'Scheduled sync only supports modified, added, or reviewed merged files.',
  },

  // File kinds
  'kind.local': { 'zh-CN': '修改', en: 'Modified' },
  'kind.new': { 'zh-CN': '新增', en: 'Added' },
  'kind.merged': { 'zh-CN': '自动合并', en: 'Merged' },
  'kind.conflict': { 'zh-CN': '冲突', en: 'Conflict' },
  'kind.binary': { 'zh-CN': '二进制', en: 'Binary' },
  'kind.deleted': { 'zh-CN': '删除', en: 'Deleted' },
  'kind.remote': { 'zh-CN': '远端', en: 'Remote' },
  'kind.unknown': { 'zh-CN': '未知类型', en: 'Unsupported' },

  // Conflict & merged resolution
  'conflict.banner': {
    'zh-CN': '双方修改了同一区域。对照差异后编辑合并稿，确认后方可同步。',
    en: 'Both sides modified overlapping lines. Review both diffs and edit the merged result.',
  },
  'conflict.useLocal': { 'zh-CN': '采用本地', en: 'Use Local' },
  'conflict.useRemote': { 'zh-CN': '采用云端', en: 'Use Remote' },
  'conflict.useMerged': { 'zh-CN': '采用合并稿', en: 'Use Merged' },
  'conflict.markResolved': { 'zh-CN': '确认当前合并稿', en: 'Confirm Resolution' },
  'conflict.resolved': { 'zh-CN': '已解决', en: 'Resolved' },
  'conflict.unresolved': { 'zh-CN': '待解决', en: 'Needs resolution' },
  'conflict.editorLabel': { 'zh-CN': '最终合并稿（可编辑）', en: 'Merged Content (Editable)' },
  'conflict.gateHint': { 'zh-CN': '还有 {0} 个冲突文件待确认合并结果', en: '{0} conflict(s) still need confirmation' },

  'merged.confirm': {
    'zh-CN': '我已审阅自动合并结果，确认同步此文件',
    en: 'I have reviewed the merged result and confirm syncing',
  },
  'merged.gateHint': {
    'zh-CN': '请先审阅并确认 {0} 个自动合并文件',
    en: 'Review and confirm {0} merged file(s) first',
  },

  // Binary, deleted, renamed & unknown explicit confirmation
  'binary.title': { 'zh-CN': '二进制文件无版本保护，不会自动勾选', en: 'Binary file has no version protection and is not auto-selected' },
  'binary.confirm': { 'zh-CN': '我已核对并确认处理此二进制文件', en: 'I have reviewed and confirm handling this binary file' },
  'deleted.title': { 'zh-CN': '删除或改名无版本保护，不会自动勾选', en: 'Delete or rename has no version protection and is not auto-selected' },
  'deleted.confirm': { 'zh-CN': '我已核对并确认此删除/改名操作', en: 'I have reviewed and confirm this delete/rename action' },
  'rename.title': { 'zh-CN': '检测到改名变更，无自动版本保护，不会自动勾选', en: 'Rename detected without version protection; not auto-selected' },
  'rename.confirm': { 'zh-CN': '我已核对改名路径并确认同步', en: 'I have verified the renamed path and confirm syncing' },
  'unknown.title': { 'zh-CN': '暂不支持此变更类型，请手动核对', en: 'Unsupported change type — manual review required' },
  'unknown.note': {
    'zh-CN': '为避免误写，当前版本禁止自动勾选或直接提交该类型文件。',
    en: 'To prevent accidental writes, this file type cannot be selected or pushed here.',
  },
  'risk.gateHint': { 'zh-CN': '请先逐项确认 {0} 个二进制、改名或删除操作', en: 'Confirm {0} binary, renamed, or deleted file(s) first' },

  // Partial / publish / restore results
  'result.syncedCount': { 'zh-CN': '已同步 {0} 个文件', en: 'Synced {0} file(s)' },
  'result.scheduled': { 'zh-CN': '已安排下次定时同步', en: 'Scheduled for next sync' },
  'result.scheduleUnverified': {
    'zh-CN': '服务端未确认定时安排，请重新比对后重试。',
    en: 'Server did not confirm scheduled sync. Refresh and try again.',
  },
  'result.cancelled': { 'zh-CN': '已取消定时同步', en: 'Scheduled sync cancelled' },
  'result.partialError': { 'zh-CN': '部分文件同步失败（成功 {0}，失败 {1}）', en: 'Partial sync: {0} succeeded, {1} failed' },
  'result.unverifiedError': {
    'zh-CN': '回执不完整，请重新比对核对（成功 {0}，待核对 {1}，失败 {2}）',
    en: 'Incomplete receipt — refresh to verify ({0} ok, {1} unverified, {2} failed)',
  },
  'result.missingReceipt': { 'zh-CN': '回执缺失，待核对', en: 'Receipt missing, verify required' },
  'result.ok': { 'zh-CN': '成功', en: 'Synced' },
  'result.failed': { 'zh-CN': '失败', en: 'Failed' },
  'result.unverified': { 'zh-CN': '待核对', en: 'Unverified' },
  'result.offlineBlock': { 'zh-CN': '当前连接不可用，恢复连接后可同步。', en: 'Connection unavailable. Reconnect to sync.' },

  // History modal
  'history.title': { 'zh-CN': '修改历史', en: 'Sync History' },
  'history.loading': { 'zh-CN': '正在加载历史记录…', en: 'Loading history…' },
  'history.empty': { 'zh-CN': '暂无同步或修订历史', en: 'No sync history yet' },
  'history.filesCount': { 'zh-CN': '{0} 个文件', en: '{0} file(s)' },
  'history.restore': { 'zh-CN': '恢复为本地草稿', en: 'Restore Local Draft' },
  'history.restoring': { 'zh-CN': '正在恢复…', en: 'Restoring…' },
  'history.restoreHint': { 'zh-CN': '仅覆盖本地草稿，不会自动写入 Overleaf', en: 'Local draft only — does not push to Overleaf' },
  'history.restoredCount': { 'zh-CN': '已恢复 {0} 个文件为本地草稿', en: 'Restored {0} file(s) as local draft' },
  'history.dirtyBlock': {
    'zh-CN': '编辑器有未保存修改，请先保存后再恢复历史。',
    en: 'Unsaved editor changes detected. Save before restoring history.',
  },
  'history.restorePartialError': {
    'zh-CN': '部分文件恢复失败（成功 {0}，失败 {1}）',
    en: 'Partial restore: {0} succeeded, {1} failed',
  },
  'history.restoreUnverified': {
    'zh-CN': '恢复回执不完整（成功 {0}，待核对 {1}，失败 {2}）',
    en: 'Incomplete restore receipt ({0} ok, {1} unverified, {2} failed)',
  },
  'history.noFileDiff': { 'zh-CN': '此记录不含文件差异', en: 'No file diffs recorded' },

  // Errors
  'error.network': { 'zh-CN': '网络请求失败，请检查连接后重试', en: 'Network request failed. Check connection and retry.' },
  'error.unknown': { 'zh-CN': '操作失败', en: 'Operation failed' },
} as const;

export type SyncMessageKey = keyof typeof DICTIONARY;

export function syncTr(key: SyncMessageKey, ...values: Array<string | number>): string {
  return syncTrForLocale(getLocale(), key, ...values);
}

export function syncTrForLocale(
  locale: Locale,
  key: SyncMessageKey,
  ...values: Array<string | number>
): string {
  const entry = DICTIONARY[key];
  const template = locale === 'en' ? entry.en : entry['zh-CN'];
  if (values.length === 0) return template;
  return template.replace(/\{(\d+)\}/g, (_, idx: string) => {
    const val = values[Number(idx)];
    return val === undefined ? '' : String(val);
  });
}

export function formatSyncTimestamp(timestampMs: number | undefined, locale: Locale = getLocale()): string {
  if (!timestampMs || !Number.isFinite(timestampMs)) return '—';
  const date = new Date(timestampMs);
  if (Number.isNaN(date.getTime())) return '—';
  const now = new Date();
  const sameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();
  try {
    if (sameDay) {
      return date.toLocaleTimeString(locale === 'en' ? 'en-US' : 'zh-CN', {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: false,
      });
    }
    return date.toLocaleString(locale === 'en' ? 'en-US' : 'zh-CN', {
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    });
  } catch {
    return date.toISOString().slice(11, 19);
  }
}
