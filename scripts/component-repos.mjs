// Provision only the optional repositories listed in docs/components/index.md.
const organization = 'ContextShare';
const components = {
  approval: 'Remote decisions and clarification for waiting local agents',
  stats: 'Personal statistics and task forest visualization',
  'conditional-rules': 'Versioned project instructions and decision history',
  search: 'Scoped indexing, ranking and search suggestions',
  notifications: 'Device subscriptions, delivery and retry history',
  messaging: 'Channel bridges and message routing',
  artifacts: 'Attachment storage and media processing',
  speech: 'Audio transcription',
  'agent-adapters': 'Local coding agent integrations and context delivery',
};

const args = process.argv.slice(2);
if (args.length > 1 || (args.length && args[0] !== '--apply')) {
  throw new Error('Usage: node scripts/component-repos.mjs [--apply]');
}
const token = process.env.GH_TOKEN || process.env.GITHUB_TOKEN;

async function github(path, body) {
  const response = await fetch(`https://api.github.com/${path}`, {
    method: body ? 'POST' : 'GET',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    redirect: 'error',
    signal: AbortSignal.timeout(30000),
  });
  if (!body && response.status === 404) return null;
  if (!response.ok) throw new Error(`GitHub ${path}: HTTP ${response.status}. Check organization access before retrying.`);
  return response.json();
}

for (const [name, description] of Object.entries(components)) {
  const slug = `${organization}/${name}`;
  if (!args.length) {
    console.log(`Plan: ${slug} (private) - ${description}`);
    continue;
  }
  if (!token) throw new Error('Repository creation requires GH_TOKEN or GITHUB_TOKEN with organization repository creation permission.');
  const existing = await github(`repos/${slug}`);
  if (existing) {
    console.log(`Unchanged: ${existing.html_url}`);
    continue;
  }
  const created = await github(`orgs/${organization}/repos`, {
    name, description, private: true, auto_init: true,
  });
  const repo = await github(`repos/${slug}`);
  if (!repo || repo.id !== created.id || repo.full_name !== slug || !repo.private) {
    throw new Error(`Could not verify new private repository ${slug}. Inspect GitHub before retrying.`);
  }
  console.log(`Created: ${repo.html_url}`);
}
