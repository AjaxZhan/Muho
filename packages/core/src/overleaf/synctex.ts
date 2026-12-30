import { relative, resolve } from 'node:path';
import { createGunzip } from 'node:zlib';
import { projectPath } from './compiler-files.ts';

export interface SyncTeXRequest {
  revision: string;
  file?: string;
  line?: number;
  page?: number;
  x?: number;
  y?: number;
}

interface Location {
  file: string;
  line: number;
  page: number;
  x: number;
  y: number;
}

function positive(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

function coordinate(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

async function* records(data: Buffer) {
  const stream = createGunzip();
  stream.end(data);
  stream.setEncoding('utf8');
  let size = 0;
  let remainder = '';
  for await (const chunk of stream) {
    size += chunk.length;
    if (size > 64 * 1024 * 1024 || remainder.length > 65536)
      throw new Error('SyncTeX data too large');
    const lines = (remainder + chunk).split('\n');
    remainder = lines.pop() ?? '';
    yield* lines;
  }
  if (remainder) yield remainder;
}

function position(request: SyncTeXRequest) {
  const { file, line, page, x, y } = request;
  const forward = file !== undefined || line !== undefined;
  if (forward) {
    if (
      !file ||
      !projectPath(file) ||
      !positive(line) ||
      page !== undefined ||
      x !== undefined ||
      y !== undefined
    ) {
      throw new Error('Invalid SyncTeX source position');
    }
    return { forward: true, file, line } as const;
  }
  if (!positive(page) || !coordinate(x) || !coordinate(y)) {
    throw new Error('Invalid SyncTeX PDF position');
  }
  return { forward: false, page, x, y } as const;
}

// Tectonic emits SyncTeX v1. Input tags can appear between pages. Prefer the
// text line's horizontal box to the surrounding vertical page/layout boxes.
export async function querySyncTeX(
  data: Buffer,
  src: string,
  cwd: string,
  request: SyncTeXRequest,
) {
  const { forward, file, line, page, x, y } = position(request);
  const inputs = new Map<string, string>();
  let sheet = 0;
  let unit = 1;
  let magnification = 1000;
  let offsetX = 0;
  let offsetY = 0;
  let best: Location | undefined;
  let distance = Infinity;
  // One TeX point is 65536 scaled points. PDF uses 72 points per inch.
  const sp = 72 / (72.27 * 65536);
  for await (const record of records(data)) {
    const input = /^Input:(\d+):(.+)$/.exec(record);
    if (input) {
      const name = relative(src, resolve(cwd, input[2]));
      if (projectPath(name)) inputs.set(input[1], name);
      continue;
    }
    if (record.startsWith('{')) sheet = Number(record.slice(1));
    if (record.startsWith('}')) sheet = 0;
    if (!sheet) {
      if (record.startsWith('Unit:')) unit = Number(record.slice(5));
      if (record.startsWith('Magnification:')) magnification = Number(record.slice(14));
      if (record.startsWith('X Offset:')) offsetX = Number(record.slice(9));
      if (record.startsWith('Y Offset:')) offsetY = Number(record.slice(9));
      continue;
    }
    if (!positive(sheet) || (!forward && page !== sheet)) continue;
    const box = /^([(@gxkh])(\d+),(\d+)(?:,\d+)?:(-?\d+),(-?\d+)(?::(-?\d+),(-?\d+),(-?\d+))?/.exec(
      record,
    );
    if (!box) continue;
    const source = inputs.get(box[2]);
    const row = Number(box[3]);
    if (!source || !positive(row) || (forward && source !== file)) continue;
    const scale = (sp * unit * magnification) / 1000;
    const left = Number(box[4]) * scale + offsetX * sp * unit;
    const baseline = Number(box[5]) * scale + offsetY * sp * unit;
    const width = Number(box[6] ?? 0) * scale;
    const height = Number(box[7] ?? 0) * scale;
    if (!coordinate(left) || !coordinate(baseline)) continue;
    const textBox = box[1] === '(' && height > 0;
    const center = baseline - height / 2;
    const score = forward
      ? Math.abs(row - line) + (textBox ? 0 : 0.5)
      : Math.hypot(Math.max(left - x, x - (left + width), 0), center - y) + (textBox ? 0 : 1);
    if (score < distance) {
      distance = score;
      best = { file: source, line: row, page: sheet, x: left, y: baseline };
      if (forward && score === 0) break;
    }
  }
  if (!best) throw new Error('No matching SyncTeX position');
  return best;
}
