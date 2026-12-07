import { defineConfig, devices } from "@playwright/test";

export default defineConfig({
  testDir: "./tests/e2e",
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 2 : 0,
  reporter: process.env.CI ? "github" : "list",
  use: { baseURL: "http://127.0.0.1:45173", trace: "retain-on-failure" },
  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"] },
      testIgnore: [
        "calculation-performance.spec.ts",
        "inference-performance.spec.ts",
      ],
    },
    {
      name: "chromium-performance",
      workers: 1,
      // Tracing instruments every new Worker and distorts cold-start latency.
      use: { ...devices["Desktop Chrome"], trace: "off" },
      testMatch: [
        "calculation-performance.spec.ts",
        "inference-performance.spec.ts",
      ],
      // Measure the latency budget after the functional browsers have exited.
      dependencies: ["chromium"],
    },
  ],
  webServer: {
    command:
      "node apps/web/node_modules/vite/bin/vite.js preview apps/web --host 127.0.0.1 --port 45173 --strictPort",
    url: "http://127.0.0.1:45173",
    reuseExistingServer: false,
  },
});
