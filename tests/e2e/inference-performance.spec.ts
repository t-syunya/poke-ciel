import { writeFileSync } from "node:fs";
import { cpus, release, totalmem } from "node:os";
import { expect, test } from "@playwright/test";
import type { InferenceResult } from "../../packages/domain/src/index";
import catalog from "../fixtures/m04-catalog.json";
import { prepareInference } from "./inference-fixture";

type SearchRange = "initial" | "detail";
type DocumentPhase = "cold" | "warm";
type CandidateAudit = {
  range: SearchRange;
  phase: DocumentPhase;
  iteration: number;
  limit: 128 | 1024;
  display: "complete" | "cutoff";
  visited: number;
  supplied: number;
  results: number;
  falseExclusions: number;
};

type ObservedWorkerResult = {
  kind: "result";
  payload: InferenceResult;
};

const visitLimits: Record<SearchRange, 128 | 1024> = {
  initial: 128,
  detail: 1024,
};
const ranges = ["initial", "detail"] as const;
const phases = ["cold", "warm"] as const;

test("製品の初期範囲と詳細探索を実Workerでコールド・ウォーム各30回計測する", async ({
  page,
  browser,
}, info) => {
  test.setTimeout(180_000);
  const { open, workers, writes } = await prepareInference(
    page,
    false,
    false,
    true,
    true,
  );
  const series: Record<SearchRange, Record<DocumentPhase, number[]>> = {
    initial: { cold: [], warm: [] },
    detail: { cold: [], warm: [] },
  };
  const candidateAudits: CandidateAudit[] = [];
  // This CDP session targets the page, not either dedicated Worker. Sample
  // outside the timed region and do not force GC or interpret this as a peak.
  const metrics = await page.context().newCDPSession(page);
  await metrics.send("Performance.enable");
  const pageHeap: {
    range: SearchRange;
    phase: DocumentPhase;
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
  const visitLimit = view.getByLabel("候補生成の訪問上限");
  const inspectCandidates = async (
    range: SearchRange,
    phase: DocumentPhase,
    iteration: number,
  ) => {
    expect(await visitLimit.inputValue()).toBe(String(visitLimits[range]));
    const scopeText = (await view.getByText(/^探索範囲:/).innerText()).trim();
    const countText = (
      await view.getByText(/^候補数: \d+$/).innerText()
    ).trim();
    const scope = scopeText.match(/生成訪問 (\d+) 組、供給 (\d+) 件。/);
    const count = countText.match(/^候補数: (\d+)$/);
    if (!scope || !count)
      throw new Error("画面から候補監査を取得できませんでした");
    const display = scopeText.endsWith("指定範囲の生成完了。")
      ? "complete"
      : scopeText.endsWith("生成未完了・範囲外の候補があります。")
        ? "cutoff"
        : null;
    if (!display) throw new Error("生成完了・打切り表示を確認できませんでした");
    const output = await view.locator("output").innerText();
    if (
      display === "cutoff" &&
      !output.includes("探索は未完了です。未探索の候補が残っています。")
    )
      throw new Error("生成未完了時の打切り表示を確認できませんでした");
    if (
      display === "complete" &&
      !output.includes("指定範囲の候補を探索しました。")
    )
      throw new Error("生成完了時の表示を確認できませんでした");
    const supplied = Number(scope[2]);
    const results = Number(count[1]);
    candidateAudits.push({
      range,
      phase,
      iteration,
      limit: visitLimits[range],
      display,
      visited: Number(scope[1]),
      supplied,
      results,
      falseExclusions: supplied - results,
    });
  };
  const cancel = async () => {
    await view.getByRole("button", { name: "推定を取り消す" }).click();
    await expect(view.getByText(/候補数:/)).toHaveCount(0);
  };
  const measureCondition = async (
    range: SearchRange,
    phase: DocumentPhase,
    iteration: number,
  ) => {
    await visitLimit.selectOption(String(visitLimits[range]));
    const before = workers.length;
    const beforeBytes = await heapUsed();
    series[range][phase].push(await measure());
    pageHeap.push({
      range,
      phase,
      iteration,
      beforeBytes,
      afterBytes: await heapUsed(),
    });
    await inspectCandidates(range, phase, iteration);
    expect(workers.length).toBeGreaterThan(before);
  };
  for (let i = 0; i < 30; i++) {
    for (const range of ranges) {
      await page.goto("/");
      await page
        .getByRole("navigation", { name: "機能切り替え" })
        .getByRole("button", { name: "データ管理", exact: true })
        .click();
      await open();
      await expect(
        view.getByRole("button", { name: "観測の推定を実行" }),
      ).toBeEnabled();
      await measureCondition(range, "cold", i + 1);
      await cancel();
      await measureCondition(range, "warm", i + 1);
    }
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
  const samples = {
    initial: {
      cold: summarize(series.initial.cold),
      warm: summarize(series.initial.warm),
    },
    detail: {
      cold: summarize(series.detail.cold),
      warm: summarize(series.detail.warm),
    },
  };
  const summarizeAudit = (range: SearchRange) => {
    const selected = candidateAudits.filter((sample) => sample.range === range);
    return {
      completeCount: selected.filter((sample) => sample.display === "complete")
        .length,
      cutoffCount: selected.filter((sample) => sample.display === "cutoff")
        .length,
      suppliedCount: selected.reduce((sum, sample) => sum + sample.supplied, 0),
      resultCount: selected.reduce((sum, sample) => sum + sample.results, 0),
      falseExclusionCount: selected.reduce(
        (sum, sample) => sum + sample.falseExclusions,
        0,
      ),
    };
  };
  const candidateAudit = {
    initial: summarizeAudit("initial"),
    detail: summarizeAudit("detail"),
    samples: candidateAudits,
  };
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
          "inference-fixture.ts: synthetic alpha/beta, expanded 4-move learnset, initial 128 visits, detail 1024 visits, unverified observation",
        scope:
          "Submit to rendered final result, including catalog/meta HTTP fixtures and Worker bootstrap. Cold: new document; warm: same document after cancellation. Every submission creates a fresh Worker; page.route disables browser HTTP cache. Initial range selects 128 visits and cuts off; detail selects 1024 visits and completes the expanded fixture. Cached-estimate 50ms target is unmeasured; no network or engine accuracy claim.",
        memory: {
          source: "CDP Performance.getMetrics / JSHeapUsedSize, page target",
          scope:
            "Page JS heap before submit and after rendered result; excludes dedicated Worker heaps, browser native allocations and process RSS. Not a peak or retained-memory measurement; no forced GC. Samples are outside latency timing. No memory threshold is defined.",
          workerHeap: "unmeasured: separate Worker heap profiling required",
          samples: pageHeap,
        },
      },
      budgetsMs: {
        initial: { cold: 500, warm: 500 },
        detail: { cold: 2000, warm: 2000 },
      },
      candidateAudit,
      samples,
    }),
  );
  await info.attach("inference-latency", {
    path: report,
    contentType: "application/json",
  });
  expect(writes).toHaveLength(0);
  expect(pageHeap).toHaveLength(120);
  for (const range of ranges)
    for (const phase of phases) {
      expect(
        pageHeap.filter(
          (sample) => sample.range === range && sample.phase === phase,
        ),
      ).toHaveLength(30);
      expect(samples[range][phase].sampleCount).toBe(30);
      expect(
        samples[range][phase].samplesMs.every(
          (ms) => Number.isFinite(ms) && ms > 0,
        ),
      ).toBe(true);
    }
  for (const sample of candidateAudits) {
    if (sample.range === "initial") {
      expect(sample.display).toBe("cutoff");
      expect(sample.visited).toBe(visitLimits.initial);
    } else {
      expect(sample.display).toBe("complete");
      expect(sample.visited).toBeGreaterThan(visitLimits.initial);
      expect(sample.visited).toBeLessThanOrEqual(sample.limit);
    }
    expect(sample.supplied).toBe(sample.results);
    expect(sample.falseExclusions).toBe(0);
  }
  expect(candidateAudit.initial).toMatchObject({
    completeCount: 0,
    cutoffCount: 60,
    falseExclusionCount: 0,
  });
  expect(candidateAudit.detail).toMatchObject({
    completeCount: 60,
    cutoffCount: 0,
    falseExclusionCount: 0,
  });
  for (const range of ranges) {
    expect(candidateAudit[range].suppliedCount).toBe(
      candidateAudit[range].resultCount,
    );
  }
  await metrics.detach();
  // Shared CI is evidence collection only, following the calculation benchmark.
  if (process.env.POKECIEL_PERFORMANCE_ENV !== "shared-ubuntu") {
    for (const range of ranges)
      for (const phase of phases)
        expect(samples[range][phase].p95Ms).toBeLessThanOrEqual(
          range === "initial" ? 500 : 2000,
        );
  }
});

