import { defineConfig } from "vitest/config";

export default defineConfig({
  server: { host: "127.0.0.1" },
  esbuild: { jsx: "automatic" },
  test: {
    environment: "node",
    include: [
      "apps/*/src/**/*.test.{ts,tsx}",
      "packages/*/src/**/*.test.ts",
      "tests/**/*.test.ts",
    ],
    coverage: {
      provider: "v8",
      include: ["packages/battle-engine/src/**/*.ts"],
      reporter: ["text"],
      thresholds: { lines: 95 },
    },
    passWithNoTests: false,
  },
});
