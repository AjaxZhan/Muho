import { getLocale, useLanguage, type Locale } from '../../i18n';

const EN_MESSAGES = {
  // View modes
  '终端': 'Terminal',
  '源码': 'Source',
  '分栏': 'Split',
  '终端+PDF': 'Term + PDF',
  '预览': 'PDF',

  // Top bar & actions
  '文件与大纲': 'Files & Outline',
  '收起侧栏': 'Collapse sidebar',
  '展开侧栏': 'Expand sidebar',
  '编译': 'Compile',
  '编译中…': 'Compiling…',
  '重新编译': 'Recompile',
  '本地编译': 'Local compile',
  '云端已同步': 'Cloud synced',
  '本地': 'Local',
  '云端': 'Cloud',
  '选择编译来源': 'Choose compile source',
  '本地编译器（快速、含本地草稿）': 'Local engine (fast, includes local drafts)',
  '云端编译（仅渲染已同步远端稿）': 'Cloud compile (synced remote draft only)',
  '跳转到 PDF 对应位置': 'Jump to PDF location (SyncTeX)',
  '跳转至源码': 'Jump to source',
  '保存': 'Save',
  '保存中…': 'Saving…',
  '已保存': 'Saved',
  '有未保存修改': 'Unsaved changes',
  '在文件中查找': 'Find in file',
  '自动换行': 'Soft wrap',
  '更多操作': 'More actions',
  '从磁盘重新加载': 'Reload from disk',
  '设为编译主文档': 'Set as main TeX',
  '主文档': 'Main',

  // Sidebar
  '文件': 'Files',
  '大纲': 'Outline',
  '刷新文件列表': 'Refresh files',
  '显示构建产物': 'Show build artifacts',
  '隐藏构建产物': 'Hide build artifacts',
  '目录为空': 'Empty directory',
  '加载文件中…': 'Loading files…',
  '无法加载文件列表': 'Failed to load files',
  '当前文件暂无章节大纲': 'No sections in current file',
  '支持 \\section / \\subsection 等 LaTeX 标题': 'Parses \\section, \\subsection, etc.',
  '引用的子文件': 'Included files',
  '文件树': 'File tree',

  // Editor states & conflict protection
  '选择左侧 .tex 或文本文件开始编辑': 'Select a .tex or text file from the sidebar to edit',
  '正在读取文件…': 'Loading file…',
  '该文件为二进制文件，无法在源码编辑器中直接编辑': 'Binary file cannot be edited in source view',
  '该文件为图片文件': 'Image file preview',
  '文件超过在线编辑大小限制': 'File exceeds inline edit size limit',
  '读取文件失败': 'Failed to load file',
  '重试': 'Retry',
  '行 {0}，列 {1}': 'Ln {0}, Col {1}',
  '文件已被外部修改（可能由 Agent 更新），已保留你的未保存草稿': 'Modified externally (possibly by an Agent). Your unsaved draft is preserved.',
  '重新加载磁盘版': 'Reload disk',
  '覆盖保存': 'Overwrite',
  '对比外部改动': 'Compare',
  '收起对比': 'Hide diff',
  '你的草稿': 'Your draft',
  '磁盘最新': 'On disk',
  '保存失败：{0}': 'Save failed: {0}',
  '关闭提示': 'Dismiss',

  // PDF preview
  'PDF · 本地编译': 'PDF · Local',
  'PDF · 云端已同步': 'PDF · Cloud synced',
  'PDF · 上次编译': 'PDF · Last build',
  '稿件已修改': 'Draft edited',
  '上次成功': 'Last valid',
  '编译失败，保留上次成功预览': 'Compile failed — showing last successful PDF',
  '云端预览仅反映最近一次已同步到 Overleaf 的稿件': 'Cloud preview reflects only the last synced Overleaf revision',
  '尚未编译论文': 'No compiled PDF yet',
  '点击上方“编译”生成预览，支持本地快速编译与云端已同步预览。': 'Click Compile above to render the PDF preview from local engine or synced Overleaf draft.',
  '立即编译': 'Compile now',
  '改用云端已同步预览': 'Preview synced cloud PDF',
  '本机缺少本地 LaTeX 编译引擎': 'Local LaTeX compiler unavailable',
  '可安装本地编译器（如 Tectonic），或直接预览最近一次已同步到 Overleaf 的 PDF。': 'Install a local engine (e.g. Tectonic) or preview the last synced Overleaf PDF.',
  '正在加载 PDF…': 'Loading PDF…',
  'PDF 加载失败': 'Failed to load PDF',
  '缩小': 'Zoom out',
  '放大': 'Zoom in',
  '适合宽度': 'Fit width',
  '适合整页': 'Fit page',
  '实际大小 (100%)': 'Actual size (100%)',
  '上一页': 'Previous page',
  '下一页': 'Next page',
  '下载 PDF': 'Download PDF',
  '双击页面跳转源码': 'Double-click page to jump to source',
  '第 {0} / {1} 页': 'Page {0} / {1}',
  '反查源码失败：{0}': 'SyncTeX jump failed: {0}',
  '未找到对应的 PDF 位置': 'No matching PDF position found',
  '未找到对应的源码位置': 'No matching source line found',
  '无 SyncTeX 定位数据': 'SyncTeX unavailable for this build',

  // Diagnostics
  '编译诊断': 'Diagnostics',
  '{0} 个问题': '{0} issues',
  '1 个问题': '1 issue',
  '编译日志': 'Build log',
  '查看日志': 'View log',
  '问题列表': 'Issues',
  '无详细日志': 'No log output',
  '拖动调整分栏比例（双击重置）': 'Drag to resize panes (double-click to reset)',
  '切回主文档': 'Open main doc',
  '未保存草稿数量：{0}': '{0} unsaved drafts',
  '无法加载编译状态': 'Could not fetch compile status',
  '未找到可编译的 .tex 主文档': 'No root .tex document found to compile',
  '存在未保存冲突，请先处理冲突后再编译': 'Resolve unsaved file conflict before compiling',
} as const;

export type PaperMessageKey = keyof typeof EN_MESSAGES;

export function paperTr(locale: Locale, key: PaperMessageKey, ...values: unknown[]): string {
  const base: string = locale === 'en' ? EN_MESSAGES[key] : key;
  if (!values.length) return base;
  return base.replace(/\{(\d+)\}/g, (_, idx: string) => String(values[Number(idx)] ?? ''));
}

export function usePaperLocale(): {
  locale: Locale;
  t: (key: PaperMessageKey, ...values: unknown[]) => string;
} {
  const { locale } = useLanguage();
  return {
    locale,
    t: (key: PaperMessageKey, ...values: unknown[]) => paperTr(locale, key, ...values),
  };
}

export function currentPaperLocale(): Locale {
  return getLocale();
}