test("実Workerのresultメッセージで生成打切りと候補保持を確認する", async ({
  page,
}) => {
  await page.addInitScript(() => {
    const NativeWorker = window.Worker;
    const evidence = { results: [] as ObservedWorkerResult[] };
    Object.assign(window, { inferenceWorkerEvidence: evidence });
    window.Worker = class extends NativeWorker {
      constructor(url: string | URL, options?: WorkerOptions) {
        super(url, options);
        this.addEventListener("message", (event) => {
          if (
            event.data?.kind === "result" &&
            event.data.payload &&
            "targetPokemonId" in event.data.payload
          )
            evidence.results.push(event.data);
        });
      }
    };
  });
  const { open, observation } = await prepareInference(
    page,
    false,
    false,
    true,
    true,
  );
  await page.goto("/");
  await page
    .getByRole("navigation", { name: "機能切り替え" })
    .getByRole("button", { name: "データ管理", exact: true })
    .click();
  await open();
  const view = page.getByRole("region", {
    name: "観測からの推定",
    exact: true,
  });
  await view.getByRole("button", { name: "観測の推定を実行" }).click();
  await expect(view.getByText(/^候補数: \d+$/)).toBeVisible();
  const evidence = await page.evaluate(
    () =>
      (
        window as unknown as {
          inferenceWorkerEvidence: { results: ObservedWorkerResult[] };
        }
      ).inferenceWorkerEvidence,
  );
  expect(evidence.results).toHaveLength(1);
  const observed = evidence.results[0];
  if (!observed) throw new Error("推定Workerのresultを取得できませんでした");
  const result = observed.payload;
  const generation = result.search.generation;
  expect(generation).toMatchObject({
    kind: "finite-profiles",
    visited: 128,
    complete: false,
  });
  expect(result.search.cutoffReason).toBe("generation-visit-limit");
  expect(result.candidates.length).toBe(generation?.candidates);
  const target = result.candidates.find(
    ({ build }) => build.id === observation.targetPokemonId,
  );
  expect(target).toBeDefined();
  expect(target).toMatchObject({
    build: {
      id: observation.targetPokemonId,
      speciesId: observation.context.attacker.speciesId,
      level: observation.context.attacker.level,
      natureId: observation.context.attacker.natureId,
      statPoints: observation.context.attacker.statPoints,
      abilityId: observation.context.attacker.abilityId,
      itemId: observation.context.attacker.itemId,
      moves: observation.context.attacker.moves,
    },
  });
  expect(result.candidates.some(({ build }) => build.moves.length === 4)).toBe(
    true,
  );
  expect(result.evidence).toHaveLength(result.candidates.length);
  expect(
    result.evidence?.every(
      (row) =>
        !row.applied &&
        row.likelihood === null &&
        row.reason === "unverified-observation",
    ),
  ).toBe(true);
  expect(result.evidence).toContainEqual(
    expect.objectContaining({
      candidateId: observation.targetPokemonId,
      observationId: observation.id,
      eventId: observation.eventId,
      applied: false,
      likelihood: null,
      reason: "unverified-observation",
    }),
  );
  await expect(view).toContainText(
    `生成訪問 128 組、供給 ${result.candidates.length} 件。生成未完了・範囲外の候補があります。`,
  );
  await expect(
    view.getByText(`候補数: ${result.candidates.length}`, { exact: true }),
  ).toBeVisible();
});
