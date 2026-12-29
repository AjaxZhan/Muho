import { tr } from '../i18n';
import React from 'react';
import { GitBranch, Globe, Terminal } from 'lucide-react';
import { resolveWebHarnessAlias } from '../config/harnesses';
import { MuhoNode } from '../types/muho';

interface NodeAppIconProps {
  node: Pick<MuhoNode, 'agent' | 'runningApp'>;
  className?: string;
}

function resolveAppKey(node: Pick<MuhoNode, 'agent' | 'runningApp'>): string | null {
  const raw = (node.runningApp || node.agent?.client || '').trim().toLowerCase();
  if (!raw) return null;
  const harness = resolveWebHarnessAlias(raw);
  if (harness) return harness;
  if (raw === 'bunx') return 'bun';
  if (
    raw === 'nodejs' ||
    raw === 'npm' ||
    raw === 'pnpm' ||
    raw === 'yarn' ||
    raw === 'tsx' ||
    raw === 'vite' ||
    raw === 'next'
  ) {
    return 'node';
  }
  if (
    raw === 'python3' ||
    raw === 'python2' ||
    raw === 'uv' ||
    raw === 'pip' ||
    raw === 'pytest' ||
    raw === 'ipython' ||
    raw === 'jupyter'
  ) {
    return 'python';
  }
  if (raw === 'rust' || raw === 'rustc') return 'cargo';
  if (raw === 'podman' || raw === 'docker-compose') return 'docker';
  if (raw === 'lazygit' || raw === 'gh') return 'git';
  if (raw === 'neovim' || raw === 'vim' || raw === 'vi' || raw === 'nano') return 'nvim';
  if (raw === 'mosh') return 'ssh';
  return raw;
}

