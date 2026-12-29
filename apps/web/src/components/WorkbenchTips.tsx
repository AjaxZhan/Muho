import { useEffect, useRef, useState } from 'react';
import { ArrowRight, Check, Lightbulb, MousePointer2, RotateCcw, Search, Terminal, X } from 'lucide-react';
import { tr } from '../i18n';
import { isMacPlatform } from '../utils/terminalLinks';
import { matchesTip, type TipId, type WorkbenchTip, workbenchTips } from '../utils/workbenchTips';

interface WorkbenchTipsProps {
  initialTip: TipId;
  onClose: () => void;
  onTour: () => void;
  actions?: Partial<Record<TipId, { title: string; run: () => void }>>;
}

function KeyboardShortcuts() {
  const mac = isMacPlatform();
  const mod = mac ? '⌘' : 'Ctrl';
  const keys: Array<[string, string]> = [
    [tr('搜索工作台'), mod + ' K'],
    [tr('最近节点切换'), mac ? '⌥ `' : 'Alt `'],
    [tr('向右分屏'), mac ? '⌘ D' : 'Ctrl Alt \\'],
    [tr('向下分屏'), mac ? '⌘ ⌥ D' : 'Ctrl Alt -'],
    [tr('方向切换窗格'), mac ? '⌘ ⌥ ←/→/↑/↓' : 'Ctrl Alt ←/→/↑/↓'],
    [tr('放大 / 还原当前窗格'), mac ? '⌘ ⇧ ↵' : 'Ctrl Shift Enter'],
    [tr('关闭当前分屏'), mac ? '⌘ ⇧ W' : 'Ctrl Shift W'],
    [tr('右侧文件辅佐'), mod + ' Shift E'],
    [tr('输入时换行'), 'Shift Enter'],
    [tr('切换工作台视图'), '1 – 4'],
    ['Muho Bot', mod + ' J'],
  ];
  if (!mac) keys.splice(1, 0, [tr('在终端中搜索工作台'), 'Ctrl Shift K']);
  return (
    <div className="divide-y divide-[var(--border-hairline)]">
      {keys.map(([title, chord]) => (
        <div key={title} className="flex items-center justify-between gap-2 py-2 text-[12px] text-secondary">
          {title}
          <span className="flex shrink-0 gap-1">
            {chord.split(' ').map(key => (
              <kbd key={key} className="rounded-md border border-strong bg-surface px-1.5 py-0.5 text-[11px] text-primary shadow-2xs">{key}</kbd>
            ))}
          </span>
        </div>
      ))}
    </div>
  );
}

function TipDemo({ tip }: { tip: WorkbenchTip }) {
  const Icon = tip.icon;
  const [replay, setReplay] = useState(0);
  return (
    <div className="muho-tip-demo relative grid h-44 place-items-center overflow-hidden rounded-xl border border-hairline bg-rail px-4">
      <button
        type="button"
        onClick={() => setReplay(value => value + 1)}
        title={tr('重播演示')}
        aria-label={tr('重播演示')}
        className="absolute right-2 top-2 z-10 rounded-md p-1.5 text-muted hover:bg-elevated hover:text-primary motion-reduce:hidden cursor-pointer"
      >
        <RotateCcw className="size-3.5" />
      </button>
      <div aria-hidden="true" key={replay} className="w-full max-w-[285px] overflow-hidden rounded-xl border border-strong bg-surface shadow-lg">
        <div className="flex items-center gap-2 border-b border-hairline bg-elevated/60 px-3 py-2 font-mono-code text-[11px] text-secondary">
          {tip.id === 'ssh' || tip.id === 'download'
            ? <><Icon className="size-3.5" /> Muho</>
            : <><Terminal className="size-3.5" /> gpu-01</>}
          <span className="ml-auto size-1.5 rounded-full bg-emerald-500" />
        </div>
        <div className="relative flex h-20 items-center justify-center">
          <span data-drop={tip.id === 'attach'} className="tip-source relative inline-flex items-center gap-2 rounded-md border border-strong bg-elevated px-2.5 py-1.5 text-xs text-primary">
            <Icon className="size-4 text-accent" />{tip.sample}
            <MousePointer2 className="tip-cursor absolute -bottom-3 -right-2 size-5 fill-[var(--text-primary)] text-[var(--bg-surface)]" />
          </span>
          <span className="tip-result absolute flex items-center gap-2 font-mono-code text-[11px] text-primary">
            <Check className="size-4 text-emerald-500" />{tip.result}
          </span>
        </div>
      </div>
    </div>
  );
}

