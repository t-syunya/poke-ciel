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
  webServer: [
    ...[45173, 45174].map((port) => {
      const vite = "node apps/web/node_modules/vite/bin/vite.js";
      const trial = "--outDir node_modules/.trial-dist";
      const build = `${vite} build apps/web --mode private-trial ${trial} && `;
      const preview = `${vite} preview apps/web`;
      return {
        command: `${port === 45174 ? `${build}${preview} ${trial}` : preview} --host 127.0.0.1 --port ${port} --strictPort`,
        url: `http://127.0.0.1:${port}`,
        reuseExistingServer: false,
      };
    }),
    {
      command:
        "node apps/web/node_modules/vite/bin/vite.js apps/web --host 127.0.0.1 --port 45175 --strictPort",
      url: "http://127.0.0.1:45175/navigation-test.html",
      reuseExistingServer: false,
    },
  ],
});
