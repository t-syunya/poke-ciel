import { defineConfig, devices } from "@playwright/test";

const vite = "node apps/web/node_modules/vite/bin/vite.js";
const trial = "--outDir node_modules/.trial-dist";

// 他の作業ツリーのサーバーに接続しないよう、起動したViteのURLだけを使う。
function server(command: string, variable: string) {
  return {
    command: `${command} --host 127.0.0.1`,
    env: { NO_COLOR: "1" },
    wait: {
      stdout: new RegExp(
        `Local: +(?<${variable}>http://127[.]0[.]0[.]1:[0-9]+/)`,
      ),
    },
  };
}

export default defineConfig({
  testDir: "./tests/e2e",
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 2 : 0,
  reporter: process.env.CI ? "github" : "list",
  use: { baseURL: process.env.PC_APP_URL, trace: "retain-on-failure" },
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
    server(`${vite} preview apps/web --port 0`, "PC_APP_URL"),
    server(
      `${vite} build apps/web --mode private-trial ${trial} && ${vite} preview apps/web ${trial} --port 0`,
      "PC_TRIAL_URL",
    ),
    server(`${vite} apps/web`, "PC_DEV_URL"),
  ],
});
