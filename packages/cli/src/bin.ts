#!/usr/bin/env bun
import { CLI_EXIT_CODES, formatCliError, resolveCliContext } from './context.ts';

const args = process.argv.slice(2);
const cmd = args[0];

if (!cmd || cmd === '-h' || cmd === '--help') {
  console.log(`muho v1.0 — Cross-Machine Multi-Agent Mission Control CLI

Usage:
  muho serve [--port 3721]
  muho mission create|ls|show ...
  muho node add|ls|rm|resume|attach ...
  muho reconcile [--dry-run|--apply]
  muho status | sync | inbox ...
  muho context | send | ask-human | delegate | spawn-terminal | kanban | shared | session ...

See docs/architecture/07-cli-spec.md for full syntax.`);
  process.exit(CLI_EXIT_CODES.OK);
}

const ctx = resolveCliContext({ cwd: process.cwd(), env: process.env });

if (cmd === 'whoami') {
  console.log(JSON.stringify(ctx, null, 2));
  process.exit(CLI_EXIT_CODES.OK);
}

console.error(
  JSON.stringify(
    formatCliError(
      'not_implemented',
      `Command "${cmd}" scaffolded; Daemon runtime wiring is next in v1.0 implementation.`,
      'See docs/architecture/07-cli-spec.md',
    ),
  ),
);
process.exit(CLI_EXIT_CODES.INVALID_ARGS);
