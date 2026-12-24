import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const rootDir = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  resolve: {
    alias: {
      '@agentport/core': path.resolve(rootDir, 'packages/core/src/index.ts'),
      '@agentport/adapters': path.resolve(rootDir, 'packages/adapters/src/index.ts'),
    },
  },
  test: {
    environment: 'node',
    include: ['packages/*/tests/**/*.test.ts'],
    testTimeout: 30_000,
  },
});
