const MONOGRAM_TONES = [
  'bg-blue-500/12 text-blue-700 dark:text-blue-300 border-blue-500/20',
  'bg-violet-500/12 text-violet-700 dark:text-violet-300 border-violet-500/20',
  'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 border-emerald-500/20',
  'bg-amber-500/12 text-amber-700 dark:text-amber-300 border-amber-500/20',
  'bg-cyan-500/12 text-cyan-700 dark:text-cyan-300 border-cyan-500/20',
  'bg-rose-500/12 text-rose-700 dark:text-rose-300 border-rose-500/20',
];

// A Mission keeps the same initials and color across lists, filters and renames.
export function MissionMonogram({ id, compact = false }: { id: string; compact?: boolean }) {
  const clean = id.replace(/[^a-zA-Z0-9]/g, '');
  const initials = (clean.slice(0, 2) || 'MU').toUpperCase();
  let hash = 0;
  for (let i = 0; i < id.length; i++) {
    hash = (hash * 31 + id.charCodeAt(i)) >>> 0;
  }
  const tone = MONOGRAM_TONES[hash % MONOGRAM_TONES.length] ?? MONOGRAM_TONES[0];
  const size = compact ? 'size-6 rounded-md text-[10px]' : 'size-9 rounded-xl text-[12px]';

  return (
    <span
      aria-hidden="true"
      className={`mission-monogram flex shrink-0 items-center justify-center border font-mono-code font-bold tracking-wider ${size} ${tone}`}
    >
      {initials}
    </span>
  );
}
