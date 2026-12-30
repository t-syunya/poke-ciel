import { writeFileSync } from "node:fs";
import { cpus, release, totalmem } from "node:os";
import { expect, test } from "@playwright/test";
import {
  type InferenceResult,
  showdownIdSchema,
} from "../../packages/domain/src/index";
import catalog from "../fixtures/m04-catalog.json";
import { prepareInference } from "./inference-fixture";
import {
  collectPerformanceSeries,
  createPerformanceEvidenceSaver,
  createPerformanceState,
  expectedCandidateAudits,
  type inferencePhases,
  inferenceRanges,
  parseCandidateAudit,
  performanceFailures,
  performanceReport,
  recordConditionEvidence,
  visitLimits,
} from "./inference-performance-support";

type ObservedWorkerResult = {
  kind: "result";
  payload: InferenceResult;
};

const testTimeoutsMs = {
  initial: 120_000,
  detail: 240_000,
} as const;
const fixtureDescription =
  "inference-fixture.ts: synthetic alpha/beta, expanded 4-move learnset, initial 128 visits, detail 1024 visits, verified observation with unverified calculation";
const scopeDescription =
  "Submit to rendered final result, including catalog/meta HTTP fixtures and Worker bootstrap. Cold: new document; warm: same document after cancellation. Every submission creates a fresh Worker; page.route disables browser HTTP cache. The verified synthetic observation enters the product calculation path, while the product calculation remains unverified and candidates are retained. Initial range selects 128 visits and cuts off; detail selects 1024 visits and completes the expanded fixture. Cached-estimate 50ms target is unmeasured; no network or engine accuracy claim.";

let pendingEvidenceSave: (() => Promise<void>) | undefined;

test.describe.configure({ retries: 0 });

test.afterEach(async () => {
  const save = pendingEvidenceSave;
  pendingEvidenceSave = undefined;
  await save?.();
});

for (const range of inferenceRanges) {
  const label = range === "initial" ? "初期範囲" : "詳細探索";
  test(`製品の${label}を実Workerでコールド・ウォーム各30回計測する`, async ({
    page,
    browser,
  }, info) => {
    test.setTimeout(testTimeoutsMs[range]);
    const state = createPerformanceState(range);
    const { open, workers, writes } = await prepareInference(
      page,
      false,
      false,
      true,
      true,
      { verifiedObservation: true },
    );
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
              /^候補数: \d+$/.test(p.textContent ?? ""),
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
      selectedRange: typeof range,
      phase: (typeof inferencePhases)[number],
      iteration: number,
    ) => {
      expect(await visitLimit.inputValue()).toBe(
        String(visitLimits[selectedRange]),
      );
      const scopeText = (await view.getByText(/^探索範囲:/).innerText()).trim();
      const countText = (
        await view.getByText(/^候補数: \d+$/).innerText()
      ).trim();
      const output = await view.locator("output").innerText();
      return parseCandidateAudit({
        range: selectedRange,
        phase,
        iteration,
        scopeText,
        countText,
        output,
      });
    };
    const cancel = async () => {
      await view.getByRole("button", { name: "推定を取り消す" }).click();
      await expect(view.getByText(/候補数:/)).toHaveCount(0);
    };
    const measureCondition = async (
      selectedRange: typeof range,
      phase: (typeof inferencePhases)[number],
      iteration: number,
    ) => {
      if (phase === "cold") {
        await page.goto("/");
        await page
          .getByRole("navigation", { name: "機能切り替え" })
          .getByRole("button", { name: "データ管理", exact: true })
          .click();
        await open();
        await expect(
          view.getByRole("button", { name: "観測の推定を実行" }),
        ).toBeEnabled();
      }
      await visitLimit.selectOption(String(visitLimits[selectedRange]));
      const before = workers.length;
      await recordConditionEvidence(
        state,
        selectedRange,
        phase,
        iteration,
        measure,
        () => inspectCandidates(selectedRange, phase, iteration),
        () => expect(workers.length).toBeGreaterThan(before),
      );
      if (phase === "cold") await cancel();
    };
    const saveEvidence = async () => {
      const report = performanceReport(state, {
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
        fixture: fixtureDescription,
        scope: scopeDescription,
      });
      const path = info.outputPath("inference-latency.json");
      writeFileSync(path, JSON.stringify(report, null, 2));
      await info.attach("inference-latency", {
        path,
        contentType: "application/json",
      });
    };

    const evidenceSaver = createPerformanceEvidenceSaver(saveEvidence);
    pendingEvidenceSave = evidenceSaver.saveIfPending;
    await collectPerformanceSeries(state, measureCondition, evidenceSaver.save);

    const failures = performanceFailures(state, {
      enforceLatency: process.env.POKECIEL_PERFORMANCE_ENV !== "shared-ubuntu",
    });
    if (writes.length) failures.push(`保存要求 ${writes.length}件（期待 0件）`);
    expect(failures).toEqual([]);
  });
}

