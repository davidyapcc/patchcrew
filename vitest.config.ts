import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    // Sandbox runs spawn real Node processes; give them room on slow CI runners.
    testTimeout: 30_000,
    setupFiles: ["test/setup.ts"],
    coverage: {
      provider: "v8",
      include: ["src/**/*.ts"],
      exclude: ["src/entry/**"],
      reporter: ["text", "lcov"],
      thresholds: { lines: 95, branches: 90, functions: 95, statements: 95 },
    },
  },
});
