import { useEffect, useState } from "react";
import type { DamageMaster } from "../../../../packages/battle-engine/src/damage";
import { startMatchupWorker } from "../../../../packages/battle-engine/src/worker-browser";
import type { Battle } from "../../../../packages/domain/src/battle";
import type {
  Build,
  CalculationResult,
} from "../../../../packages/domain/src/index";
import {
  type BattleCalculation,
  battleCalculations,
  type CalculationTargets,
  createBattleCalculationRunner,
} from "../battleCalculationModel";

export type MockCalculation = {
  rows: BattleCalculation[];
  results: CalculationResult[] | null;
  pending: boolean;
  failed: boolean;
  error: string | null;
};

/**
 * Runs the real damage Worker against the synthetic mock catalog.
 * No session, API, IndexedDB or network is involved; the master is local.
 */
export function useMockCalculation(
  master: DamageMaster,
  battle: Battle,
  targets: CalculationTargets,
  opponent: Build | null,
): MockCalculation {
  const fingerprint = JSON.stringify([battle, targets, opponent]);
  const [display, setDisplay] = useState<{
    fingerprint: string;
    results: CalculationResult[] | null;
    failed: boolean;
  } | null>(null);

  let rows: BattleCalculation[] = [];
  let error: string | null = null;
  if (opponent) {
    try {
      rows = battleCalculations(master, battle, opponent, true, targets);
    } catch (cause) {
      error =
        cause instanceof Error ? cause.message : "計算入力を確認してください。";
    }
  }

  useEffect(() => {
    if (error) return;
    const [snapshot, selected, assumed] = JSON.parse(fingerprint) as [
      Battle,
      CalculationTargets,
      Build | null,
    ];
    if (!assumed) return;
    const runner = createBattleCalculationRunner(
      () =>
        startMatchupWorker(master, snapshot.versions, () => {}, undefined, {
          distribution: "conditional",
        }),
      (results, failed) => setDisplay({ fingerprint, results, failed }),
    );
    try {
      void runner.run(
        battleCalculations(master, snapshot, assumed, true, selected),
      );
    } catch {
      setDisplay({ fingerprint, results: null, failed: true });
    }
    return runner.cancel;
  }, [master, fingerprint, error]);

  const current = display?.fingerprint === fingerprint ? display : null;
  return {
    rows,
    results: current?.results ?? null,
    pending: rows.length > 0 && !current,
    failed: current?.failed ?? false,
    error,
  };
}
