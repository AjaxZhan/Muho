import { tr } from '../i18n';
import type { DaemonMachineInfo } from '../api/daemonClient';
import type { SelectOption } from '../components/Select';

export interface BuildMachineSelectOptionsInput {
  machines?: readonly DaemonMachineInfo[] | null;
  extraMachines?: readonly (string | null | undefined)[];
  currentMachine?: string | null;
  includeLocal?: boolean;
  emptyOptionLabel?: string;
}

function machineStatusVisual(state: DaemonMachineInfo['state'] | string): {
  dotClass: string;
  meta: string;
} {
  if (state === 'connected') {
    return { dotClass: 'bg-emerald-500', meta: tr('在线') };
  }
  if (state === 'connecting') {
    return { dotClass: 'bg-amber-500', meta: tr('连接中') };
  }
  if (state === 'needs_login') {
    return { dotClass: 'bg-amber-500', meta: state };
  }
  return { dotClass: 'bg-rose-500', meta: state || 'unreachable' };
}

/**
 * Build unified machine SelectOption[] for execution-machine pickers across Muho:
 * - Always preserves `'local'` with localized `'本机'` / `'Local'` meta (never clobbered by raw machine list).
 * - Surfaces connected/connecting/offline remote machine states via status dots.
 * - Preserves historical / custom `currentMachine` & `extraMachines` so legacy values are never lost.
 */
export function buildMachineSelectOptions({
  machines,
  extraMachines,
  currentMachine,
  includeLocal = true,
  emptyOptionLabel,
}: BuildMachineSelectOptionsInput): SelectOption[] {
  const map = new Map<string, SelectOption>();

  if (emptyOptionLabel !== undefined) {
    map.set('', {
      value: '',
      label: emptyOptionLabel,
    });
  }

  if (includeLocal) {
    map.set('local', {
      value: 'local',
      label: 'local',
      dotClass: 'bg-emerald-500',
      meta: tr('本机'),
    });
  }

  for (const m of machines ?? []) {
    const name = typeof m?.name === 'string' ? m.name.trim() : '';
    if (!name) continue;
    if (name === 'local' && map.has('local')) continue;
    const { dotClass, meta } = machineStatusVisual(m.state);
    map.set(name, {
      value: name,
      label: name,
      dotClass,
      meta,
      title: m.why ? `${name} (${m.why})` : undefined,
    });
  }

  for (const raw of extraMachines ?? []) {
    const name = typeof raw === 'string' ? raw.trim() : '';
    if (!name || map.has(name)) continue;
    map.set(name, {
      value: name,
      label: name,
      dotClass: 'bg-zinc-400',
    });
  }

  const current = typeof currentMachine === 'string' ? currentMachine.trim() : '';
  if (current && !map.has(current)) {
    map.set(current, {
      value: current,
      label: current,
      dotClass: 'bg-zinc-400',
      meta: tr('自定义'),
    });
  }

  return Array.from(map.values());
}
