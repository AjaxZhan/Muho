import type { DocDocument, DocGroup, DocPageMeta, Locale } from '../types';
import { extractFirstTitle, extractHeadings, stripMarkdownToPlainText } from './markdown';

// Eagerly load docs guide markdown, manifest, and root CHANGELOG if present.
// Paths are relative to apps/site/src/lib/docsLoader.ts -> repo root is ../../../../
const rawDocModules = import.meta.glob<string>('../../../../docs/guide/*/*.md', {
  query: '?raw',
  import: 'default',
  eager: true,
});

const rawManifestModules = import.meta.glob<unknown>('../../../../docs/guide/manifest.json', {
  eager: true,
  import: 'default',
});

const rawChangelogModules = import.meta.glob<string>('../../../../CHANGELOG.md', {
  query: '?raw',
  import: 'default',
  eager: true,
});

interface DefaultPageSpec {
  slug: string;
  enTitle: string;
  zhTitle: string;
  enDescription: string;
  zhDescription: string;
}

interface DefaultGroupSpec {
  id: string;
  enTitle: string;
  zhTitle: string;
  items: DefaultPageSpec[];
}

const DEFAULT_GROUPS: DefaultGroupSpec[] = [
  {
    id: 'getting-started',
    enTitle: 'Getting Started',
    zhTitle: '快速上手',
    items: [
      {
        slug: 'introduction',
        enTitle: 'Introduction',
        zhTitle: '认识 Muho',
        enDescription: 'Why Muho exists and how Missions unite coding agents across machines.',
        zhDescription: '了解 Muho 的定位，以及如何用 Mission 聚合多机编程 Agent。',
      },
      {
        slug: 'installation',
        enTitle: 'Installation',
        zhTitle: '安装指南',
        enDescription: 'Install Muho Desktop, CLI + Server, Herdr Core, and coding CLIs.',
        zhDescription: '安装 Muho 桌面版、CLI + Server、Herdr Core 与各编程 CLI。',
      },
      {
        slug: 'quickstart',
        enTitle: 'Quickstart',
        zhTitle: '5 分钟快速开始',
        enDescription: 'Create your first Mission, launch nodes, and connect a remote machine.',
        zhDescription: '创建第一个 Mission、启动本地与远端节点并跑通跨机协作。',
      },
    ],
  },
  {
    id: 'core-workflows',
    enTitle: 'Core Workflows',
    zhTitle: '核心工作流',
    items: [
      {
        slug: 'missions-and-context',
        enTitle: 'Missions & Context',
        zhTitle: 'Mission 与统一上下文',
        enDescription: 'Shared mission files, AGENTS.md rules, knowledge paths, and session mirrors.',
        zhDescription: '共享背景、团队规范、知识路径、shared 目录与会话镜像。',
      },
      {
        slug: 'node-tree-and-reconcile',
        enTitle: 'Node Tree & Reconcile',
        zhTitle: '节点树与声明式 Reconcile',
        enDescription: 'Visual node topology, git worktrees, dry-run reconcile, and pane adoption.',
        zhDescription: '实时节点树拓扑、Git Worktree 隔离、安全 Reconcile 与收编终端。',
      },
      {
        slug: 'messaging-and-kanban',
        enTitle: 'Messaging & Kanban',
        zhTitle: '节点通信与 DAG 看板',
        enDescription: 'Non-interrupting queued delivery, urgent steer, ask-human, and 1-card-1-file Kanban.',
        zhDescription: '不打断执行的排队合并投递、紧急 Steer、人工请示与单卡单文件看板。',
      },
      {
        slug: 'muho-bot-and-feishu',
        enTitle: 'Muho Bot & Feishu',
        zhTitle: '总控 Muho Bot 与飞书',
        enDescription: 'Cross-mission delegation, silent noise filtering, Live Attention, and Feishu bot.',
        zhDescription: '跨 Mission 总控派活、静默降噪、活体待办与飞书私聊接入。',
      },
    ],
  },
  {
    id: 'multi-machine',
    enTitle: 'Machines & Learning',
    zhTitle: '多机协作与学习',
    items: [
      {
        slug: 'remote-machines-and-servers',
        enTitle: 'Remote Machines & Servers',
        zhTitle: '远端机器、Server 与端口转发',
        enDescription: 'SSH tunnels, pairing tokens, zero-dep Thin Client, and remote port forwarding.',
        zhDescription: 'SSH 隧道、配对令牌、零依赖薄客户端与远端开发端口转发。',
      },
      {
        slug: 'glossary-learning',
        enTitle: 'Terminal Glossary',
        zhTitle: '终端术语速学',
        enDescription: 'Capture unfamiliar terms from live output and build a shared Mission glossary.',
        zhDescription: '从实时终端输出采集陌生术语并沉淀为团队共享词表。',
      },
      {
        slug: 'supported-clis',
        enTitle: 'Supported CLIs',
        zhTitle: '支持的编程 CLI',
        enDescription: 'Launch defaults, hooks, and capabilities for Claude Code, Codex, OpenCode, Kimi, agy, Pi, OMP, and MiniMax Code.',
        zhDescription: 'Claude Code、Codex、OpenCode、Kimi Code、agy、Pi、OMP 与 MiniMax Code 的适配细节。',
      },
    ],
  },
  {
    id: 'reference',
    enTitle: 'Reference',
    zhTitle: '参考手册',
    items: [
      {
        slug: 'cli-reference',
        enTitle: 'CLI Reference',
        zhTitle: 'CLI 命令参考',
        enDescription: 'Operator and managed-node commands for the unified muho CLI.',
        zhDescription: '统一 muho CLI 的 Operator 与受管节点命令速查。',
      },
      {
        slug: 'architecture-and-adrs',
        enTitle: 'Architecture & ADRs',
        zhTitle: '系统架构与决策记录',
        enDescription: 'Three-layer runtime stack, security model, and architectural guardrails.',
        zhDescription: '三层无环架构、安全边界与关键架构决策记录。',
      },
    ],
  },
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readLocalizedString(value: unknown, locale: Locale): string | null {
  if (typeof value === 'string' && value.trim().length > 0) {
    return value.trim();
  }
  if (isRecord(value)) {
    const exact = value[locale];
    if (typeof exact === 'string' && exact.trim().length > 0) return exact.trim();
    const shortKey = locale === 'zh-CN' ? 'zh' : 'en';
    const shortVal = value[shortKey];
    if (typeof shortVal === 'string' && shortVal.trim().length > 0) return shortVal.trim();
    const fallback = value.en ?? value['zh-CN'] ?? value.zh;
    if (typeof fallback === 'string' && fallback.trim().length > 0) return fallback.trim();
  }
  return null;
}

function getMarkdownByLocaleAndSlug(locale: Locale, slug: string): { markdown: string | null; sourcePath: string } {
  const exactKey = `../../../../docs/guide/${locale}/${slug}.md`;
  const exact = rawDocModules[exactKey];
  if (typeof exact === 'string' && exact.trim().length > 0) {
    return { markdown: exact, sourcePath: `docs/guide/${locale}/${slug}.md` };
  }

  const fallbackLocale: Locale = locale === 'en' ? 'zh-CN' : 'en';
  const fallbackKey = `../../../../docs/guide/${fallbackLocale}/${slug}.md`;
  const fallback = rawDocModules[fallbackKey];
  if (typeof fallback === 'string' && fallback.trim().length > 0) {
    return { markdown: fallback, sourcePath: `docs/guide/${fallbackLocale}/${slug}.md` };
  }

  return { markdown: null, sourcePath: `docs/guide/${locale}/${slug}.md` };
}

function parseManifestGroups(locale: Locale): DocGroup[] | null {
  const manifestEntries = Object.values(rawManifestModules);
  const rawManifest = manifestEntries[0];
  if (!rawManifest) return null;

  let rawGroups: unknown[] | null = null;

  if (Array.isArray(rawManifest)) {
    rawGroups = rawManifest;
  } else if (isRecord(rawManifest)) {
    const localeBranch = rawManifest[locale] ?? rawManifest[locale === 'zh-CN' ? 'zh' : 'en'];
    if (Array.isArray(localeBranch)) {
      rawGroups = localeBranch;
    } else if (Array.isArray(rawManifest.sections)) {
      rawGroups = rawManifest.sections;
    } else if (Array.isArray(rawManifest.groups)) {
      rawGroups = rawManifest.groups;
    } else if (Array.isArray(rawManifest.nav)) {
      rawGroups = rawManifest.nav;
    }
  }

  if (!rawGroups || rawGroups.length === 0) return null;

  const groups: DocGroup[] = [];
  for (let i = 0; i < rawGroups.length; i++) {
    const entry = rawGroups[i];
    if (!isRecord(entry)) continue;
    const rawItems = Array.isArray(entry.items)
      ? entry.items
      : Array.isArray(entry.pages)
        ? entry.pages
        : [];
    if (rawItems.length === 0) continue;

    const groupId = typeof entry.id === 'string' && entry.id.trim().length > 0 ? entry.id.trim() : `group-${i}`;
    const groupTitle =
      readLocalizedString(entry.title, locale) ??
      readLocalizedString(entry.label, locale) ??
      readLocalizedString(entry.group, locale) ??
      groupId;

    const items: DocPageMeta[] = [];
    for (const item of rawItems) {
      if (typeof item === 'string') {
        const slug = item.replace(/\.md$/i, '').trim();
        if (!slug) continue;
        const { markdown } = getMarkdownByLocaleAndSlug(locale, slug);
        items.push({
          slug,
          title: (markdown ? extractFirstTitle(markdown) : null) ?? slug,
          description: '',
          groupId,
          groupTitle,
        });
        continue;
      }
      if (!isRecord(item)) continue;
      const slugRaw = typeof item.slug === 'string' ? item.slug : typeof item.id === 'string' ? item.id : '';
      const slug = slugRaw.replace(/\.md$/i, '').trim();
      if (!slug) continue;

      const { markdown } = getMarkdownByLocaleAndSlug(locale, slug);
      const title =
        readLocalizedString(item.title, locale) ??
        readLocalizedString(item.label, locale) ??
        (markdown ? extractFirstTitle(markdown) : null) ??
        slug;
      const description =
        readLocalizedString(item.description, locale) ??
        readLocalizedString(item.summary, locale) ??
        '';

      items.push({ slug, title, description, groupId, groupTitle });
    }

    if (items.length > 0) {
      groups.push({ id: groupId, title: groupTitle, items });
    }
  }

  return groups.length > 0 ? groups : null;
}

function buildDefaultGroups(locale: Locale): DocGroup[] {
  return DEFAULT_GROUPS.map((group) => {
    const groupTitle = locale === 'zh-CN' ? group.zhTitle : group.enTitle;
    return {
      id: group.id,
      title: groupTitle,
      items: group.items.map((item) => {
        const { markdown } = getMarkdownByLocaleAndSlug(locale, item.slug);
        const extracted = markdown ? extractFirstTitle(markdown) : null;
        return {
          slug: item.slug,
          title: extracted ?? (locale === 'zh-CN' ? item.zhTitle : item.enTitle),
          description: locale === 'zh-CN' ? item.zhDescription : item.enDescription,
          groupId: group.id,
          groupTitle,
        };
      }),
    };
  });
}

function fallbackDocMarkdown(meta: DocPageMeta, locale: Locale): string {
  if (locale === 'zh-CN') {
    return `# ${meta.title}\n\n${meta.description}\n\n> [!NOTE]\n> 该指南章节正在同步构建中。你可以先查看 GitHub 仓库中的架构与 CLI 规范文档，或切换左侧其它章节阅读。`;
  }
  return `# ${meta.title}\n\n${meta.description}\n\n> [!NOTE]\n> This guide page is currently syncing into \`docs/guide/\`. In the meantime, browse adjacent sections or inspect the full architecture specifications in the GitHub repository.`;
}

export interface DocsCatalog {
  groups: DocGroup[];
  pages: DocDocument[];
  bySlug: Map<string, DocDocument>;
  slugSet: Set<string>;
}

const catalogCache = new Map<Locale, DocsCatalog>();

export function getDocsCatalog(locale: Locale): DocsCatalog {
  const cached = catalogCache.get(locale);
  if (cached) return cached;

  const groups = parseManifestGroups(locale) ?? buildDefaultGroups(locale);
  const pages: DocDocument[] = [];
  const bySlug = new Map<string, DocDocument>();
  const slugSet = new Set<string>();

  for (const group of groups) {
    for (const item of group.items) {
      const { markdown: rawMd, sourcePath } = getMarkdownByLocaleAndSlug(locale, item.slug);
      const exists = rawMd !== null;
      const markdown = rawMd ?? fallbackDocMarkdown(item, locale);
      const headings = extractHeadings(markdown);
      const plainText = stripMarkdownToPlainText(markdown);

      const doc: DocDocument = {
        ...item,
        markdown,
        headings,
        plainText,
        sourcePath,
        exists,
      };
      pages.push(doc);
      bySlug.set(doc.slug, doc);
      slugSet.add(doc.slug);
    }
  }

  const catalog: DocsCatalog = { groups, pages, bySlug, slugSet };
  catalogCache.set(locale, catalog);
  return catalog;
}

export function getChangelogContent(locale: Locale): { markdown: string; headings: ReturnType<typeof extractHeadings> } {
  const raw = Object.values(rawChangelogModules)[0];
  if (typeof raw === 'string' && raw.trim().length > 0) {
    return {
      markdown: raw,
      headings: extractHeadings(raw),
    };
  }

  const fallback =
    locale === 'zh-CN'
      ? `# 更新日志\n\n> [!NOTE]\n> 完整发布记录与二进制校验包托管在 [GitHub Releases](https://github.com/AjaxZhan/muho/releases)。\n\n## v1.1.7\n\n- 跨机器节点树、状态感知消息队列与 Muho Bot 稳定运行。\n- Desktop 内置 LoopbackProxy 与零公网暴露 SSH 隧道连接。`
      : `# Changelog\n\n> [!NOTE]\n> Full release notes and signed desktop installers are published on [GitHub Releases](https://github.com/AjaxZhan/muho/releases).\n\n## v1.1.7\n\n- Live multi-machine Node Tree, state-aware queued messaging, and Muho Bot orchestration.\n- Built-in Desktop LoopbackProxy with zero-exposure SSH tunnels and remote port forwarding.`;

  return {
    markdown: fallback,
    headings: extractHeadings(fallback),
  };
}
