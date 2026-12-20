import { ensureDatabaseSchema } from '@/lib/setup-schema';
import { serviceDiagnosticsEnabled } from '@/lib/service-diagnostics';
import { NextResponse } from 'next/server';
import { effectiveOidcConfig } from '@/lib/oidc-provider';
import { breakGlassEnabled, oidcDisabledMessage } from '@/lib/oidc-config';

export const dynamic = 'force-dynamic';

/** Public, secret-free login configuration for the login page. */
export async function GET() {
  await ensureDatabaseSchema().catch(() => undefined);
  const oidc = await effectiveOidcConfig();
  return NextResponse.json({
    oidc_enabled: oidc.enabled,
    oidc_error: oidc.enabled ? null : await serviceDiagnosticsEnabled()
      ? oidcDisabledMessage(oidc.problems)
      : 'Provider sign-in is unavailable. Contact your server administrator.',
    break_glass_enabled: breakGlassEnabled(),
  }, { headers: { 'Cache-Control': 'no-store' } });
}
