import { tr } from '../i18n';
import { daemonApi } from '../api/daemonClient';
import { prepareSandboxedHtml, HTML_SANDBOX } from '../components/files/HtmlPreviewViewer';
import {
  invokeLocalOpenPath,
  invokeOpenTempHtmlInBrowser,
  isTauriDesktop,
  waitForDesktopBridge,
} from './desktopBridge';
import { splitPathAndLine, type ParsedTerminalPathMatch } from './fileSandbox';

export const HTML_EXT_RE = /\.html?$/i;

export function terminalHtmlPath(raw: string): string | null {
  const target = raw.trim();
  if (!target || target.startsWith('//')) return null;
  let path = target.split(/[?#]/, 1)[0] ?? '';
  if (/^file:\/\//i.test(target)) {
    try {
      path = new URL(target).pathname.replace(/^\/(?=[a-z]:\/)/i, '');
    } catch {
      return null;
    }
  } else if (!/^[a-z]:[\\/]/i.test(path) && /^[a-z][a-z0-9+.-]*:/i.test(splitPathAndLine(path).path)) {
    return null;
  }
  try {
    if (path.startsWith('/') || path.startsWith('~/') || /^[a-z]:[\\/]/i.test(path)) path = decodeURIComponent(path);
  } catch {
    return null;
  }
  path = splitPathAndLine(path).path;
  return HTML_EXT_RE.test(path) && !path.includes('\0') ? path : null;
}

type HtmlDocument = { name: string; machine: string; absPath: string; html: string };

export async function readTerminalHtml(missionId: string, match: ParsedTerminalPathMatch) {
  if (match.kind === 'external') {
    return daemonApi.readMissionFileRawHtml(missionId, match.scope, '', {
      externalPath: match.externalPath,
    });
  }
  try {
    return await daemonApi.readMissionFileRawHtml(missionId, match.scope, match.relPath);
  } catch (err) {
    // Relative shared/ links can refer to either the workspace or the Mission.
    if (
      match.scope === 'shared' ||
      !match.relPath.startsWith('shared/') ||
      (err as { kind?: string }).kind !== 'not_found'
    ) throw err;
    return daemonApi.readMissionFileRawHtml(missionId, 'shared', match.relPath.slice('shared/'.length));
  }
}

export async function openHtmlInBrowser(
  load: () => Promise<HtmlDocument>,
  knownFile?: Pick<HtmlDocument, 'machine' | 'absPath'>,
): Promise<string> {
  // Reserve the tab during the click. SSH reads can outlast browser user activation.
  const desktop = isTauriDesktop();
  const tab = desktop ? null : window.open('about:blank', '_blank');
  if (!desktop && !tab) throw new Error(tr('请允许 Muho 打开新标签页'));
  if (tab) {
    tab.opener = null;
    tab.document.title = tr('正在读取 HTML…');
  }
  try {
    const bridge = desktop ? await waitForDesktopBridge() : null;
    const openOriginal = async (file: Pick<HtmlDocument, 'machine' | 'absPath'>) => {
      if (
        bridge?.isRemoteServer !== false ||
        file.machine !== 'local' ||
        !HTML_EXT_RE.test(file.absPath)
      ) return false;
      try {
        await invokeLocalOpenPath({ target: file.absPath });
        return true;
      } catch {
        return false;
      }
    };
    if (knownFile && await openOriginal(knownFile)) return tr('已在本机浏览器打开');
    const file = await load();
    if (!file || typeof file.html !== 'string') throw new Error(tr('未收到 HTML 内容'));
    if (tab) {
      if (tab.closed) throw new Error(tr('预览标签页已关闭'));
      const doc = tab.document;
      doc.title = file.name;
      const frame = doc.createElement('iframe');
      frame.title = file.name;
      frame.setAttribute('sandbox', HTML_SANDBOX);
      frame.referrerPolicy = 'no-referrer';
      frame.style.cssText = 'position:fixed;inset:0;width:100%;height:100%;border:0';
      frame.srcdoc = prepareSandboxedHtml(file.html);
      doc.body.replaceChildren(frame);
      return tr('已在新标签页打开');
    }
    if (!knownFile && await openOriginal(file)) return tr('已在本机浏览器打开');
    const result = await invokeOpenTempHtmlInBrowser({
      name: file.name,
      html: file.html,
      sourceKey: `${bridge?.activeServerId}:${file.machine}:${file.absPath}`,
    });
    if (result.kind === 'unsupported') throw new Error(tr('请更新 Muho Desktop 后再打开 HTML'));
    if (result.kind === 'error') throw new Error(result.message);
    return tr('已在本机浏览器打开临时副本');
  } catch (err) {
    tab?.close();
    throw err;
  }
}
