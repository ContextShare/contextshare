import { asOf, syntheticBackup } from './fixture.mjs';
import { inventory } from './inventory.mjs';
import { rehearse } from './rehearse.mjs';

const [mode, flag] = process.argv.slice(2);
if (process.argv.length !== 4 || flag !== '--synthetic' || !['inventory', 'rehearse'].includes(mode)) {
  console.error('Cannot run recording readiness: expected inventory or rehearse followed by --synthetic only');
  process.exitCode = 2;
} else {
  const source = syntheticBackup();
  try {
    const result = mode === 'inventory' ? inventory(source, asOf) : rehearse(source, asOf);
    console.log(JSON.stringify({ synthetic: true, mode, ...result }, null, 2));
  } finally {
    source.close();
  }
}
