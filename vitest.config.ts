import { existsSync } from 'node:fs';
import path from 'path';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    alias: {
      '@': path.resolve(__dirname, 'src'),
      '@cdk': path.resolve(__dirname, 'lib/ui'),
      '@features': path.resolve(__dirname, existsSync('src/extensions/installed.ts') ? 'src/extensions' : 'src/fallbacks'),
    },
  },
  test: {
    globals: true,
    environment: 'node',
    include: ['tests/**/*.test.ts'],
  },
});
