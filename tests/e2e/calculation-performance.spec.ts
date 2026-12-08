import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { cpus, release, totalmem } from "node:os";
import { expect, test } from "@playwright/test";
import { generate } from "../../scripts/master/catalog.mjs";
import cases from "../fixtures/engine-v1/cases.json";

test("初版ケースの単技・4技・対面・6対6を実Workerで計測する", async ({
  page,
  browser,
}, info) => {
  const source = readFileSync("tests/fixtures/engine-v1/master.json");
  const master = generate(source, {
    commit: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    sha256: createHash("sha256").update(source).digest("hex"),
  });
  const manifest = JSON.parse(
    readFileSync("apps/web/dist/.vite/manifest.json", "utf8"),
  );
  const entry = manifest["src/calculation.ts"].file as string;
  await page.goto("/");
  await page
    .getByRole("navigation", { name: "機能切り替え" })
    .getByRole("button", { name: "自由計算", exact: true })
    .click();
  test.setTimeout(120_000);
  const samples = await page.evaluate(
    async ({ entry, master, cases }) => {
      const { startMatchupWorker } = await import(
        /* @vite-ignore */ `/${entry}`
      );
      const rows = [];
      const summarize = (values: number[]) => {
        const sorted = [...values].sort((a, b) => a - b);
        return {
          samplesMs: values,
          sampleCount: values.length,
          p95Ms: sorted[Math.ceil(sorted.length * 0.95) - 1],
          maxMs: sorted[sorted.length - 1],
        };
      };
      for (const count of [1, 4, 36, 144]) {
        const requests = Array.from({ length: count }, (_, i) => ({
          protocolVersion: 1,
          requestId: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
          revision: 0,
          versions: {
            ...cases.versions,
            inferenceVersion: "fixture",
            metaVersion: null,
          },
          kind: "calculate",
          payload: cases.context,
        }));
        const cold = [];
        const warm = [];
        const verify = (result: {
          status: string;
          results: { distribution?: { outcomes?: { damage: number }[] } }[];
        }) => {
          if (
            result.status !== "completed" ||
            result.results.length !== count ||
            !result.results.every(
              (r) => r.distribution?.outcomes?.[0]?.damage === 24,
            )
          )
            throw new Error("初版ケースの計算結果が一致しません");
        };
        // Every cold sample includes a fresh Worker, bootstrap and round trip.
        // Module fetches may use the browser cache; these are Worker-cold samples.
        for (let i = 0; i < 30; i++) {
          const start = performance.now();
          const host = startMatchupWorker(master, cases.versions, () => {});
          try {
            const result = await host.run(requests);
            cold.push(performance.now() - start);
            verify(result);
          } finally {
            host.dispose();
          }
        }
        const host = startMatchupWorker(master, cases.versions, () => {});
        try {
          verify(await host.run(requests));
          for (let i = 0; i < 30; i++) {
            const start = performance.now();
            const result = await host.run(requests);
            warm.push(performance.now() - start);
            verify(result);
          }
        } finally {
          host.dispose();
        }
        const budgetMs =
          count === 1 ? 5 : count === 4 ? 20 : count === 36 ? 100 : 300;
        rows.push({
          count,
          budgetMs,
          cold: summarize(cold),
          warm: summarize(warm),
        });
      }
      return rows;
    },
    { entry, master, cases },
  );
  expect(samples.map((s) => s.count)).toEqual([1, 4, 36, 144]);
  const report = info.outputPath("worker-latency.json");
  writeFileSync(
    report,
    JSON.stringify({
      environment: {
        browser: browser.version(),
        platform: process.platform,
        osRelease: release(),
        cpu: cpus()[0]?.model,
        logicalCpus: cpus().length,
        systemMemoryBytes: totalmem(),
        architecture: process.arch,
        node: process.version,
        versions: cases.versions,
        masterSha256: createHash("sha256").update(source).digest("hex"),
        workerMemory:
          "unmeasured: browser Worker heap requires separate profiling",
        scope:
          "Synthetic repeated matchup; Worker-cold with browser module cache",
      },
      samples,
    }),
  );
  await info.attach("worker-latency", {
    path: report,
    contentType: "application/json",
  });
  for (const row of samples) {
    for (const measurement of [row.cold, row.warm]) {
      expect(measurement.sampleCount).toBe(30);
      expect(
        measurement.samplesMs.every((ms) => Number.isFinite(ms) && ms >= 0),
      ).toBe(true);
      expect(measurement.p95Ms).toBeGreaterThan(0);
      if (process.env.POKECIEL_PERFORMANCE_ENV !== "shared-ubuntu") {
        expect(measurement.p95Ms).toBeLessThanOrEqual(row.budgetMs);
      }
    }
  }
});
