const crypto = require('crypto');
const { readProjectVersion } = require('./project-version');

const requiredEnvVars = ['DATABASE_URL', 'PCP_INSTANCE_SECRET', 'PCP_APP_URL'];
const divider = '='.repeat(70);

function summarizeSecret(value) {
  if (!value) return 'missing';
  return `set sha256:${crypto.createHash('sha256').update(value).digest('hex').slice(0, 12)}`;
}

/** Shared by the build pre-check and service startup. Never print credential values. */
function reportConfiguration(phase) {
  const version = readProjectVersion();
  const build = phase === 'build';
  console.log(`\n${divider}`);
  console.log(`  personal-context-protocol v${version} - ${build ? 'build pre-check' : 'runtime startup'}`);
  console.log(`${divider}\n`);

  const missing = requiredEnvVars.filter((name) => !process.env[name]);
  if (missing.length) {
    console.log(`Unable to validate ${phase} configuration: deployment configuration / required environment variables - missing keys:`);
    missing.forEach((name) => console.log(`   - ${name}`));
    if (build) console.log('Build will continue, but deploy initialization cannot run until these variables are configured.');
  } else {
    console.log(`${build ? 'Build' : 'Runtime'} configuration / required environment variables - all required keys are present.`);
  }

  const secret = process.env.PCP_INSTANCE_SECRET;
  if (build && secret && secret.length < 32) {
    console.log('Unable to validate instance secret strength: deployment configuration / PCP_INSTANCE_SECRET - value is shorter than 32 characters.');
  }
  console.log(`DATABASE_URL: ${summarizeSecret(process.env.DATABASE_URL)}`);
  console.log(`PCP_INSTANCE_SECRET: ${summarizeSecret(secret)}`);
  console.log(`PCP_APP_URL: ${process.env.PCP_APP_URL ? 'set' : 'missing'}`);
  console.log(`PCP_ADMIN_TOKEN: ${process.env.PCP_ADMIN_TOKEN ? 'configured' : 'not configured'}`);
  if (!build) {
    console.log(`Environment: ${process.env.NODE_ENV || 'development'}`);
    console.log(`Vercel URL: ${process.env.VERCEL_URL || 'localhost:3000'}`);
    console.log(`Vercel Env: ${process.env.VERCEL_ENV || 'unknown'}`);
    console.log(`Instance: ${process.env.VERCEL_DEPLOYMENT_ID || 'unknown'}`);
  }

  if (process.env.PCP_ADMIN_TOKEN) {
    console.log(`\nAdmin UI token policy: user-supplied PCP_ADMIN_TOKEN is never printed ${build ? 'in logs' : 'on service restart'}.`);
  } else {
    const policy = build
      ? 'Deploy initialization will generate a temporary admin token and print it once in build/start logs.'
      : 'Runtime deploy initialization will generate a temporary admin token when no admin credential exists and print it once in start logs.';
    console.log(`\nAdmin UI token policy: PCP_ADMIN_TOKEN is not configured. ${policy} Change it immediately in Settings after first login.`);
  }
  if (build) console.log('Database schema policy: deploy initialization creates the schema and app instance automatically when DATABASE_URL is configured.');
  console.log(`\n${divider}\n`);
}

module.exports = { reportConfiguration };
if (require.main === module) reportConfiguration('runtime');
