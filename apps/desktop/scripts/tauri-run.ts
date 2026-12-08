import { join, resolve } from 'node:path';

const desktopDir = resolve(import.meta.dir, '..');
const cargoBin = join(process.env.HOME ?? '', '.cargo', 'bin');
const args = process.argv.slice(2);

const proc = Bun.spawn(['bunx', 'tauri', ...args], {
  cwd: desktopDir,
  stdin: 'inherit',
  stdout: 'inherit',
  stderr: 'inherit',
  env: {
    ...process.env,
    PATH: `${cargoBin}:${process.env.PATH ?? ''}`,
  },
});

const code = await proc.exited;
process.exit(code);
