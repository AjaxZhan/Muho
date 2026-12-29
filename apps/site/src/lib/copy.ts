import type { Locale } from '../types';

export interface SiteCopy {
  nav: {
    docs: string;
    architecture: string;
    changelog: string;
    search: string;
    download: string;
    switchLang: string;
    toggleTheme: string;
    openMenu: string;
    closeMenu: string;
  };
  hero: {
    headline: string;
    subtitle: string;
    downloadCta: string;
    githubCta: string;
    platformNote: string;
  };
  showcase: {
    tabs: {
      tree: string;
      messaging: string;
      bot: string;
      glossary: string;
      tunnel: string;
    };
    workbenchAlt: string;
    workbenchCaption: string;
    messaging: {
      nodeTitle: string;
      busyLabel: string;
      idleLabel: string;
      runningCommand: string;
      completedCommand: string;
      queueHeading: string;
      emptyQueue: string;
      coalescedHeading: string;
      flushButton: string;
      resetButton: string;
      addMsgButton: string;
      hint: string;
      queuedMessages: Array<{ from: string; time: string; text: string }>;
      extraMessage: { from: string; time: string; text: string };
    };
    bot: {
      channelTitle: string;
      userPrompt: string;
      botReply: string;
      traceToggle: string;
      traceLines: string[];
      attentionTitle: string;
      attentionActiveTitle: string;
      attentionActiveBody: string;
      attentionResolvedTitle: string;
      attentionResolvedBody: string;
      resolveButton: string;
      retriggerButton: string;
    };
    glossary: {
      terminalTitle: string;
      basketTitle: string;
      captureHint: string;
      explainButton: string;
      explainedBanner: string;
      terms: Array<{
        term: string;
        sourceLine: string;
        explanation: string;
        missionTieIn: string;
      }>;
    };
    tunnel: {
      clientLabel: string;
      serverLabel: string;
      gpuLabel: string;
      forwardTitle: string;
      activeLabel: string;
      stoppedLabel: string;
      toggleButtonOn: string;
      toggleButtonOff: string;
      sshLine: string;
      portLine: string;
      localUrl: string;
      remoteTarget: string;
    };
  };
  story: {
    heading: string;
    paragraphs: string[];
    bullets: string[];
    closing: string;
    treeCaption: string;
    treeFiles: Array<{
      path: string;
      depth: number;
      isDir?: boolean;
      summary: string;
      preview: string;
    }>;
  };
  capabilities: {
    heading: string;
    subtitle: string;
    items: Array<{
      title: string;
      body: string;
      detail: string;
    }>;
  };
  architecture: {
    heading: string;
    subtitle: string;
    diagramAlt: string;
    pillars: Array<{
      title: string;
      body: string;
    }>;
  };
  install: {
    heading: string;
    subtitle: string;
    tabs: {
      desktop: string;
      cli: string;
      source: string;
    };
    desktopDesc: string;
    desktopDownload: string;
    desktopMacLabel: string;
    desktopWindowsLabel: string;
    cliDesc: string;
    cliRemoteLabel: string;
    sourceDesc: string;
    mobileNote: string;
    copied: string;
    copy: string;
    supportedClisLabel: string;
    readDocsCta: string;
  };
  docs: {
    onThisPage: string;
    previous: string;
    next: string;
    editOnGithub: string;
    menuButton: string;
    closeDrawer: string;
    searchPlaceholder: string;
    searchEmpty: string;
    searchNoResults: string;
    searchHint: string;
    copyCode: string;
    copiedCode: string;
    alerts: {
      NOTE: string;
      TIP: string;
      IMPORTANT: string;
      WARNING: string;
      CAUTION: string;
    };
  };
  changelog: {
    title: string;
    subtitle: string;
    releasesLink: string;
  };
  footer: {
    tagline: string;
    license: string;
    docs: string;
    github: string;
    releases: string;
    contributing: string;
    security: string;
  };
}

