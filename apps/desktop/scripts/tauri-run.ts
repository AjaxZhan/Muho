import { homedir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';

const desktopDir = resolve(import.meta.dir, '..');
const cargoBin = join(process.env.CARGO_HOME || join(homedir(), '.cargo'), 'bin');
const args = process.argv.slice(2);

const proc = Bun.spawn([process.execPath, 'x', 'tauri', ...args], {
  cwd: desktopDir,
  stdin: 'inherit',
  stdout: 'inherit',
  stderr: 'inherit',
  env: {
    ...process.env,
    PATH: [cargoBin, process.env.PATH].filter(Boolean).join(delimiter),
  },
});

const code = await proc.exited;
process.exit(code);
