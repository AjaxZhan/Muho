import type { OverleafBinding } from '@muho/shared';
import { z } from 'zod';
import { redactOverleafSecrets } from './credentials.ts';
import { OverleafAdapterError } from './errors.ts';

const revision = z.string().min(1).max(128);
const path = z.string().min(1).max(2048);
export const publishSchema = z.object({
  revision,
  files: z.array(path).min(1).max(4000),
  resolutions: z.record(z.string().max(512 * 1024)).optional(),
  schedule: z.boolean().optional(),
});
export const actions = z.discriminatedUnion('op', [
  z.object({ op: z.literal('compile'), source: z.enum(['local', 'cloud']), rootDoc: path }),
  z.object({ op: z.literal('last') }),
  z.object({ op: z.literal('pdf'), revision }),
  z.object({
    op: z.literal('synctex'),
    revision,
    file: path.optional(),
    line: z.number().optional(),
    page: z.number().optional(),
    x: z.number().optional(),
    y: z.number().optional(),
  }),
  z.object({ op: z.literal('preview') }),
  publishSchema.extend({ op: z.literal('publish') }),
  z.object({ op: z.literal('history') }),
  z.object({ op: z.literal('restore'), id: revision }),
  z.object({ op: z.literal('checkpoint'), source: z.string().max(256) }),
]);

export type PaperAction = z.infer<typeof actions>;
export interface PaperTarget {
  id: string;
  binding: OverleafBinding;
}

export type RemotePaperJob =
  | { type: 'action'; target: PaperTarget; action: PaperAction }
  | { type: 'verify'; projectUrl: string; directory?: string }
  | { type: 'directory'; directory: string }
  | { type: 'install'; target: PaperTarget };

export class PaperError extends Error {
  constructor(
    readonly kind: string,
    message: string,
    readonly status: 400 | 403 | 404 | 409 | 503 = 409,
  ) {
    super(message);
  }
}

export function paperError(error: unknown): PaperError {
  if (error instanceof PaperError) return error;
  if (error instanceof z.ZodError)
    return new PaperError('invalid_params', 'Invalid paper request', 400);
  const reason = error instanceof Error ? error : new Error('Paper operation failed');
  const kind =
    error instanceof OverleafAdapterError
      ? error.code
      : 'kind' in reason && typeof reason.kind === 'string'
        ? reason.kind
        : 'paper_error';
  return new PaperError(kind, redactOverleafSecrets(reason.message).slice(0, 600));
}