const EN_COPY: SiteCopy = {
  nav: {
    docs: 'Docs',
    architecture: 'Architecture',
    changelog: 'Changelog',
    search: 'Search docs',
    download: 'Download',
    switchLang: '中文',
    toggleTheme: 'Toggle color theme',
    openMenu: 'Open navigation menu',
    closeMenu: 'Close navigation menu',
  },
  hero: {
    headline: 'Turn scattered coding agents across machines into one team.',
    subtitle:
      'Connect Claude Code, Codex, OpenCode, Kimi Code, and live shells across your laptop and GPU servers into one shared Mission.',
    downloadCta: 'Download Desktop',
    githubCta: 'View on GitHub',
    platformNote: 'macOS (Apple Silicon & Intel) · Linux · Windows x64 · CLI + Web (Mobile in early beta)',
  },
  showcase: {
    tabs: {
      tree: 'Node Tree',
      messaging: 'State-Aware Messaging',
      bot: 'Muho Bot & Live Attention',
      glossary: 'Terminal Glossary',
      tunnel: 'Remote & Port Forward',
    },
    workbenchAlt:
      'Muho Workbench displaying a multi-machine Node Tree across local, gpu1, and dev-box with live cross-node messages and activity panel.',
    workbenchCaption:
      'One Mission across local, gpu1, and dev-box running Claude Code, Codex, OpenCode, Kimi Code, and a live shell.',
    messaging: {
      nodeTitle: 'dev-box / verifier (Kimi Code)',
      busyLabel: 'Busy: tool call running',
      idleLabel: 'Idle: inbox delivered',
      runningCommand: '$ pytest tests/test_kv_cache.py -k "prefetch" --tb=short',
      completedCommand: '14 passed in 8.42s. Turn finished, coalesced <muho_inbox> injected safely.',
      queueHeading: 'Pending queue (held until turn ends)',
      emptyQueue: 'Queue flushed. Both messages arrived together as one <muho_inbox> block.',
      coalescedHeading: 'Delivered atomically as <muho_inbox count="2">',
      flushButton: 'Finish Turn & Flush Queue',
      resetButton: 'Replay Busy Turn',
      addMsgButton: 'Queue Another Note',
      hint: 'Click to complete the active tool call and watch queued messages coalesce without interrupting execution.',
      queuedMessages: [
        {
          from: '@gpu1/r3-latency',
          time: '14:22:09',
          text: 'Updated CUDA kernel benchmark in shared/bench-r3.json (p99 down 18%).',
        },
        {
          from: '@local/lead',
          time: '14:22:18',
          text: 'Re-run verification against commit 8c4a19f before updating the kanban card.',
        },
      ],
      extraMessage: {
        from: '@local/muho-bot',
        time: '14:22:24',
        text: 'Operator approved threshold 12.5ms. Report final diff to shared/report.md.',
      },
    },
    bot: {
      channelTitle: 'Muho Bot · Cross-Mission Router',
      userPrompt: 'Have @gpu1/r3-latency rerun the FP8 sweep and ping me only if p99 regresses.',
      botReply:
        'Dispatched to @gpu1/r3-latency (reused warm session). Routine progress updates stay muted via [SILENT_ACK]; only real blockers surface in Live Attention.',
      traceToggle: '2 silent turns filtered ([SILENT_ACK])',
      traceLines: [
        '14:31:04  @gpu1/r3-latency -> started fp8_sweep.py on cuda:0 [SILENT_ACK]',
        '14:33:19  @gpu1/r3-latency -> batch 3/4 written to shared/fp8-metrics.csv [SILENT_ACK]',
      ],
      attentionTitle: 'Live Attention',
      attentionActiveTitle: '@gpu1/r3-latency · CUDA OOM on batch_size=64',
      attentionActiveBody: 'Debounced 2.5s. Waiting for decision or auto-recovery when fallback batch=32 succeeds.',
      attentionResolvedTitle: 'All clear · 0 open blockers',
      attentionResolvedBody: 'Auto-resolved after @gpu1/r3-latency recovered on batch_size=32 (p99 = 11.4ms).',
      resolveButton: 'Simulate Auto-Recovery',
      retriggerButton: 'Trigger Blocker Again',
    },
    glossary: {
      terminalTitle: 'gpu1 / cuda-watch (Pure Terminal)',
      basketTitle: 'Glossary Basket -> shared/glossary.md',
      captureHint: 'Click any highlighted term in the terminal output to capture it with surrounding context.',
      explainButton: 'Batch-Explain in Mission Context',
      explainedBanner: 'Appended to shared/glossary.md so every agent and human shares the same vocabulary.',
      terms: [
        {
          term: 'PagedAttention',
          sourceLine: '[kv-engine] enabled PagedAttention block_size=16, utilization=96.2%',
          explanation: 'Stores KV cache in non-contiguous fixed-size memory blocks like OS virtual memory pages.',
          missionTieIn: 'Explains why gpu1 cut fragmentation when scaling concurrent decoding requests.',
        },
        {
          term: 'NCCL_P2P_DISABLE',
          sourceLine: '[env] warning: NCCL_P2P_DISABLE=1 detected, falling back to SHM ring',
          explanation: 'Forces NVIDIA Collective Communications Library to bypass direct GPU-to-GPU peer access.',
          missionTieIn: 'Likely cause of the 18% all-reduce regression observed on gpu1 multi-card runs.',
        },
        {
          term: 'CUDA Graph',
          sourceLine: '[decode] captured CUDA Graph for decode_step (replay overhead 14us)',
          explanation: 'Records a sequence of GPU kernels once and replays them as a single launch to cut CPU overhead.',
          missionTieIn: 'Keeps small-batch token decode latency predictable in the r3-latency benchmark.',
        },
      ],
    },
    tunnel: {
      clientLabel: 'MacBook Pro (Muho Desktop)',
      serverLabel: 'Mac Mini (Headless Server)',
      gpuLabel: 'gpu1 (Remote Execution Host)',
      forwardTitle: 'Raw TCP-over-WS Port Forward',
      activeLabel: 'Tunnel Active · Zero Public Ports',
      stoppedLabel: 'Tunnel Paused',
      toggleButtonOn: 'Stop Forward',
      toggleButtonOff: 'Forward Port 5173',
      sshLine: 'ssh -L 127.0.0.1:49210:127.0.0.1:3721 mac-mini-server',
      portLine: 'WS /ws/ports/tunnel -> gpu1:5173 mapped to http://127.0.0.1:5173',
      localUrl: 'http://127.0.0.1:5173',
      remoteTarget: 'gpu1 · 127.0.0.1:5173 (TensorBoard / Vite preview)',
    },
  },
  story: {
    heading: 'You have a good research idea, or an ambitious systems project, yet the work never lives on one machine.',
    paragraphs: [
      'Your notes and draft live on your laptop in Claude Code. Experiments run on a remote GPU box in Codex, OpenCode, and a shell tailing CUDA logs. Verification runs on a dev server in Kimi Code. Terminal multiplexers keep panes alive, and single-machine orchestrators handle one repo to one PR, yet your agent context stays shattered across machines.',
      'Muho adds the missing context layer. Built natively on Herdr Core (hc-core) and the coding CLIs you already pay for, with zero vendor lock-in and zero rewritten agent loops, it unites every node into one Mission that shares one brain.',
    ],
    bullets: [
      'Every new or resumed agent wakes up with the same mission brief, knowledge pointers, and team rules instead of starting blind.',
      'Remote results land directly in shared/ and structured kanban cards instead of getting trapped in scrollback buffers.',
    ],
    closing: 'Inspect the Mission directory that keeps every machine aligned without FUSE mounts:',
    treeCaption: 'Click a file to inspect how Mission context travels cleanly across machines.',
    treeFiles: [
      {
        path: '.muho/missions/kv-cache/',
        depth: 0,
        isDir: true,
        summary: 'Mission control root on Muho Server',
        preview: '# Mission root synced on demand via muho context\n# Zero FUSE mounts, zero CODEX_HOME overrides.',
      },
      {
        path: 'mission.yaml',
        depth: 1,
        summary: 'Declarative node tree, machines, and knowledge pointers',
        preview:
          'id: kv-cache\nname: KV Cache Prefetch Study\nknowledge:\n  - ~/notes/kv-paper-outline.md\nnodes:\n  lead: { machine: local, client: claude }\n  r3-latency: { parent: lead, machine: gpu1, client: codex }\n  verifier: { parent: lead, machine: dev-box, client: kimi }',
      },
      {
        path: 'AGENTS.md',
        depth: 1,
        summary: 'Shared team rules injected across every CLI',
        preview:
          '# Mission Rules\n1. Start every session with `muho context`.\n2. Write experiment tables to `shared/metrics/`.\n3. Update your kanban card before handing off to verifier.',
      },
      {
        path: 'shared/kanban/cards/',
        depth: 1,
        isDir: true,
        summary: '1-card-1-file DAG task board with optimistic locks',
        preview:
          'id: card-042\ntitle: Verify FP8 prefetch kernel\nstatus: in_review\nrevision: 4\ndepends_on: [card-039]\nassignee: verifier\nartifact: shared/bench-r3.json',
      },
      {
        path: 'shared/glossary.md',
        depth: 1,
        summary: 'Domain terms captured live from agent terminals',
        preview:
          '## PagedAttention\nNon-contiguous KV block allocation used by the inference worker on gpu1.\n\n## NCCL_P2P_DISABLE\nBypass flag investigated during multi-GPU all-reduce profiling.',
      },
      {
        path: 'sessions/',
        depth: 1,
        isDir: true,
        summary: 'Readable session mirrors for cross-node recall',
        preview:
          '$ muho session read r3-latency --tail 30\n# Pulls recent turns from gpu1 without SSHing in\n# or polluting your active prompt prefix cache.',
      },
    ],
  },
  capabilities: {
    heading: 'Built for real multi-machine agent work',
    subtitle: 'Six foundational capabilities that keep coding CLIs coordinated without hiding the underlying terminals.',
    items: [
      {
        title: 'One Mission, One Shared Context',
        body: 'Carry project background, reference pointers, team rules (AGENTS.md), a shared/ exchange directory, a DAG task board, and readable session mirrors so every new or resumed agent wakes up aligned.',
        detail: 'Zero FUSE mounts · Zero repeated briefings',
      },
      {
        title: 'Mix Any CLI Across Any Machine',
        body: 'Combine Claude Code, Codex, OpenCode, Kimi Code, Antigravity (agy), Pi, Oh My Pi (omp), MiniMax Code (mcode), and Pure Terminals across laptops, Mac Minis, and SSH GPU servers with isolated Git Worktrees per node.',
        detail: 'Auto-pushed POSIX Thin Client · Skill sync',
      },
      {
        title: 'Live Node Tree & Safe Reconcile',
        body: 'Follow parent-child delegations, cross-machine message flows, worktrees, and inline diffs across Hierarchy, Constellation, and Flight Deck views. Declarative Reconcile previews changes before applying.',
        detail: '--dry-run preview · Zero silent kills · Adopt live panes',
      },
      {
        title: 'Messaging That Never Interrupts Work',
        body: 'Routine cross-machine messages queue and coalesce into a single <muho_inbox> block while a node is busy, protecting active tool calls. Full audit logs, pre-delivery recall, urgent Steer, and ask-human escalations.',
        detail: 'State-aware coalescing · Audit trail',
      },
      {
        title: 'Central Muho Bot + Direct PTY',
        body: 'Delegate across Missions in plain language from the sidebar or Feishu private chat. Muho Bot routes to the right node, mutes noise with [SILENT_ACK], and keeps live PTY terminals one click away.',
        detail: 'Auto-resolving Live Attention · Feishu ready',
      },
      {
        title: 'Learn Terms Right From the Terminal',
        body: 'Spot an unfamiliar CUDA flag, paper acronym, or protocol term in live output? Capture it with terminal context into your Glossary Basket, batch-explain in read-only mode, and grow shared/glossary.md.',
        detail: 'Context-aware explanations · Human + Agent shared',
      },
    ],
  },
  architecture: {
    heading: 'Architecture & Engineering Craft',
    subtitle: 'Strict three-layer separation between pure clients, Muho Server, and execution machines.',
    diagramAlt:
      'Architecture diagram showing Desktop, Web, Mobile, CLI, and Feishu connecting to Muho Server, which orchestrates Herdr Core across local, gpu1, and dev-box.',
    pillars: [
      {
        title: 'Strict 3-Layer Acyclic Stack',
        body: 'Pure clients (Desktop, Web, Mobile, CLI, Feishu) hold zero business state. Desktop isolates every Server behind a per-window LoopbackProxy, connects via zero-exposure ssh -L tunnels or revocable muho-pair:// tokens, and forwards remote ports via raw TCP-over-WS.',
      },
      {
        title: 'Zero-Invasion Runtime',
        body: 'Zero ACP wrappers, zero FUSE mounts, and zero CODEX_HOME overrides. Downstream PTYs run natively on Herdr Core over Framed JSON-RPC + CREDIT flow control; upstream callbacks use a zero-dependency POSIX Thin Client negotiating Direct, SSH -R, or hc-relay with scoped node tokens.',
      },
      {
        title: 'Prefix-Cache-Safe Bot & Zero-Zombie Alerts',
        body: 'Muho Bot rotates long threads cleanly into MEMORY.md without mutating active prefixes to preserve prompt cache hits, recalls worker history on demand by ID, and debounces (2.5s) then auto-resolves transient alerts upon recovery.',
      },
      {
        title: '1-Card-1-File DAG Kanban & Review Gate',
        body: 'Cards persist as standalone cards/*.yaml files with optimistic revision locks to eliminate concurrent agent write conflicts, enforce depends_on cycle detection, and require independent review before automatic dispatch.',
      },
    ],
  },
  install: {
    heading: 'Start your first Mission in minutes',
    subtitle:
      'Install Herdr Core (hc) on the host running Muho Server, then launch Desktop or the standalone CLI + Web bundle.',
    tabs: {
      desktop: 'Desktop (Recommended)',
      cli: 'CLI + Server',
      source: 'From Source',
    },
    desktopDesc:
      'Bundles a local Muho Server and connects to always-on remote Servers. Available for macOS (Apple Silicon & Intel DMG), Linux (x64 AppImage & DEB), and Windows (x64 setup.exe).',
    desktopDownload: 'Download Latest Release',
    desktopMacLabel: 'macOS · Install and launch from Terminal',
    desktopWindowsLabel: 'Windows x64 · Install Git for Windows with Git Bash, then run in PowerShell to install and launch Muho.',
    cliDesc:
      'Install the verified release binary and web interface on macOS or Linux (x64 / arm64), then launch Muho Server and create your first Mission:',
    cliRemoteLabel: 'Attach a remote SSH GPU or dev server:',
    sourceDesc:
      'Explore the interactive multi-machine demo Mission locally with Bun, or run the server directly from source:',
    mobileNote:
      'Muho Desktop (or CLI + Web) is recommended for daily work. The mobile companion app (apps/mobile) is currently in early beta.',
    copied: 'Copied',
    copy: 'Copy',
    supportedClisLabel: 'Supported CLIs: Codex · Claude Code · OpenCode · Kimi Code · Antigravity (agy) · Pi · Oh My Pi (omp) · MiniMax Code (mcode) · Pure Terminals',
    readDocsCta: 'Read the Quickstart Guide',
  },
  docs: {
    onThisPage: 'On this page',
    previous: 'Previous',
    next: 'Next',
    editOnGithub: 'Edit this page on GitHub',
    menuButton: 'Documentation menu',
    closeDrawer: 'Close documentation menu',
    searchPlaceholder: 'Search documentation, commands, or concepts...',
    searchEmpty: 'Type to search across all guide pages and section headings.',
    searchNoResults: 'No matching documentation pages found.',
    searchHint: 'Use ↑ ↓ to navigate, Enter to open, Esc to close',
    copyCode: 'Copy',
    copiedCode: 'Copied',
    alerts: {
      NOTE: 'Note',
      TIP: 'Tip',
      IMPORTANT: 'Important',
      WARNING: 'Warning',
      CAUTION: 'Caution',
    },
  },
  changelog: {
    title: 'Changelog',
    subtitle: 'Release history and engineering milestones for Muho.',
    releasesLink: 'View releases & downloads on GitHub',
  },
  footer: {
    tagline: 'Turn scattered coding agents across machines into one team.',
    license: 'MIT License',
    docs: 'Docs',
    github: 'GitHub',
    releases: 'Releases',
    contributing: 'Contributing',
    security: 'Security',
  },
};

