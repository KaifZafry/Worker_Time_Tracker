import { defineConfig } from 'vitest/config';

export default defineConfig({
  // Each integration file starts a replica set. Running all of those MongoDB
  // processes together can exhaust local resources and starve Socket.IO tests.
  test: { environment: 'node', testTimeout: 60_000, hookTimeout: 120_000, fileParallelism: false },
});
