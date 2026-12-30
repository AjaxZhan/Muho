import { describe, expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { setLanguage } from '../../i18n';
import type { DaemonMachineInfo } from '../../api/daemonClient';
import type { OverleafBinding, OverleafConfig } from '../../types/muho';
import { buildMachineSelectOptions } from '../../utils/machineOptions';
import { normalizePaper, PaperBindingFields, paperConfig } from './PaperBindingFields';

const noop = () => {};
const fakeVerify = async () => ({ name: 'ICSE 2026' });

describe('buildMachineSelectOptions', () => {
  test('always includes local with localized meta, deduplicates local, and preserves remote states and old values', () => {
    try {
      setLanguage('zh-CN');
      const machines: DaemonMachineInfo[] = [
        { name: 'local', state: 'connected' },
        { name: 'gpu-01', state: 'connected' },
        { name: 'gpu-02', state: 'connecting' },
        { name: 'gpu-03', state: 'needs_login', why: 'auth expired' },
        { name: 'gpu-04', state: 'unreachable', why: 'timeout' },
      ];
      const opts = buildMachineSelectOptions({
        machines,
        extraMachines: ['gpu-01', 'node-host'],
        currentMachine: 'legacy-cluster',
      });
      expect(opts.map((o) => o.value)).toEqual([
        'local',
        'gpu-01',
        'gpu-02',
        'gpu-03',
        'gpu-04',
        'node-host',
        'legacy-cluster',
      ]);
      expect(opts[0]).toMatchObject({ value: 'local', label: 'local', meta: '本机', dotClass: 'bg-emerald-500' });
      expect(opts[1]).toMatchObject({ value: 'gpu-01', meta: '在线', dotClass: 'bg-emerald-500' });
      expect(opts[2]).toMatchObject({ value: 'gpu-02', meta: '连接中', dotClass: 'bg-amber-500' });
      expect(opts[3]).toMatchObject({ value: 'gpu-03', meta: 'needs_login', dotClass: 'bg-amber-500' });
      expect(opts[4]).toMatchObject({ value: 'gpu-04', meta: 'unreachable', dotClass: 'bg-rose-500' });
      expect(opts[6]).toMatchObject({ value: 'legacy-cluster', meta: '自定义', dotClass: 'bg-zinc-400' });

      setLanguage('en');
      const enOpts = buildMachineSelectOptions({
        machines: [],
        currentMachine: 'stale-box',
        emptyOptionLabel: 'Decided by scheduler',
      });
      expect(enOpts.map((o) => o.value)).toEqual(['', 'local', 'stale-box']);
      expect(enOpts[1]?.meta).toBe('Local');
      expect(enOpts[2]?.meta).toBe('Custom');
    } finally {
      setLanguage('system');
    }
  });

  test('tolerates empty, nullish, and malformed machine lists', () => {
    const opts = buildMachineSelectOptions({
      machines: [null as unknown as DaemonMachineInfo, { name: '  ', state: 'connected' }],
      currentMachine: '',
    });
    expect(opts.map((o) => o.value)).toEqual(['local']);
  });
});

describe('PaperBindingFields unified pickers & edge cases', () => {
  test('renders custom Select and DirectoryPicker instead of native <select> and raw path input in live mode', () => {
    const config: OverleafConfig = {
      projectUrl: 'https://www.overleaf.com/project/1234567890abcdef12345678',
      machine: 'local',
      directory: '',
      intervalMinutes: 15,
      autoSync: false,
    };
    const html = renderToStaticMarkup(
      <PaperBindingFields
        id="icse"
        config={config}
        change={noop}
        verify={fakeVerify}
        disabled={false}
        live
        machines={[{ name: 'gpu-box', state: 'connected' }]}
      />,
    );
    expect(html).not.toContain('<select');
    expect(html).toContain('aria-label="执行机"');
    expect(html).toContain('aria-haspopup="listbox"');
    expect(html).toContain('aria-label="论文目录"');
    expect(html).toContain('aria-haspopup="dialog"');
    expect(html).toContain('~/Research/icse/paper');
    expect(html).toContain('ol-maintainer');
    expect(html).toContain('登录 Overleaf');
  });

  test('hides local login button for remote machine, preserves old machine value and long path, and honors disabled/paused state', () => {
    const binding: OverleafBinding = {
      state: 'ready',
      generation: 'gen-1',
      projectUrl: 'https://overleaf.lab.edu/project/1234567890abcdef12345678',
      machine: 'legacy-gpu-cluster-node-07.tailnet',
      directory: '/Users/researcher/Documents/icse-2026/camera-ready/supplementary/paper',
      nodeId: 'paper-writer',
      intervalMinutes: 30,
      autoSync: true,
    };
    const html = renderToStaticMarkup(
      <PaperBindingFields
        id="icse-2026"
        binding={binding}
        config={paperConfig(binding)}
        change={noop}
        verify={fakeVerify}
        disabled
        live
        machines={[]}
      />,
    );
    expect(html).toContain('legacy-gpu-cluster-node-07.tailnet');
    expect(html).toContain('~/Documents/icse-2026/camera-ready/supplementary/paper');
    expect(html).toContain('paper-writer');
    expect(html).not.toContain('登录 Overleaf');
    expect(html).not.toContain('aria-label="清除目录"');
    expect(html).toContain('disabled=""');
  });

  test('handles offline/demo mode, no binding, and English localization cleanly', () => {
    try {
      setLanguage('en');
      const unbound = renderToStaticMarkup(
        <PaperBindingFields
          id="paper-demo"
          config={null}
          change={noop}
          verify={fakeVerify}
          disabled={false}
          live={false}
        />,
      );
      expect(unbound).toContain('Link an Overleaf project');
      expect(unbound).toContain('Connect to Muho Server to link a project');
      expect(unbound).not.toContain('aria-label="Paper directory"');

      const offlineBound = renderToStaticMarkup(
        <PaperBindingFields
          id="paper-demo"
          config={{
            projectUrl: 'https://www.overleaf.com/project/1234567890abcdef12345678',
            machine: 'local',
            directory: '/tmp/paper',
            intervalMinutes: 0,
            autoSync: false,
          }}
          change={noop}
          verify={fakeVerify}
          disabled={false}
          live={false}
        />,
      );
      expect(offlineBound).toContain('aria-label="Execution machine"');
      expect(offlineBound).toContain('aria-label="Paper directory"');
      expect(offlineBound).toContain('value="/tmp/paper"');
      expect(offlineBound).not.toContain('<select');
    } finally {
      setLanguage('system');
    }
  });

  test('normalizePaper preserves selected directory or falls back to mission default and supports self-hosted URLs', () => {
    const selfHosted = normalizePaper(
      {
        projectUrl: 'https://overleaf.internal.org/project/abcdef1234567890abcdef12/',
        machine: 'gpu-01',
        directory: '',
        intervalMinutes: 15,
        autoSync: false,
      },
      'icse',
    );
    expect(selfHosted).toEqual({
      projectUrl: 'https://overleaf.internal.org/project/abcdef1234567890abcdef12',
      machine: 'gpu-01',
      directory: '~/Research/icse/paper',
      nodeId: undefined,
      intervalMinutes: 15,
      autoSync: false,
    });

    const explicitDir = normalizePaper(
      {
        projectUrl: 'http://127.0.0.1:8080/project/abcdef1234567890abcdef12',
        machine: 'local',
        directory: '/data/papers/icse',
        nodeId: 'writer',
        intervalMinutes: 5,
        autoSync: true,
      },
      'icse',
    );
    expect(explicitDir.directory).toBe('/data/papers/icse');
    expect(explicitDir.nodeId).toBe('writer');
  });
});