const ZH_COPY: SiteCopy = {
  nav: {
    docs: '文档',
    architecture: '架构',
    changelog: '更新日志',
    search: '搜索文档',
    download: '下载',
    switchLang: 'EN',
    toggleTheme: '切换明暗主题',
    openMenu: '打开导航菜单',
    closeMenu: '关闭导航菜单',
  },
  hero: {
    headline: '把散落在多台机器上的编程 Agent，真正连成一个团队。',
    subtitle:
      '把本机 Claude Code、远端 GPU 上的 Codex / OpenCode 与纯终端收拢到同一个 Mission，共享统一上下文。',
    downloadCta: '下载桌面版',
    githubCta: 'GitHub 仓库',
    platformNote: 'macOS (Apple Silicon & Intel) · Linux · Windows x64 · CLI + Web（移动端处于早期 Beta）',
  },
  showcase: {
    tabs: {
      tree: '节点树',
      messaging: '状态感知通信',
      bot: '总控 Bot 与活体待办',
      glossary: '终端术语速学',
      tunnel: '跨机隧道与端口转发',
    },
    workbenchAlt:
      'Muho 工作台展示跨越 local、gpu1 和 dev-box 三台机器的实时节点树，同时运行 Claude Code、Codex、OpenCode、Kimi Code 与纯终端，并带有跨机消息流。',
    workbenchCaption:
      '一个 Mission 横跨 local、gpu1 与 dev-box，同时协同 Claude Code、Codex、OpenCode、Kimi Code 与纯终端。',
    messaging: {
      nodeTitle: 'dev-box / verifier（Kimi Code）',
      busyLabel: '忙碌：正在执行工具调用',
      idleLabel: '空闲：收件箱已安全送达',
      runningCommand: '$ pytest tests/test_kv_cache.py -k "prefetch" --tb=short',
      completedCommand: '14 passed in 8.42s。当前回合结束，已将排队消息合并为 <muho_inbox> 安全注入。',
      queueHeading: '等待队列（目标忙碌时自动暂存）',
      emptyQueue: '队列已清空，2 条消息合并为单个 <muho_inbox> 完整送达，未打断工具执行。',
      coalescedHeading: '回合结束后原子送达 <muho_inbox count="2">',
      flushButton: '结束当前回合并投递队列',
      resetButton: '重放忙碌状态',
      addMsgButton: '再追加一条消息',
      hint: '点击按钮模拟工具调用完成，观察暂存消息如何在不打断执行的前提下自动合并送达。',
      queuedMessages: [
        {
          from: '@gpu1/r3-latency',
          time: '14:22:09',
          text: 'CUDA Kernel 压测结果已写入 shared/bench-r3.json（p99 下降 18%）。',
        },
        {
          from: '@local/lead',
          time: '14:22:18',
          text: '请基于 commit 8c4a19f 重新核验，通过后更新对应看板卡片。',
        },
      ],
      extraMessage: {
        from: '@local/muho-bot',
        time: '14:22:24',
        text: '操作员已确认 12.5ms 阈值，最终结论汇总至 shared/report.md。',
      },
    },
    bot: {
      channelTitle: 'Muho Bot · 跨 Mission 总控',
      userPrompt: '让 @gpu1/r3-latency 重跑一遍 FP8 扫描，只有 p99 回退时才提醒我。',
      botReply:
        '已派发给 @gpu1/r3-latency（复用热会话）。常规进展通过 [SILENT_ACK] 静默折叠，仅真正阻塞项进入活体待办。',
      traceToggle: '已静默过滤 2 条中间回报（[SILENT_ACK]）',
      traceLines: [
        '14:31:04  @gpu1/r3-latency -> 已在 cuda:0 启动 fp8_sweep.py [SILENT_ACK]',
        '14:33:19  @gpu1/r3-latency -> batch 3/4 指标已写入 shared/fp8-metrics.csv [SILENT_ACK]',
      ],
      attentionTitle: '活体待办（Live Attention）',
      attentionActiveTitle: '@gpu1/r3-latency · batch_size=64 触发 CUDA OOM',
      attentionActiveBody: '已防抖 2.5s。等待拍板，或在回退至 batch=32 恢复后自动消解。',
      attentionResolvedTitle: '当前无阻塞 · 0 条待处理异常',
      attentionResolvedBody: '@gpu1/r3-latency 自动回退至 batch_size=32 并恢复运行（p99 = 11.4ms），告警已自动消解。',
      resolveButton: '模拟恢复并自动消解',
      retriggerButton: '再次触发异常演示',
    },
    glossary: {
      terminalTitle: 'gpu1 / cuda-watch（纯终端）',
      basketTitle: '术语待学篮 -> shared/glossary.md',
      captureHint: '点击终端日志中的高亮术语，连带上下文收入待学篮。',
      explainButton: '结合 Mission 上下文批量解释',
      explainedBanner: '已沉淀至 shared/glossary.md，人机共享同一套领域词表。',
      terms: [
        {
          term: 'PagedAttention',
          sourceLine: '[kv-engine] enabled PagedAttention block_size=16, utilization=96.2%',
          explanation: '借鉴操作系统分页机制，将 KV Cache 切分为非连续固定块以消除显存碎片。',
          missionTieIn: '解释了 gpu1 提高并发解码批次时显存利用率飙升至 96% 的原因。',
        },
        {
          term: 'NCCL_P2P_DISABLE',
          sourceLine: '[env] warning: NCCL_P2P_DISABLE=1 detected, falling back to SHM ring',
          explanation: '强制 NCCL 禁用 GPU 间直接点对点通信，退回共享内存通道。',
          missionTieIn: '极可能是 gpu1 多卡 All-Reduce 延迟回退 18% 的直接诱因。',
        },
        {
          term: 'CUDA Graph',
          sourceLine: '[decode] captured CUDA Graph for decode_step (replay overhead 14us)',
          explanation: '将一连串 GPU Kernel 录制为静态计算图单次重放，大幅压缩 CPU 调度开销。',
          missionTieIn: '让 r3-latency 基准在小批次解码阶段保持稳定尾延迟。',
        },
      ],
    },
    tunnel: {
      clientLabel: 'MacBook Pro（Muho Desktop）',
      serverLabel: 'Mac Mini（常驻 Muho Server）',
      gpuLabel: 'gpu1（远端执行机）',
      forwardTitle: 'Raw TCP-over-WS 端口转发',
      activeLabel: '隧道已连通 · 零公网端口暴露',
      stoppedLabel: '端口转发已暂停',
      toggleButtonOn: '停止转发',
      toggleButtonOff: '转发远端 5173 端口',
      sshLine: 'ssh -L 127.0.0.1:49210:127.0.0.1:3721 mac-mini-server',
      portLine: 'WS /ws/ports/tunnel -> gpu1:5173 已映射至 http://127.0.0.1:5173',
      localUrl: 'http://127.0.0.1:5173',
      remoteTarget: 'gpu1 · 127.0.0.1:5173（TensorBoard / Vite 预览）',
    },
  },
  story: {
    heading: '你有一个很棒的科研想法，或一个复杂的系统工程，但工作从来不会只发生在一台机器上。',
    paragraphs: [
      '笔记和论文在笔记本里（Claude Code），实验跑在远端 GPU 服务器上（Codex、OpenCode 与盯日志的纯终端），核验跑在另一台研发机上（Kimi Code）。终端复用器能让窗口活在后台，单机编排工具擅长「1 仓库到 1 PR」，但 Agent 的上下文在机器之间依然是割裂的。',
      'Muho 补上的正是这层统一上下文。它原生构建在 Herdr Core（hc-core）与你已在使用的编程 CLI 之上，零锁定、不魔改 Agent Loop，把分散在多台机器上的节点聚合成共享同一个大脑的同一个 Mission。',
    ],
    bullets: [
      '每次新起或恢复会话，Agent 醒来即掌握完整背景、参考资料指针与团队规范，不再反复复述。',
      '远端实验结果直接沉淀到 shared/ 与结构化看板卡片，不再淹没在几十个 SSH 标签页里。',
    ],
    closing: '浏览一个真实 Mission 的核心目录结构（无需任何 FUSE 挂载）：',
    treeCaption: '点击任意目录或文件，预览 Mission 上下文如何在多台机器间保持对齐。',
    treeFiles: [
      {
        path: '.muho/missions/kv-cache/',
        depth: 0,
        isDir: true,
        summary: '位于 Muho Server 的 Mission 控制根目录',
        preview: '# 各节点通过 muho context 按需拉取，零 FUSE 挂载、绝不覆盖 CODEX_HOME。',
      },
      {
        path: 'mission.yaml',
        depth: 1,
        summary: '声明式节点树、执行机绑定与知识路径',
        preview:
          'id: kv-cache\nname: KV Cache 预取实验\nknowledge:\n  - ~/notes/kv-paper-outline.md\nnodes:\n  lead: { machine: local, client: claude }\n  r3-latency: { parent: lead, machine: gpu1, client: codex }\n  verifier: { parent: lead, machine: dev-box, client: kimi }',
      },
      {
        path: 'AGENTS.md',
        depth: 1,
        summary: '注入所有编程 CLI 的统一团队规范',
        preview:
          '# Mission 规范\n1. 开工先运行 `muho context` 读取全局状态。\n2. 实验结果写入 `shared/metrics/`。\n3. 交接给 verifier 前先更新对应看板卡片。',
      },
      {
        path: 'shared/kanban/cards/',
        depth: 1,
        isDir: true,
        summary: '单卡单文件 DAG 看板，乐观锁防并发冲突',
        preview:
          'id: card-042\ntitle: 核验 FP8 预取内核\nstatus: in_review\nrevision: 4\ndepends_on: [card-039]\nassignee: verifier\nartifact: shared/bench-r3.json',
      },
      {
        path: 'shared/glossary.md',
        depth: 1,
        summary: '从实时终端沉淀的团队共享术语词表',
        preview:
          '## PagedAttention\ngpu1 推理节点采用的分页式 KV Cache 显存管理方案。\n\n## NCCL_P2P_DISABLE\n排查多卡 All-Reduce 性能回退时定位到的环境变量。',
      },
      {
        path: 'sessions/',
        depth: 1,
        isDir: true,
        summary: '跨机可读会话镜像，按需召回上下文',
        preview:
          '$ muho session read r3-latency --tail 30\n# 无需切入 SSH 即可读取远端最近执行记录，\n# 同时保持当前 Agent 的 Prefix Cache 完整命中。',
      },
    ],
  },
  capabilities: {
    heading: '为真实的多机 Agent 协作而设计',
    subtitle: '六大核心能力，让不同机器与编程 CLI 默契配合，同时始终保留对真实终端的直控权。',
    items: [
      {
        title: '一个 Mission，共享同一份上下文',
        body: '统一承载项目背景、参考资料指针、团队规范（AGENTS.md）、跨机共享目录（shared/）、DAG 看板与可读会话镜像，让每个新起或恢复的 Agent 醒来即对齐。',
        detail: '零 FUSE 挂载 · 告别反复复述背景',
      },
      {
        title: '跨机器、跨 CLI 自由混编',
        body: '自由组合 Claude Code、Codex、OpenCode、Kimi Code、Antigravity（agy）、Pi、Oh My Pi（omp）、MiniMax Code（mcode）与纯终端，横跨笔记本、Mac Mini 与远端 SSH GPU 服务器，按节点隔离 Git Worktree。',
        detail: '自动推送 POSIX 薄客户端 · Skill 同步',
      },
      {
        title: '可视化实时节点树 & 非破坏性 Reconcile',
        body: '在结构图、星图、甲板视图中一眼看清父子派生、跨机通信流与代码 Diff。声明式 Reconcile 先 --dry-run 预览再应用，绝不静默误杀。',
        detail: '--dry-run 预览 · 断网自愈 · 一键收编已有终端',
      },
      {
        title: '绝不打断执行的节点通信',
        body: '目标忙碌时，常规跨机消息自动排队并在回合结束合并为单个 <muho_inbox> 送达，绝不劫持工具调用；全程审计、未送达可撤回，并支持紧急 Steer 与人工请示。',
        detail: '状态感知合并投递 · 全程可审计',
      },
      {
        title: '中心总控 Muho Bot + 任意节点直控',
        body: '在侧边栏或飞书私聊中一句话跨 Mission 派活。自动选人或复用节点、用 [SILENT_ACK] 过滤噪音，只把真正阻塞项送入活体待办，且任意 PTY 终端永远一键直达。',
        detail: '故障恢复自动消解 · 飞书私聊直连',
      },
      {
        title: '在终端里顺手学会陌生术语',
        body: '看 Agent 跑实验或查日志遇到陌生参数或论文术语？连带终端上下文一键收入待学篮，结合当前 Mission 只读批量解释，沉淀为人机共享的 shared/glossary.md。',
        detail: '结合 Mission 语境解释 · 人机共用词表',
      },
    ],
  },
  architecture: {
    heading: '系统架构与底层工程巧思',
    subtitle: '严格无环三层架构：纯客户端、Muho Server 与执行机职责彻底解耦。',
    diagramAlt:
      '系统架构图：桌面端、Web、移动端、CLI 和飞书连接到 Muho Server，后者通过 Herdr Core 在 local、gpu1 和 dev-box 上托管 Agent 与终端。',
    pillars: [
      {
        title: '严格无环三层架构',
        body: '客户端（Desktop、Web、移动端、CLI、飞书）不保存业务真值。桌面端为每个 Server 提供独立 LoopbackProxy 安全门禁，支持零公网暴露的 ssh -L 隧道或可吊销 muho-pair:// 令牌，并通过 Raw TCP-over-WS 转发远端开发端口。',
      },
      {
        title: '零侵入执行底座',
        body: '零 ACP 封装、零 FUSE 挂载、绝不覆盖 CODEX_HOME。下行通过 Herdr Core 的 Framed JSON-RPC + CREDIT 流控直驱各 CLI 原生订阅；上行自动推送零依赖 POSIX 薄客户端，自适应协商 Direct / SSH -R / hc-relay。',
      },
      {
        title: '保缓存 SuperAgent 与零幽灵告警',
        body: 'Muho Bot 达阈值时将长对话增量沉淀至 MEMORY.md 并无感轮转，单周期绝不篡改前缀以保护大模型 Prefix Cache；细节按 ID 链式召回，运行时异常经 2.5s 防抖并在恢复瞬间自动消解。',
      },
      {
        title: '单卡单文件 DAG 看板 & 独立审核门禁',
        body: '每张任务卡以独立 cards/*.yaml + 乐观版本锁落盘，消除多 Agent 并发写冲突；内置 depends_on 环检测，并在自动调度前强制通过独立审核，防止草稿抢跑。',
      },
    ],
  },
  install: {
    heading: '几分钟跑通你的第一个 Mission',
    subtitle: '先在运行 Muho Server 的机器上安装 Herdr Core（hc），再选择桌面版或 CLI + Web 启动。',
    tabs: {
      desktop: '桌面版（推荐）',
      cli: 'CLI + Server',
      source: '从源码运行',
    },
    desktopDesc:
      '内置本机 Muho Server，也可连接任意常开远端 Server。提供 macOS（Apple Silicon & Intel DMG）、Linux（x64 AppImage & DEB）和 Windows（x64 setup.exe）安装包。',
    desktopDownload: '下载最新桌面版',
    desktopMacLabel: 'macOS · 在终端中一键安装并启动',
    desktopWindowsLabel: 'Windows x64 · 先安装 Git for Windows（含 Git Bash），再在 PowerShell 中一键安装并启动。',
    cliDesc:
      '在 macOS 或 Linux（x64 / arm64）主机上安装经过校验的 CLI 与 Web 界面，启动服务并创建第一个 Mission：',
    cliRemoteLabel: '接入一台远端 SSH GPU 或研发服务器：',
    sourceDesc: '安装 Bun 后即可在浏览器体验多机演示 Mission，或直接从源码启动本地 Server：',
    mobileNote: '日常使用推荐 Muho 桌面版（或 CLI + Web 界面）。移动端 App（apps/mobile）目前仍处于早期 Beta 阶段。',
    copied: '已复制',
    copy: '复制',
    supportedClisLabel: '支持的 CLI：Codex · Claude Code · OpenCode · Kimi Code · Antigravity (agy) · Pi · Oh My Pi (omp) · MiniMax Code (mcode) · 纯终端',
    readDocsCta: '阅读 5 分钟快速开始',
  },
  docs: {
    onThisPage: '本页目录',
    previous: '上一篇',
    next: '下一篇',
    editOnGithub: '在 GitHub 上编辑此页',
    menuButton: '文档目录',
    closeDrawer: '关闭文档目录',
    searchPlaceholder: '搜索文档章节、命令或概念…',
    searchEmpty: '输入关键词，即时检索所有中文文档与小节标题。',
    searchNoResults: '没有找到匹配的文档内容。',
    searchHint: '↑ ↓ 选择，Enter 打开，Esc 关闭',
    copyCode: '复制',
    copiedCode: '已复制',
    alerts: {
      NOTE: '说明',
      TIP: '提示',
      IMPORTANT: '重要',
      WARNING: '注意',
      CAUTION: '警告',
    },
  },
  changelog: {
    title: '更新日志',
    subtitle: 'Muho 的版本演进与核心工程里程碑。',
    releasesLink: '前往 GitHub Releases 查看全部安装包',
  },
  footer: {
    tagline: '把散落在多台机器上的编程 Agent，真正连成一个团队。',
    license: 'MIT 开源协议',
    docs: '文档',
    github: 'GitHub',
    releases: '发布版本',
    contributing: '参与贡献',
    security: '安全说明',
  },
};

export function getCopy(locale: Locale): SiteCopy {
  return locale === 'zh-CN' ? ZH_COPY : EN_COPY;
}
