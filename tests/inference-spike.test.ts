import { describe, expect, it } from "vitest";
import { benchmark } from "../scripts/inference/benchmark.mjs";
import { fixture, percentile95, search } from "../scripts/inference/search.mjs";

describe("P00-08 artificial exploration", () => {
  it("runs independent inference and calculation workers and records load", async () => {
    const report = await benchmark(128, 2);
    expect(report.workload.concurrentWorkers).toBe(2);
    expect(report.inference.cold.result.visited).toBe(128);
    expect(report.inference.cold.result.complete).toBe(true);
    expect(report.calculation.cold.result.checksum).toBeGreaterThan(0);
    expect(report.inference.warmP95Ms).toBeGreaterThan(0);
    expect(report.initialResponseMs).toBeGreaterThanOrEqual(
      report.startupMs.reduce((sum, ms) => sum + ms, 0) +
        report.inference.cold.roundTripMs,
    );
    expect(report.targets.initial500ms).toBe(report.initialResponseMs <= 500);
    expect(report.memory.peakRss).toBeGreaterThanOrEqual(
      report.memory.beforeRss,
    );
  });
  it("expands common, rare and unlisted stages without losing any planted truth", () => {
    const candidates = fixture(256);
    const stages: number[] = [];
    search(
      candidates,
      { damage: 73, verified: true },
      { onProgress: (p: { stage: number }) => stages.push(p.stage) },
    );
    expect(stages).toEqual([0, 1, 2]);
    let retained = 0;
    for (const truth of candidates) {
      const result = search(candidates, {
        damage: truth.rolls[7],
        verified: true,
      });
      expect(result.complete).toBe(true);
      expect(result.survivors).toContain(truth.id);
      retained++;
    }
    expect(retained).toBe(256); // Recall 1, false exclusion 0, including rare/unlisted.
  });
  it("keeps unsupported and unverified candidates", () => {
    const candidates = fixture(128);
    expect(
      search(candidates, { damage: 999, verified: false }).survivors,
    ).toHaveLength(128);
    expect(
      search(candidates, { damage: 999, verified: true }).survivors,
    ).toEqual([0, 101]);
    expect(
      search(candidates.slice(1, 3), { damage: 999, verified: true })
        .contradiction,
    ).toBe(true);
  });
  it("reports unsearched candidates separately under all stop conditions", () => {
    const candidates = fixture(64);
    const obs = { damage: 73, verified: true };
    const limited = search(candidates, obs, { maxVisits: 20 });
    expect(limited).toMatchObject({
      visited: 20,
      unexplored: 44,
      reason: "visit-limit",
      complete: false,
      contradiction: false,
    });
    expect(search(candidates, obs, { maxVisits: 0 }).visited).toBe(0);
    expect(search(candidates, obs, { budgetMs: 0 }).reason).toBe("deadline");
    expect(search(candidates, obs, { cancelled: () => true }).reason).toBe(
      "cancelled",
    );
    expect(search(candidates, obs, { maxVisits: 64 }).complete).toBe(true);
  });
  it("rejects sparse candidate rolls before filtering verified observations", () => {
    for (const rolls of [Array(16), Array(16).fill(20, 1)]) {
      expect(() =>
        search([{ id: 1, usage: null, supported: true, rolls }], {
          damage: 999,
          verified: true,
        }),
      ).toThrow(new TypeError("invalid candidate"));
    }
  });
  it("rejects malformed input and calculates nearest-rank p95", () => {
    expect(() => fixture(0)).toThrow();
    expect(() => search(fixture(1), { damage: -1, verified: true })).toThrow();
    expect(() =>
      search(fixture(1), { damage: 1, verified: true }, { maxVisits: -1 }),
    ).toThrow();
    expect(() =>
      search([fixture(1)[0], fixture(1)[0]], { damage: 1, verified: true }),
    ).toThrow();
    expect(() => percentile95([])).toThrow();
    expect(percentile95(Array.from({ length: 40 }, (_, i) => i + 1))).toBe(38);
  });
});
