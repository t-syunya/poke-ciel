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
    passWithNoTests: false,
  },
});
