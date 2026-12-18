import { defineConfig } from 'vitest/config';
export default defineConfig({
  test: {
    testTimeout: 120000, hookTimeout: 120000, pool: 'forks', fileParallelism: false,
    // Load the embedded Postgres with plain Node, not through Vite's module runner (much faster start).
    server: { deps: { external: [/@electric-sql\/pglite/, /@node-rs\/argon2/] } },
  },
});