export function WorkbenchTips({ initialTip, onClose, onTour, actions }: WorkbenchTipsProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [selected, setSelected] = useState(initialTip);
  const [query, setQuery] = useState('');
  const tips = workbenchTips().filter(tip => matchesTip(tip, query));
  const current = tips.find(tip => tip.id === selected) ?? tips[0];
  const action = current && actions?.[current.id];

  useEffect(() => {
    const el = dialog.current;
    el?.showModal();
    return () => el?.close();
  }, []);

  const close = () => {
    dialog.current?.close();
    onClose();
  };

  return (
    <dialog
      ref={dialog}
      aria-label={tr('使用技巧')}
      onCancel={close}
      onClick={event => { if (event.target === event.currentTarget) close(); }}
      className="muho-popover m-auto w-[min(740px,94vw)] max-h-[90dvh] overflow-auto rounded-2xl border border-strong bg-surface text-primary shadow-2xl backdrop:bg-black/45 backdrop:backdrop-blur-xs"
    >
      <div>
        <header className="flex items-center gap-2 border-b border-hairline px-4 py-3">
          <Lightbulb className="size-4 text-accent" />
          <h2 className="text-sm font-semibold">{tr('使用技巧')}</h2>
          <button type="button" onClick={() => { close(); onTour(); }} className="ml-auto inline-flex items-center gap-1 rounded-lg px-2 py-1.5 text-xs text-secondary hover:bg-elevated cursor-pointer">
            {tr('新手引导')}<ArrowRight className="size-3.5" />
          </button>
          <button type="button" aria-label={tr('关闭')} onClick={close} className="rounded-lg p-1.5 text-muted hover:bg-elevated hover:text-primary cursor-pointer">
            <X className="size-4" />
          </button>
        </header>
        <div className="grid grid-cols-1 sm:min-h-[430px] sm:grid-cols-[250px_minmax(0,1fr)]">
          <div className="min-w-0 border-b border-hairline p-3 sm:border-b-0 sm:border-r">
            <label className="mb-2 flex items-center gap-2 rounded-lg border border-hairline bg-rail px-2.5 py-2 focus-within:border-accent">
              <Search className="size-3.5 shrink-0 text-muted" />
              <input type="text" aria-label={tr('搜索技巧与快捷键')} value={query} onChange={e => setQuery(e.target.value)} placeholder={tr('搜索技巧与快捷键')} className="min-w-0 flex-1 bg-transparent text-xs placeholder:text-muted outline-none" />
            </label>
            {current && (
              <select
                className="w-full rounded-lg border border-strong bg-surface px-2 py-1.5 text-xs text-primary sm:hidden"
                value={current.id}
                aria-label={tr('使用技巧')}
                onChange={event => setSelected(event.target.value as TipId)}
              >
                {tips.map(tip => <option key={tip.id} value={tip.id}>{tip.title}</option>)}
              </select>
            )}
            <div className="hidden sm:block">
              {[true, false].map(recent => {
                const group = tips.filter(tip => tip.recent === recent);
                if (!group.length) return null;
                return (
                  <div key={String(recent)} className="block">
                    <h3 className="px-2.5 pb-1 pt-2.5 text-[11px] font-medium text-muted">
                      {recent ? tr('新功能') : tr('更多技巧')}
                    </h3>
                    {group.map(tip => (
                      <button
                        key={tip.id}
                        type="button"
                        aria-pressed={tip.id === current?.id}
                        onClick={() => setSelected(tip.id)}
                        className={`flex w-full items-center gap-2 whitespace-nowrap rounded-lg px-2.5 py-2 text-left text-[12.5px] cursor-pointer ${
                          tip.id === current?.id ? 'bg-accent-soft font-medium text-primary' : 'text-secondary hover:bg-elevated'
                        }`}
                      >
                        <tip.icon className="size-4 shrink-0" />{tip.title}
                        {tip.id === current?.id && <span className="ml-auto size-1.5 shrink-0 rounded-full bg-accent" />}
                      </button>
                    ))}
                  </div>
                );
              })}
            </div>
          </div>
          {current ? (
            <section className="flex min-w-0 flex-col justify-center gap-4 p-5 sm:p-7">
              {current.id !== 'shortcuts' && <TipDemo key={current.id} tip={current} />}
              <div>
                <h3 className="text-lg font-semibold tracking-tight">{current.title}</h3>
                <p className="mt-2 text-[13px] leading-relaxed text-secondary">{current.description}</p>
              </div>
              {current.id === 'shortcuts' && <KeyboardShortcuts />}
              {action && (
                <button
                  type="button"
                  className="inline-flex max-w-full items-center gap-2 self-start rounded-lg bg-accent px-3 py-2 text-xs font-medium hover:opacity-90 cursor-pointer"
                  onClick={() => { close(); action.run(); }}
                >
                  <span className="truncate">{action.title}</span><ArrowRight className="size-3.5 shrink-0" />
                </button>
              )}
            </section>
          ) : <div className="m-auto py-12 text-sm text-muted">{tr('无匹配项')}</div>}
        </div>
      </div>
    </dialog>
  );
}
