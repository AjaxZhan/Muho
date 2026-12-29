import { createContext, useEffect, useState } from 'react';
import { BookOpen, Camera, Columns2, Download, FileText, Keyboard, Network, Paperclip, Server } from 'lucide-react';
import { tr } from '../i18n';
import { isMacPlatform } from './terminalLinks';

// The active, connected Agent publishes its existing file picker to the command palette.
export interface AttachmentPicker {
  nodeId: string;
  missionId: string;
  choose: () => void;
}

export const AttachmentPickerContext = createContext<((picker: AttachmentPicker | null) => void) | null>(null);

export function workbenchTips() {
  const mac = isMacPlatform();
  const mod = mac ? '⌘' : 'Ctrl';
  const alt = mac ? '⌥' : 'Alt';
  const splitChord = mac ? '⌘D' : 'Ctrl+Alt+\\';
  return [
    {
      id: 'attach', icon: Paperclip, recent: true,
      title: tr('拖文件给 Agent'),
      keywords: '附件 添加文件 传文件 拖放 上传 拖拽 文件传输 scp upload attach file drag drop',
      description: tr('从电脑拖一个或多个文件到 Agent 终端。松开前确认目标机器，等路径出现在光标处后，再补充问题并发送。每个文件最多 16 MiB。'),
      sample: 'report.pdf', result: '/tmp/…/file-report.pdf',
    },
    {
      id: 'split', icon: Columns2, recent: true,
      title: tr('多窗格分屏对比'),
      keywords: '分屏 并排 对比 多窗格 双栏 终端 split pane side by side compare',
      description: tr('按住 {0} 点击左侧任意节点，或在终端中按 {1}，即可并排同时查看多个 Agent 或代码文件；也可以右键左侧节点打开分屏菜单。', alt, splitChord),
      sample: `${alt} + Click`, result: tr('并排双窗格'),
    },
    {
      id: 'ssh', icon: Server, recent: true,
      title: tr('通过 SSH 连接远端'),
      keywords: 'server ssh 主机 连接远程 远端服务器 remote connect',
      description: tr('在远端启动 Muho Server。打开桌面端左侧栏，点击「本机」旁的「连接 SSH」，输入 SSH 别名或 user@host，即可继续远端会话。'),
      sample: tr('连接 SSH'), result: 'user@gpu-01',
    },
    {
      id: 'links', icon: FileText, recent: true,
      title: tr('从终端打开文件'),
      keywords: '文件路径 预览 点击 打开链接 file path preview link',
      description: tr('单击 Codex 的文件或目录链接，在文件面板中打开。按住 {0} 点击普通路径即可预览。单击 HTML 文件可在浏览器中打开。', mod),
      sample: 'src/main.ts', result: tr('文件预览'),
    },
    {
      id: 'screenshot', icon: Camera, recent: false,
      title: tr('直接粘贴截图'),
      keywords: '截屏 图片 剪贴板 粘贴截图 paste screenshot image clipboard',
      description: tr('截图到剪贴板后，在远端 Agent 终端按 {0}。Muho 会把图片上传到执行机，并将路径填入会话。', mod + ' V'),
      sample: mod + ' V', result: '/tmp/…/muho-paste.png',
    },
    {
      id: 'ports', icon: Network, recent: false,
      title: tr('在本机打开远端服务'),
      keywords: '端口转发 localhost 127.0.0.1 port forwarding tunnel',
      description: tr('在桌面端的远程终端，按住 {0} 点击 localhost 链接。确认端口转发后，就能在本机浏览器里预览远端服务。', mod),
      sample: 'http://localhost:5173', result: tr('在浏览器打开'),
    },
    {
      id: 'download', icon: Download, recent: false,
      title: tr('把远端文件下载到本机'),
      keywords: '保存 下载 文件传输 download save remote file scp',
      description: tr('进入「文件」，选中远端文件，再点击预览区的「下载到本机」。也可以右键点击文件树里的文件。'),
      sample: 'results.csv', result: tr('下载到本机'),
    },
    {
      id: 'glossary', icon: BookOpen, recent: false,
      title: tr('选中术语查看解释'),
      keywords: '划词 术语 秒解 解释 glossary explain selection',
      description: tr('开启术语功能后，选中终端里的陌生词，点「秒解」立即查看解释，或点「入篮」留到稍后一起学习。'),
      sample: 'gradient checkpointing', result: tr('秒解'),
    },
    {
      id: 'shortcuts', icon: Keyboard, recent: false,
      title: tr('常用快捷键'),
      keywords: '按键 键盘 快捷键 shortcuts keyboard 搜索 搜寻 search 换行 Bot',
      description: tr('在工作台搜索操作、快速切换视图，或在 Agent 输入框中换行。'),
      sample: '', result: '',
    },
  ] as const;
}

export type WorkbenchTip = ReturnType<typeof workbenchTips>[number];
export type TipId = WorkbenchTip['id'];
export function matchesTip(tip: WorkbenchTip, query: string): boolean {
  return `${tip.title} ${tip.keywords} ${tip.description}`.toLowerCase().includes(query.trim().toLowerCase());
}

type HintId = 'attach' | 'screenshot' | 'ports' | 'download' | 'new-ssh-attachments' | 'first-remote' | 'split-switch';

const sessionSeen = new Set<HintId>();
const key = (id: HintId) => `muho:tips:v1:${id}`;

export function hasSeenHint(id: HintId): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return sessionSeen.has(id) || window.localStorage.getItem(key(id)) === '1';
  } catch {
    return sessionSeen.has(id);
  }
}

export function rememberHint(id: HintId): void {
  if (typeof window === 'undefined') return;
  sessionSeen.add(id);
  try {
    window.localStorage.setItem(key(id), '1');
  } catch {
    // Keep dismissed tips quiet in this window even when storage is unavailable.
  }
}

export function useFirstHint(id: 'first-remote' | 'download', eligible: boolean) {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    if (!eligible || hasSeenHint(id)) return;
    const timer = window.setTimeout(() => {
      if (hasSeenHint(id) || document.hidden || document.querySelector('dialog[open], [aria-modal="true"]')) return;
      rememberHint(id);
      setVisible(true);
    }, 1200);
    const hide = () => {
      window.clearTimeout(timer);
      setVisible(false);
    };
    const expiry = window.setTimeout(hide, 9500);
    window.addEventListener('keydown', hide, { once: true });
    return () => {
      window.removeEventListener('keydown', hide);
      window.clearTimeout(expiry);
      hide();
    };
  }, [eligible, id]);
  return [eligible && visible, () => setVisible(false)] as const;
}
