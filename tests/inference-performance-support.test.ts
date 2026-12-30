import { describe, expect, it } from "vitest";
import {
  collectPerformanceSeries,
  createPerformanceState,
  expectedCandidateAudits,
  parseCandidateAudit,
  performanceReport,
  recordConditionEvidence,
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
