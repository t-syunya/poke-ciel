export type SearchRange = "initial" | "detail";
export type DocumentPhase = "cold" | "warm";

export type CandidateAudit = {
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

export type Measurement = {
  range: SearchRange;
  phase: DocumentPhase;
  iteration: number;
  elapsedMs: number;
};

export type PerformanceState = {
  range: SearchRange;
  measurements: Measurement[];
  audits: CandidateAudit[];
};

export const inferenceRanges = ["initial", "detail"] as const;
export const inferencePhases = ["cold", "warm"] as const;
export const measurementIterations = 30;
export const visitLimits: Record<SearchRange, 128 | 1024> = {
  initial: 128,
  detail: 1024,
};
export const latencyBudgetsMs: Record<SearchRange, number> = {
  initial: 500,
  detail: 2000,
};
export const expectedCandidateAudits: Record<
  SearchRange,
  { visited: number; supplied: number }
> = {
  initial: { visited: 128, supplied: 127 },
  detail: { visited: 211, supplied: 210 },
};

export function createPerformanceState(range: SearchRange): PerformanceState {
  return { range, measurements: [], audits: [] };
}

export function parseCandidateAudit(input: {
  range: SearchRange;
  phase: DocumentPhase;
  iteration: number;
  scopeText: string;
  countText: string;
  output: string;
}): CandidateAudit {
  const scope = input.scopeText.match(/生成訪問 (\d+) 組、供給 (\d+) 件。/);
  const count = input.countText.match(/^候補数: (\d+)$/);
  if (!scope || !count)
    throw new Error("画面から候補監査を取得できませんでした");
  const display = input.scopeText.endsWith("指定範囲の生成完了。")
    ? "complete"
    : input.scopeText.endsWith("生成未完了・範囲外の候補があります。")
      ? "cutoff"
      : null;
  if (!display) throw new Error("生成完了・打切り表示を確認できませんでした");
  if (
    display === "cutoff" &&
    !input.output.includes("探索は未完了です。未探索の候補が残っています。")
  )
    throw new Error("生成未完了時の打切り表示を確認できませんでした");
  if (
    display === "complete" &&
    !input.output.includes("指定範囲の候補を探索しました。")
  )
    throw new Error("生成完了時の表示を確認できませんでした");
  const supplied = Number(scope[2]);
  const results = Number(count[1]);
  return {
    range: input.range,
    phase: input.phase,
    iteration: input.iteration,
    limit: visitLimits[input.range],
    display,
    visited: Number(scope[1]),
    supplied,
    results,
    falseExclusions: supplied - results,
  };
}

function expectedMeasurements(range: SearchRange) {
  return Array.from({ length: measurementIterations }, (_, index) => ({
    range,
    iteration: index + 1,
  })).flatMap(({ range, iteration }) =>
    inferencePhases.map((phase) => ({ range, phase, iteration })),
  );
}

function missingConditions<
  T extends { range: SearchRange; phase: DocumentPhase; iteration: number },
>(range: SearchRange, completed: readonly T[]) {
  const keys = new Set(
    completed.map(({ range, phase, iteration }) =>
      [range, phase, iteration].join(":"),
    ),
  );
  return expectedMeasurements(range).filter(
    ({ range, phase, iteration }) =>
      !keys.has([range, phase, iteration].join(":")),
  );
}

export function summarizePerformanceSamples(
  values: number[],
  budgetMs: number,
) {
  const sorted = [...values].sort((left, right) => left - right);
  const complete = values.length === measurementIterations;
  const p95Ms =
    sorted.length > 0
      ? (sorted[Math.ceil(sorted.length * 0.95) - 1] ?? null)
      : null;
  return {
    samplesMs: values,
    sampleCount: values.length,
    complete,
    p95Ms,
    maxMs: sorted.length > 0 ? (sorted[sorted.length - 1] ?? null) : null,
    budgetMs,
    p95OverBudget: p95Ms === null ? null : p95Ms > budgetMs,
  };
}

export function summarizeRangeSamples(state: PerformanceState) {
  const budgetMs = latencyBudgetsMs[state.range];
  return Object.fromEntries(
    inferencePhases.map((phase) => [
      phase,
      summarizePerformanceSamples(
        state.measurements
          .filter((measurement) => measurement.phase === phase)
          .map((measurement) => measurement.elapsedMs),
        budgetMs,
      ),
    ]),
  ) as Record<DocumentPhase, ReturnType<typeof summarizePerformanceSamples>>;
}

export function performanceFailures(
  state: PerformanceState,
  { enforceLatency }: { enforceLatency: boolean },
) {
  const failures: string[] = [];
  const samples = summarizeRangeSamples(state);
  for (const phase of inferencePhases) {
    const sample = samples[phase];
    if (sample.sampleCount !== measurementIterations)
      failures.push(
        `計測件数不一致（${state.range}/${phase}）: ${sample.sampleCount}件（期待 ${measurementIterations}件）`,
      );
    const invalidSamples = sample.samplesMs.filter(
      (elapsedMs) => !Number.isFinite(elapsedMs) || elapsedMs <= 0,
    ).length;
    if (invalidSamples)
      failures.push(
        `計測値不正（${state.range}/${phase}）: 正の有限値でない試料が${invalidSamples}件`,
      );
    if (enforceLatency && sample.p95Ms === null)
      failures.push(
        `速度判定不能（${state.range}/${phase}）: p95を算出できません`,
      );
    else if (
      enforceLatency &&
      sample.p95Ms !== null &&
      sample.p95Ms > sample.budgetMs
    )
      failures.push(
        `速度目標未達（${state.range}/${phase}）: p95 ${sample.p95Ms}ms（目標 ${sample.budgetMs}ms）`,
      );
  }
  for (const missing of missingConditions(state.range, state.audits))
    failures.push(
      `候補監査欠測（${missing.range}/${missing.phase}/${missing.iteration}）`,
    );
  const expected = expectedCandidateAudits[state.range];
  for (const sample of state.audits) {
    const mismatches: string[] = [];
    const expectedDisplay = state.range === "initial" ? "cutoff" : "complete";
    if (sample.display !== expectedDisplay)
      mismatches.push(`表示 ${sample.display}（期待 ${expectedDisplay}）`);
    if (sample.visited !== expected.visited)
      mismatches.push(`訪問 ${sample.visited}（期待 ${expected.visited}）`);
    if (sample.supplied !== expected.supplied)
      mismatches.push(`供給 ${sample.supplied}（期待 ${expected.supplied}）`);
    if (sample.results !== sample.supplied)
      mismatches.push(`結果数 ${sample.results}（期待 ${sample.supplied}）`);
    if (sample.falseExclusions !== 0)
      mismatches.push(`候補誤除外 ${sample.falseExclusions}（期待 0）`);
    if (mismatches.length)
      failures.push(
        `候補監査不一致（${sample.range}/${sample.phase}/${sample.iteration}）: ${mismatches.join("、")}`,
      );
  }
  return failures;
}

export function performanceReport(
  state: PerformanceState,
  environment: Record<string, unknown>,
) {
  const selected = state.audits;
  const missingSamples = missingConditions(state.range, state.measurements);
  const missingAudits = missingConditions(state.range, selected);
  return {
    complete: missingSamples.length === 0 && missingAudits.length === 0,
    range: state.range,
    missingSamples,
    missingAudits,
    environment,
    budgetsMs: { [state.range]: latencyBudgetsMs[state.range] },
    candidateAudit: {
      [state.range]: {
        completeCount: selected.filter(
          (sample) => sample.display === "complete",
        ).length,
        cutoffCount: selected.filter((sample) => sample.display === "cutoff")
          .length,
        suppliedCount: selected.reduce(
          (sum, sample) => sum + sample.supplied,
          0,
        ),
        resultCount: selected.reduce((sum, sample) => sum + sample.results, 0),
        falseExclusionCount: selected.reduce(
          (sum, sample) => sum + sample.falseExclusions,
          0,
        ),
        samples: selected,
      },
    },
    samples: { [state.range]: summarizeRangeSamples(state) },
  };
}

export async function collectPerformanceSeries(
  state: PerformanceState,
  measureCondition: (
    range: SearchRange,
    phase: DocumentPhase,
    iteration: number,
  ) => Promise<void>,
  saveEvidence: () => Promise<void>,
) {
  let evidenceError: { error: unknown } | null = null;
  try {
    for (let iteration = 1; iteration <= measurementIterations; iteration++)
      for (const phase of inferencePhases)
        await measureCondition(state.range, phase, iteration);
  } finally {
    try {
      await saveEvidence();
    } catch (error) {
      evidenceError = { error };
    }
  }
  if (evidenceError) throw evidenceError.error;
}

export function createPerformanceEvidenceSaver(write: () => Promise<void>) {
  let pending: Promise<void> | undefined;
  const start = () => {
    pending ??= Promise.resolve().then(write);
    return pending;
  };
  return {
    save: start,
    saveIfPending: async () => {
      if (!pending) {
        await start();
        return;
      }
      await pending.catch(() => undefined);
    },
  };
}

export async function recordConditionEvidence(
  state: PerformanceState,
  range: SearchRange,
  phase: DocumentPhase,
  iteration: number,
  measure: () => Promise<number>,
  inspect: () => Promise<CandidateAudit>,
  verifyWorker: () => void,
) {
  const elapsedMs = await measure();
  state.measurements.push({ range, phase, iteration, elapsedMs });
  const audit = await inspect();
  verifyWorker();
  state.audits.push(audit);
}