for (const range of inferenceRanges) {
  const label = range === "initial" ? "生成打切り" : "詳細探索の生成完了";
  test(`実Workerのresultメッセージで${label}と候補保持を確認する`, async ({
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
      { verifiedObservation: true },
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
    await view
      .getByLabel("候補生成の訪問上限")
      .selectOption(String(visitLimits[range]));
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
    const expected = expectedCandidateAudits[range];
    expect(observation.reliability).toBe("verified");
    expect(generation).toMatchObject({
      kind: "finite-profiles",
      visited: expected.visited,
      complete: range === "detail",
      candidates: expected.supplied,
    });
    expect(result.search.cutoffReason).toBe(
      range === "initial" ? "generation-visit-limit" : null,
    );
    expect(result.candidates).toHaveLength(expected.supplied);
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
    expect(
      result.candidates.some(({ build }) => build.moves.length === 4),
    ).toBe(true);
    expect(result.evidence).toHaveLength(result.candidates.length);
    const observedMove = showdownIdSchema.parse(observation.context.moveId);
    const withoutObservedMove = result.candidates.filter(
      ({ build }) => !build.moves.includes(observedMove),
    );
    const withObservedMove = result.candidates.filter(({ build }) =>
      build.moves.includes(observedMove),
    );
    expect(withoutObservedMove.length).toBeGreaterThan(0);
    expect(withObservedMove.length).toBeGreaterThan(0);
    const reasonsByCandidate = new Map(
      result.evidence?.map((row) => [row.candidateId, row.reason]),
    );
    expect(
      result.evidence?.every((row) => !row.applied && row.likelihood === null),
    ).toBe(true);
    expect(
      withoutObservedMove.every(
        ({ build }) =>
          reasonsByCandidate.get(build.id) === "unsupported-calculation",
      ),
    ).toBe(true);
    expect(
      withObservedMove.every(
        ({ build }) =>
          reasonsByCandidate.get(build.id) === "unverified-calculation",
      ),
    ).toBe(true);
    expect(result.evidence).toContainEqual(
      expect.objectContaining({
        candidateId: observation.targetPokemonId,
        observationId: observation.id,
        eventId: observation.eventId,
        applied: false,
        likelihood: null,
        reason: "unverified-calculation",
      }),
    );
    await expect(view).toContainText(
      `生成訪問 ${expected.visited} 組、供給 ${expected.supplied} 件。${
        range === "initial"
          ? "生成未完了・範囲外の候補があります。"
          : "指定範囲の生成完了。"
      }`,
    );
    await expect(view.locator("output")).toContainText(
      range === "initial"
        ? "探索は未完了です。未探索の候補が残っています。"
        : "指定範囲の候補を探索しました。",
    );
    await expect(
      view.getByText(`候補数: ${expected.supplied}`, { exact: true }),
    ).toBeVisible();
  });
}
