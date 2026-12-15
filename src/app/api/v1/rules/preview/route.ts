import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { boundedText } from '@/lib/bounded-body';
import { componentAvailable, componentEnabled } from '@/lib/component-settings';
import { sampleInput, samplePaths, maxSampleBytes } from '@/lib/rules/example';
import { previewRules } from '@/lib/rules/index.mjs';
import { authenticateUi } from '@/lib/ui-auth';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const preview = z.object({
  paths: z.array(z.enum(samplePaths)).max(samplePaths.length)
    .refine(paths => new Set(paths).size === paths.length).nullable(),
  maxBytes: z.number().int().min(0).max(maxSampleBytes),
}).strict();

const reply = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: { 'Cache-Control': 'private, no-store' } });

export async function POST(request: NextRequest) {
  try {
    // Check the current session and preference after the small request body
    // has arrived, even if the browser was signed out during transfer.
    const body = await boundedText(request, 1024).then(raw => JSON.parse(raw)).catch(() => null);
    const auth = await authenticateUi(request);
    if ('error' in auth) return reply({ code: auth.code }, auth.status);
    const enabled = auth.actor.kind === 'user'
      ? await componentEnabled('contextrules', auth.userId)
      : componentAvailable('contextrules');
    if (!enabled) return reply({ code: 'COMPONENT_DISABLED' }, 409);
    const parsed = preview.safeParse(body);
    if (!parsed.success) return reply({ code: 'INVALID_PREVIEW' }, 400);

    return reply(previewRules(sampleInput(parsed.data.paths, parsed.data.maxBytes)));
  } catch {
    return reply({ code: 'PREVIEW_UNAVAILABLE' }, 500);
  }
}
