import { writeFileSync } from "node:fs";
import { cpus, release, totalmem } from "node:os";
import { expect, test } from "@playwright/test";
import catalog from "../fixtures/m04-catalog.json";
import { prepareInference } from "./inference-fixture";

test("製品の初回推定と詳細探索を実Workerで各30回計測する", async ({
  page,
  browser,
}, info) => {
  test.setTimeout(180_000);
  const { open, workers, writes } = await prepareInference(
    page,
    false,
    false,
    true,
  );
  const cold: number[] = [];
  const repeated: number[] = [];
  // This CDP session targets the page, not either dedicated Worker. Sample
  // outside the timed region and do not force GC or interpret this as a peak.
  const metrics = await page.context().newCDPSession(page);
  await metrics.send("Performance.enable");
  const pageHeap: {
    phase: "cold" | "repeated";
    iteration: number;
    beforeBytes: number;
    afterBytes: number;
  }[] = [];
  const heapUsed = async () => {
    const response = await metrics.send("Performance.getMetrics");
    const bytes = response.metrics.find(
      (metric) => metric.name === "JSHeapUsedSize",
    )?.value;
    if (bytes === undefined || !Number.isFinite(bytes) || bytes <= 0)
      throw new Error("ChromiumのページJSヒープを取得できませんでした");
    return bytes;
  };
  const measure = () =>
    page.evaluate(async () => {
      const region = document.querySelector(
        'section[aria-label="観測からの推定"]',
      );
      if (!region) throw new Error("推定画面がありません");
      const run = region.querySelector<HTMLButtonElement>(
        'button[type="submit"]',
      );
      if (!run) throw new Error("推定操作がありません");
      return new Promise<number>((resolve, reject) => {
        const start = performance.now();
        const timer = setTimeout(() => {
          observer.disconnect();
          reject(new Error("推定結果が10秒以内に表示されませんでした"));
        }, 10_000);
        const observer = new MutationObserver(() => {
          const count = Array.from(region.querySelectorAll("p")).find((p) =>
            /^候補数: [1-9]\d*$/.test(p.textContent ?? ""),
          );
          if (count) {
            const elapsed = performance.now() - start;
            clearTimeout(timer);
            observer.disconnect();
            resolve(elapsed);
          }
        });
        observer.observe(region, { childList: true, subtree: true });
        run.click();
      });
    });
  const view = page.getByRole("region", {
    name: "観測からの推定",
    exact: true,
  });
  for (let i = 0; i < 30; i++) {
    await page.goto("/");
    await page
      .getByRole("navigation", { name: "機能切り替え" })
      .getByRole("button", { name: "データ管理", exact: true })
      .click();
    await open();
    await expect(
      view.getByRole("button", { name: "観測の推定を実行" }),
    ).toBeEnabled();
    const before = workers.length;
    const coldBefore = await heapUsed();
    cold.push(await measure());
    pageHeap.push({
      phase: "cold",
      iteration: i + 1,
      beforeBytes: coldBefore,
      afterBytes: await heapUsed(),
    });
    expect(workers.length).toBeGreaterThan(before);
    await view.getByRole("button", { name: "推定を取り消す" }).click();
    await expect(view.getByText(/候補数:/)).toHaveCount(0);
    const beforeRepeated = workers.length;
    const repeatedBefore = await heapUsed();
    repeated.push(await measure());
    pageHeap.push({
      phase: "repeated",
      iteration: i + 1,
      beforeBytes: repeatedBefore,
      afterBytes: await heapUsed(),
    });
    expect(workers.length).toBeGreaterThan(beforeRepeated);
  }
  const summarize = (samplesMs: number[]) => {
    const sorted = [...samplesMs].sort((a, b) => a - b);
    return {
      samplesMs,
      sampleCount: samplesMs.length,
      p95Ms: sorted[Math.ceil(sorted.length * 0.95) - 1],
      maxMs: sorted[sorted.length - 1],
    };
  };
  const samples = { cold: summarize(cold), repeated: summarize(repeated) };
  const report = info.outputPath("inference-latency.json");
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
        dataVersion: catalog.dataVersion,
        engineVersion: "m02-v2",
        inferenceVersion: "m07-v1",
        fixture:
          "inference-fixture.ts: synthetic alpha/beta, finite 128 visits",
        scope:
          "Submit to rendered final result, including catalog/meta HTTP fixtures and Worker bootstrap. Cold: new document; repeated: same document after cancellation. Both create fresh Workers; browser asset cache may be warm. No network or engine accuracy claim.",
        memory: {
          source: "CDP Performance.getMetrics / JSHeapUsedSize, page target",
          scope:
            "Page JS heap before submit and after rendered result; excludes dedicated Worker heaps, browser native allocations and process RSS. Not a peak or retained-memory measurement; no forced GC. Samples are outside latency timing. No memory threshold is defined.",
          workerHeap: "unmeasured: separate Worker heap profiling required",
          samples: pageHeap,
        },
      },
      budgetsMs: { initial: 500, detail: 2000 },
      samples,
    }),
  );
  await info.attach("inference-latency", {
    path: report,
    contentType: "application/json",
  });
  expect(writes).toHaveLength(0);
  expect(pageHeap).toHaveLength(60);
  for (const phase of ["cold", "repeated"] as const)
    expect(pageHeap.filter((sample) => sample.phase === phase)).toHaveLength(
      30,
    );
  await metrics.detach();
  for (const row of Object.values(samples)) {
    expect(row.sampleCount).toBe(30);
    expect(row.samplesMs.every((ms) => Number.isFinite(ms) && ms > 0)).toBe(
      true,
    );
  }
  // Shared CI is evidence collection only, following the calculation benchmark.
  if (process.env.POKECIEL_PERFORMANCE_ENV !== "shared-ubuntu") {
    expect(samples.cold.p95Ms).toBeLessThanOrEqual(500);
    expect(samples.repeated.p95Ms).toBeLessThanOrEqual(2000);
  }
});
