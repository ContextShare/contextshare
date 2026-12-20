import { NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { appInstance } from '@/lib/schema';
import { ensureDatabaseSchema } from '@/lib/setup-schema';
import { AdminTokenConfigurationError, reconcileConfiguredAdminToken } from '@/lib/admin-token';
import { validateRuntimeConfig } from '@/lib/config';
import { logError } from '@/lib/logging';
import { readSetupPolicy, serviceDiagnosticsEnabled } from '@/lib/service-diagnostics';

export const dynamic = 'force-dynamic';
const headers = { 'Cache-Control': 'no-store' };

export async function GET() {
  try {
    await ensureDatabaseSchema();
    const tokenState = await reconcileConfiguredAdminToken();
    const [instance] = await db.select().from(appInstance);
    const { enabled:debug, pending } = await readSetupPolicy();
    // An OIDC administrator can sign in before the legacy app_instance marker
    // exists. Never offer to create an initial credential after that login.
    const initialized = !!instance || !pending;
    return NextResponse.json({
      initialized,
      version: instance?.version,
      needs_migration: !initialized,
      debug_enabled: debug,
      ...(debug ? {
        env_admin_token_configured: tokenState.configured,
        config_issues: validateRuntimeConfig(process.env).issues,
      } : {}),
    }, { headers });
  } catch (error) {
    if (error instanceof AdminTokenConfigurationError) {
      if (!(await serviceDiagnosticsEnabled())) return NextResponse.json({
        initialized: false, needs_migration: true, debug_enabled: false,
        error: 'Unable to check setup because the server configuration needs attention.',
        code: 'SETUP_STATUS_PROBE_FAILED',
      }, { status: 503, headers });
      return NextResponse.json(
        {
          debug_enabled: true,
          initialized: false,
          needs_migration: true,
          env_admin_token_configured: true,
          config_issues: validateRuntimeConfig(process.env).issues,
          error: `Unable to check setup status: deployment credential setup / PCP_ADMIN_TOKEN validation - ${error.message}. Open the deployment guide and update PCP_ADMIN_TOKEN, or remove it to let PCP generate a first-login token.`,
          code: error.code,
          docs_url: error.docsUrl,
        },
        { status: 400, headers },
      );
    }

    logError({
      consequence: 'Unable to check setup status',
      moduleProcess: 'app setup / initialization status database probe',
      cause: 'schema bootstrap or app_instance lookup failed because the database is unavailable',
      error,
    });
    return NextResponse.json({
      initialized: false,
      needs_migration: true,
      debug_enabled: false,
      error: 'Unable to check setup because the service is unavailable.',
      code: 'SETUP_STATUS_PROBE_FAILED',
    }, { headers });
  }
}
