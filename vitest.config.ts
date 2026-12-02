import { resolve } from 'node:path';
import { cloudflareTest, readD1Migrations } from '@cloudflare/vitest-plugin';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [
    cloudflareTest(async () => ({
      miniflare: {
        compatibilityDate: '2026-12-02',
        compatibilityFlags: ['nodejs_compat'],
        d1Databases: { DB: 'rockit-test-db' },
        bindings: {
          TEST_MIGRATIONS: await readD1Migrations(resolve(process.cwd(), 'migrations')),
        },
      },
    })),
  ],
  test: {
    include: ['tests/cloudflare-repository.test.ts'],
  },
});
