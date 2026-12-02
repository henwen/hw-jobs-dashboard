import { defineConfig } from "vitest/config";

// PGlite-backed pipeline tests can exceed the 5s default on slow CI runners.
export default defineConfig({ test: { testTimeout: 30_000, hookTimeout: 30_000 } });
