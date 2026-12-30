import { describe, expect, it } from "vitest";
import {
  collectPerformanceSeries,
  createPerformanceEvidenceSaver,
  createPerformanceState,
  expectedCandidateAudits,
  parseCandidateAudit,
  performanceFailures,
  performanceReport,
  recordConditionEvidence,
  summarizePerformanceSamples,
} from "./e2e/inference-performance-support";

describe("inference performance evidence", () => {
  it("候補0件の表示を候補誤除外として集計する", () => {
    const audit = parseCandidateAudit({
      range: "detail",
      phase: "cold",
      iteration: 1,
      scopeText:
        "探索範囲: 指定した有限範囲。生成訪問 211 組、供給 210 件。指定範囲の生成完了。",
      countText: "候補数: 0",
      output: "指定範囲の候補を探索しました。",
    });
    expect(audit).toMatchObject({
      visited: 211,
      supplied: 210,
      results: 0,
      falseExclusions: 210,
    });
    expect(expectedCandidateAudits).toEqual({
      initial: { visited: 128, supplied: 127 },
      detail: { visited: 211, supplied: 210 },
    });
  });

  it("30件の順不同試料からnearest-rankのp95と最大値を区別する", () => {
    const values = [
      30,
      29,
      ...Array.from({ length: 28 }, (_, index) => index + 1),
    ];
    expect(summarizePerformanceSamples(values, 2000)).toMatchObject({
      sampleCount: 30,
      complete: true,
      p95Ms: 29,
      maxMs: 30,
      budgetMs: 2000,
      p95OverBudget: false,
    });
    expect(summarizePerformanceSamples(values.slice(1), 2000)).toMatchObject({
      sampleCount: 29,
      complete: false,
    });
  });

  it("途中失敗でも取得済み試料と欠測条件を残し、元の例外を維持する", async () => {
    const state = createPerformanceState("detail");
    let calls = 0;
    let saveAttempts = 0;
    await expect(
      collectPerformanceSeries(
        state,
        async (range, phase, iteration) => {
          calls++;
          if (calls === 1) {
            state.measurements.push({
              range,
              phase,
              iteration,
              elapsedMs: 42,
            });
            return;
          }
          throw new Error("画面監査に失敗");
        },
        async () => {
          saveAttempts++;
          throw new Error("証跡保存に失敗");
        },
      ),
    ).rejects.toThrow("画面監査に失敗");
    expect(saveAttempts).toBe(1);
    const report = performanceReport(state, { browser: "test" });
    expect(report.complete).toBe(false);
    expect(report.missingSamples).toHaveLength(59);
    expect(report.missingSamples).toContainEqual({
      range: "detail",
      phase: "warm",
      iteration: 1,
    });
    expect(report.missingSamples).toContainEqual({
      range: "detail",
      phase: "cold",
      iteration: 2,
    });
    const detail = report.samples.detail;
    if (!detail) throw new Error("詳細範囲の集計がありません");
    expect(detail.cold).toMatchObject({
      samplesMs: [42],
      sampleCount: 1,
      complete: false,
    });
    expect(detail.warm).toMatchObject({
      samplesMs: [],
      sampleCount: 0,
      complete: false,
      p95Ms: null,
    });
  });

  it("計測が返らないまま終了しても部分証跡を終了処理から一度だけ保存する", async () => {
    const state = createPerformanceState("detail");
    let saveCount = 0;
    const saver = createPerformanceEvidenceSaver(async () => {
      saveCount++;
      expect(performanceReport(state, {})).toMatchObject({
        complete: false,
        samples: {
          detail: {
            cold: { samplesMs: [42], sampleCount: 1, complete: false },
          },
        },
      });
    });
    void collectPerformanceSeries(
      state,
      async (range, phase, iteration) => {
        state.measurements.push({ range, phase, iteration, elapsedMs: 42 });
        await new Promise<void>(() => {});
      },
      saver.save,
    );

    await saver.saveIfPending();
    await saver.saveIfPending();
    expect(saveCount).toBe(1);
  });

  it("両フェーズの速度目標超過と候補監査不一致をまとめて報告する", () => {
    const state = createPerformanceState("detail");
    for (let iteration = 1; iteration <= 30; iteration++) {
      for (const phase of ["cold", "warm"] as const) {
        state.measurements.push({
          range: "detail",
          phase,
          iteration,
          elapsedMs: phase === "cold" ? 2100 : 2200,
        });
        const invalidAudit = phase === "warm" && iteration === 1;
        state.audits.push({
          range: "detail",
          phase,
          iteration,
          limit: 1024,
          display: invalidAudit ? "cutoff" : "complete",
          visited: 211,
          supplied: 210,
          results: invalidAudit ? 0 : 210,
          falseExclusions: invalidAudit ? 210 : 0,
        });
      }
    }

    const failures = performanceFailures(state, { enforceLatency: true });
    expect(failures).toContain(
      "速度目標未達（detail/cold）: p95 2100ms（目標 2000ms）",
    );
    expect(failures).toContain(
      "速度目標未達（detail/warm）: p95 2200ms（目標 2000ms）",
    );
    expect(failures).toContain(
      "候補監査不一致（detail/warm/1）: 表示 cutoff（期待 complete）、結果数 0（期待 210）、候補誤除外 210（期待 0）",
    );
    expect(performanceReport(state, {}).samples.detail).toMatchObject({
      cold: { p95Ms: 2100, budgetMs: 2000, p95OverBudget: true },
      warm: { p95Ms: 2200, budgetMs: 2000, p95OverBudget: true },
    });
    expect(
      performanceFailures(state, { enforceLatency: false }).filter((failure) =>
        failure.startsWith("速度"),
      ),
    ).toEqual([]);
  });

  it("時間取得後の候補監査失敗では時間を残し監査だけを欠測にする", async () => {
    const state = createPerformanceState("detail");
    await expect(
      recordConditionEvidence(
        state,
        "detail",
        "cold",
        1,
        async () => 42,
        async () => {
          throw new Error("候補監査に失敗");
        },
        () => {},
      ),
    ).rejects.toThrow("候補監査に失敗");
    const report = performanceReport(state, { browser: "test" });
    expect(state.measurements).toHaveLength(1);
    expect(state.audits).toHaveLength(0);
    expect(report.missingSamples).toHaveLength(59);
    expect(report.missingSamples).not.toContainEqual({
      range: "detail",
      phase: "cold",
      iteration: 1,
    });
    expect(report.missingAudits).toHaveLength(60);
    expect(report.missingAudits).toContainEqual({
      range: "detail",
      phase: "cold",
      iteration: 1,
    });
    expect(report.samples.detail?.cold).toMatchObject({
      samplesMs: [42],
      sampleCount: 1,
      complete: false,
    });
  });
});