export const NodeAppIcon: React.FC<NodeAppIconProps> = ({ node, className = 'h-3.5 w-3.5' }) => {
  const rawName = node.runningApp || node.agent?.client || null;
  const app = resolveAppKey(node);
  const title = rawName ? tr('应用: {0}', rawName) : 'Terminal';

  switch (app) {
    case 'agy':
      return (
        <span title={title} className="inline-flex shrink-0 items-center justify-center">
          <svg
            viewBox="0 0 16 16"
            fill="none"
            className={`${className} text-blue-500 dark:text-blue-400`}
            aria-hidden="true"
          >
            <path
              d="M3.2 13.2C4.5 9.2 6.3 3.2 8 3.2C9.7 3.2 11.5 9.2 12.8 13.2"
              stroke="currentColor"
              strokeWidth="2.1"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            <path
              d="M5.2 10.6C6.4 9.7 9.6 9.7 10.8 10.6"
              stroke="currentColor"
              strokeWidth="1.6"
              strokeLinecap="round"
            />
          </svg>
        </span>
      );

    case 'codex':
      return (
        <span title={title} className="inline-flex shrink-0 items-center justify-center">
          <svg
            viewBox="0 0 16 16"
            fill="none"
            className={`${className} text-emerald-600 dark:text-emerald-400`}
            aria-hidden="true"
          >
            <path
              d="M8 1.8L13.1 4.75V10.65L8 13.6L2.9 10.65V4.75L8 1.8Z"
              stroke="currentColor"
              strokeWidth="1.45"
              strokeLinejoin="round"
            />
            <circle cx="8" cy="7.7" r="2.1" stroke="currentColor" strokeWidth="1.45" />
          </svg>
        </span>
      );

    case 'claude':
      return (
        <span title={title} className="inline-flex shrink-0 items-center justify-center">
          <svg
            viewBox="0 0 16 16"
            fill="none"
            className={`${className} text-[#D97757] dark:text-[#E89172]`}
            aria-hidden="true"
          >
            <path
              d="M8 1.8V14.2M1.8 8H14.2M3.6 3.6L12.4 12.4M12.4 3.6L3.6 12.4"
              stroke="currentColor"
              strokeWidth="1.7"
              strokeLinecap="round"
            />
          </svg>
        </span>
      );

    case 'pi':
      return (
        <span title={title} className="inline-flex shrink-0 items-center justify-center">
          <svg
            viewBox="0 0 16 16"
            fill="none"
            className={`${className} text-violet-600 dark:text-violet-400`}
            aria-hidden="true"
          >
            <path
              d="M2.8 4.6H13.2M5.6 4.6V12.6M10.4 4.6V11.2C10.4 12 10.9 12.6 11.8 12.6H12.6"
              stroke="currentColor"
              strokeWidth="1.65"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </span>
      );

    case 'omp':
      return (
        <span title={title} className="inline-flex shrink-0 items-center justify-center">
          <svg
            viewBox="0 0 16 16"
            fill="none"
            className={`${className} text-teal-600 dark:text-teal-400`}
            aria-hidden="true"
          >
            <circle cx="8" cy="8" r="6" stroke="currentColor" strokeWidth="1.4" />
            <path
              d="M4.8 5.8H11.2M6.4 5.8V10.8M9.6 5.8V10C9.6 10.5 10 10.8 10.6 10.8"
              stroke="currentColor"
              strokeWidth="1.45"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </span>
      );

    case 'mcode':
      return (
        <span title={title} className="inline-flex shrink-0 items-center justify-center">
          <svg
            viewBox="0 0 16 16"
            fill="none"
            className={`${className} text-fuchsia-600 dark:text-fuchsia-400`}
            aria-hidden="true"
          >
            <path
              d="M2.6 12.6V4.2L6.2 8.4L8 6.1L9.8 8.4L13.4 4.2V12.6"
              stroke="currentColor"
              strokeWidth="1.65"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </span>
      );

    case 'opencode':
      return (
        <span title={title} className="inline-flex shrink-0 items-center justify-center">
          <svg
            viewBox="0 0 16 16"
            fill="none"
            className={`${className} text-sky-600 dark:text-sky-400`}
            aria-hidden="true"
          >
            <rect
              x="2.2"
              y="2.5"
              width="11.6"
              height="11"
              rx="2.2"
              stroke="currentColor"
              strokeWidth="1.45"
            />
            <path
              d="M5.6 6.2L7.5 8L5.6 9.8M8.8 9.8H10.8"
              stroke="currentColor"
              strokeWidth="1.45"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </span>
      );

    case 'kimi':
      return (
        <span title={title} className="inline-flex shrink-0 items-center justify-center">
          <svg
            viewBox="0 0 16 16"
            fill="none"
            className={`${className} text-indigo-600 dark:text-indigo-400`}
            aria-hidden="true"
          >
            <path
              d="M4.2 3V13M11.6 3.2L5.2 8L11.8 12.8"
              stroke="currentColor"
              strokeWidth="1.75"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            <circle cx="12.2" cy="3.6" r="1.1" fill="currentColor" />
          </svg>
        </span>
      );

    case 'bun':
      return (
        <span title={title} className="inline-flex shrink-0 items-center justify-center">
          <svg
            viewBox="0 0 16 16"
            fill="none"
            className={className}
            aria-hidden="true"
          >
            <path
              d="M8 2.6C4.6 2.6 2 5.1 2 8.4C2 11.4 4.5 13.4 8 13.4C11.5 13.4 14 11.4 14 8.4C14 5.1 11.4 2.6 8 2.6Z"
              className="fill-amber-200 stroke-amber-700 dark:fill-amber-300/90 dark:stroke-amber-400"
              strokeWidth="1.2"
            />
            <circle cx="5.9" cy="8.1" r="0.85" className="fill-stone-800" />
            <circle cx="10.1" cy="8.1" r="0.85" className="fill-stone-800" />
            <path
              d="M7 9.6C7.4 10.1 8.6 10.1 9 9.6"
              className="stroke-rose-500"
              strokeWidth="1.1"
              strokeLinecap="round"
            />
          </svg>
        </span>
      );

    case 'node':
      return (
        <span title={title} className="inline-flex shrink-0 items-center justify-center">
          <svg
            viewBox="0 0 16 16"
            fill="none"
            className={`${className} text-emerald-600 dark:text-emerald-400`}
            aria-hidden="true"
          >
            <path
              d="M8 1.8L13.2 4.8V11.2L8 14.2L2.8 11.2V4.8L8 1.8Z"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinejoin="round"
            />
            <path
              d="M6.2 10V6L9.8 10V6"
              stroke="currentColor"
              strokeWidth="1.35"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </span>
      );

    case 'deno':
      return (
        <span title={title} className="inline-flex shrink-0 items-center justify-center">
          <svg
            viewBox="0 0 16 16"
            fill="none"
            className={`${className} text-slate-700 dark:text-slate-200`}
            aria-hidden="true"
          >
            <circle cx="8" cy="8" r="5.8" stroke="currentColor" strokeWidth="1.5" />
            <path
              d="M6 12.2V8.8C6 7.4 7.1 6.3 8.5 6.3H10.5C11.1 6.3 11.5 6.8 11.5 7.4C11.5 8 11 8.5 10.4 8.5H9.2V12.2"
              stroke="currentColor"
              strokeWidth="1.35"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </span>
      );

    case 'python':
      return (
        <span title={title} className="inline-flex shrink-0 items-center justify-center">
          <svg
            viewBox="0 0 16 16"
            fill="none"
            className={className}
            aria-hidden="true"
          >
            <path
              d="M7.9 2.2C5.6 2.2 5.7 3.2 5.7 3.2V4.6H8.1V5.1H4.4C4.4 5.1 2.4 4.9 2.4 7.8C2.4 10.6 4.1 10.5 4.1 10.5H5.2V9.1C5.2 9.1 5.1 7.4 6.8 7.4H9.5C9.5 7.4 11 7.4 11 5.9V3.5C11 3.5 11.2 2.2 7.9 2.2Z"
              className="fill-sky-600 dark:fill-sky-400"
            />
            <path
              d="M8.1 13.8C10.4 13.8 10.3 12.8 10.3 12.8V11.4H7.9V10.9H11.6C11.6 10.9 13.6 11.1 13.6 8.2C13.6 5.4 11.9 5.5 11.9 5.5H10.8V6.9C10.8 6.9 10.9 8.6 9.2 8.6H6.5C6.5 8.6 5 8.6 5 10.1V12.5C5 12.5 4.8 13.8 8.1 13.8Z"
              className="fill-amber-500 dark:fill-amber-400"
            />
          </svg>
        </span>
      );

    case 'go':
      return (
        <span title={title} className="inline-flex shrink-0 items-center justify-center">
          <svg
            viewBox="0 0 16 16"
            fill="none"
            className={`${className} text-cyan-600 dark:text-cyan-400`}
            aria-hidden="true"
          >
            <path
              d="M7.2 5.4C6.5 4.8 5.2 4.8 4.4 5.6C3.5 6.5 3.5 8.9 4.4 9.9C5.2 10.7 6.8 10.6 7.4 9.7V8.2H5.8"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            <ellipse cx="11.4" cy="7.8" rx="2.1" ry="2.6" stroke="currentColor" strokeWidth="1.5" />
          </svg>
        </span>
      );

    case 'cargo':
      return (
        <span title={title} className="inline-flex shrink-0 items-center justify-center">
          <svg
            viewBox="0 0 16 16"
            fill="none"
            className={`${className} text-orange-600 dark:text-orange-400`}
            aria-hidden="true"
          >
            <circle cx="8" cy="8" r="4.3" stroke="currentColor" strokeWidth="1.6" />
            <path
              d="M8 1.8V3.2M8 12.8V14.2M1.8 8H3.2M12.8 8H14.2M3.6 3.6L4.6 4.6M11.4 11.4L12.4 12.4M12.4 3.6L11.4 4.6M4.6 11.4L3.6 12.4"
              stroke="currentColor"
              strokeWidth="1.4"
              strokeLinecap="round"
            />
          </svg>
        </span>
      );

    case 'docker':
      return (
        <span title={title} className="inline-flex shrink-0 items-center justify-center">
          <svg
            viewBox="0 0 16 16"
            fill="none"
            className={`${className} text-sky-600 dark:text-sky-400`}
            aria-hidden="true"
          >
            <path
              d="M2.2 8.8H12.4C13.3 8.8 14 8.2 14.2 7.5C13.4 7.3 12.8 7.5 12.5 7.9M2.2 8.8C2.4 11.3 4.3 12.8 7.3 12.8C10.5 12.8 12.5 11.1 13 8.8"
              stroke="currentColor"
              strokeWidth="1.4"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            <rect x="4" y="6" width="2" height="1.8" rx="0.3" fill="currentColor" />
            <rect x="6.7" y="6" width="2" height="1.8" rx="0.3" fill="currentColor" />
            <rect x="9.4" y="6" width="2" height="1.8" rx="0.3" fill="currentColor" />
            <rect x="6.7" y="3.7" width="2" height="1.8" rx="0.3" fill="currentColor" />
          </svg>
        </span>
      );

    case 'git':
      return (
        <span title={title} className="inline-flex shrink-0 items-center justify-center">
          <GitBranch className={`${className} text-orange-600 dark:text-orange-400`} />
        </span>
      );

    case 'nvim':
      return (
        <span title={title} className="inline-flex shrink-0 items-center justify-center">
          <svg
            viewBox="0 0 16 16"
            fill="none"
            className={`${className} text-emerald-600 dark:text-emerald-400`}
            aria-hidden="true"
          >
            <path
              d="M3.5 3.2L6.8 12.8L12.5 3.2"
              stroke="currentColor"
              strokeWidth="1.75"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </span>
      );

    case 'ssh':
      return (
        <span title={title} className="inline-flex shrink-0 items-center justify-center">
          <Globe className={`${className} text-indigo-500 dark:text-indigo-400`} />
        </span>
      );

    default:
      return (
        <span title={title} className="inline-flex shrink-0 items-center justify-center">
          <Terminal className={`${className} text-muted`} />
        </span>
      );
  }
};
