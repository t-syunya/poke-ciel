import type { DamageMaster } from "../../../packages/battle-engine/src/damage";
import { calculateStats } from "../../../packages/battle-engine/src/stats";
import { readWorkerKO } from "../../../packages/battle-engine/src/worker-ko";
import {
  type Build,
  type CalculationResult,
  type Context,
  contextSchema,
  individualSchema,
} from "../../../packages/domain/src/index";

export const statKeys = ["hp", "atk", "def", "spa", "spd", "spe"] as const;
export type CalculationSide = {
  build: Build;
  state: Context["attackerState"];
  screens: Context["attackerScreens"];
  moveId: string;
};
export type FreeDraft = {
  versions: Context["versions"];
  attacker: CalculationSide;
  defender: CalculationSide;
  weather: string | null;
  terrain: string | null;
};

export function restoreCalculationDraft(saved: {
  context: Context;
  defenderMoveId: string;
}): FreeDraft {
  const context = contextSchema.parse(saved.context);
  return structuredClone({
    versions: context.versions,
    attacker: {
      build: context.attacker,
      state: context.attackerState,
      screens: context.attackerScreens,
      moveId: context.moveId,
    },
    defender: {
      build: context.defender,
      state: context.defenderState,
      screens: context.defenderScreens,
      moveId: saved.defenderMoveId,
    },
    weather: context.weather,
    terrain: context.terrain,
  });
}

export function importCalculationIndividual(
  draft: FreeDraft,
  side: "attacker" | "defender",
  input: unknown,
): FreeDraft {
  const individual = individualSchema.parse(input);
  return {
    ...structuredClone(draft),
    [side]: calculationSide(individual.build),
  };
}

/** Keep explicit HP consistent with the current build and rules before saving. */
export function refreshCalculationHp(
  master: DamageMaster,
  rulesetId: string,
  side: CalculationSide,
): CalculationSide {
  const hp = side.state.currentHp;
  if (hp?.kind !== "exact") return side;
  const stats = calculateStats(master, rulesetId, side.build);
  return {
    ...side,
    state: {
      ...side.state,
      currentHp: {
        ...hp,
        full: stats.status === "success" ? hp.value === stats.stats.hp : null,
      },
    },
  };
}

/** A virtual draft always owns its builds, including nested points and moves. */
export function calculationSide(build: Build): CalculationSide {
  return {
    build: structuredClone(build),
    state: {
      currentHp: null,
      ranks: {
        atk: 0,
        def: 0,
        spa: 0,
        spd: 0,
        spe: 0,
        accuracy: 0,
        evasion: 0,
      },
      status: "healthy",
      abilityId: build.abilityId,
      itemId: build.itemId,
    },
    screens: { reflect: false, lightScreen: false, auroraVeil: false },
    moveId: build.moves[0] ?? "",
  };
}

export function swapCalculation(draft: FreeDraft): FreeDraft {
  return structuredClone({
    ...draft,
    attacker: draft.defender,
    defender: draft.attacker,
  });
}

export function calculationContext(
  draft: FreeDraft,
  critical: boolean,
  master?: DamageMaster,
): Context {
  const state = (side: CalculationSide) => {
    if (!master) return side.state;
    const stats = calculateStats(master, draft.versions.rulesetId, side.build);
    const hp = side.state.currentHp;
    if (
      hp?.kind === "exact" &&
      stats.status === "success" &&
      (hp.value < 0 || hp.value > stats.stats.hp)
    )
      throw new RangeError("HP is outside the calculated maximum");
    if (hp !== null) return side.state;
    return stats.status === "success"
      ? {
          ...side.state,
          currentHp: {
            kind: "exact",
            value: stats.stats.hp,
            full: true,
            fainted: false,
          },
        }
      : side.state;
  };
  return contextSchema.parse({
    versions: draft.versions,
    attacker: draft.attacker.build,
    defender: draft.defender.build,
    attackerState: state(draft.attacker),
    defenderState: state(draft.defender),
    attackerScreens: draft.attacker.screens,
    defenderScreens: draft.defender.screens,
    moveId: draft.attacker.moveId,
    weather: draft.weather,
    terrain: draft.terrain,
    critical,
  });
}

export function summarizeCalculation(
  master: DamageMaster,
  draft: FreeDraft,
  result: CalculationResult,
) {
  if (
    result.status === "unsupported" ||
    Object.entries(draft.versions).some(
      ([key, value]) =>
        result.versions[key as keyof typeof draft.versions] !== value,
    )
  )
    return null;
  const stats = calculateStats(
    master,
    draft.versions.rulesetId,
    draft.defender.build,
  );
  if (stats.status !== "success") return null;
  const hp = draft.defender.state.currentHp;
  if (hp !== null && hp.kind !== "exact") return null;
  const remainingHp = hp?.value ?? stats.stats.hp;
  if (remainingHp > stats.stats.hp) return null;
  const support = result.distribution.outcomes.filter(
    (row) => row.probability > 0,
  );
  if (!support.length) return null;
  const min = support.reduce(
    (value, row) => Math.min(value, row.damage),
    Infinity,
  );
  const max = support.reduce((value, row) => Math.max(value, row.damage), 0);
  return {
    min,
    max,
    minPercent: (100 * min) / stats.stats.hp,
    maxPercent: (100 * max) / stats.stats.hp,
    remainingHp,
    maxHp: stats.stats.hp,
    // Derive bounds from support, never rounded floating-point KO chances.
    // A miss or immunity makes a finite guaranteed count impossible.
    possibleHits:
      remainingHp === 0 ? 0 : max > 0 ? Math.ceil(remainingHp / max) : null,
    guaranteedHits:
      remainingHp === 0 ? 0 : min > 0 ? Math.ceil(remainingHp / min) : null,
    ko: readWorkerKO(result, remainingHp),
  };
}

/** Disposing an older run before editing prevents even a queued response from
 * publishing numbers for a newer draft. The launcher is the dedicated M02 Worker. */
export function createFreeCalculationRunner(
  launch: (draft: FreeDraft) => {
    run: (requests: unknown[]) => Promise<{
      status: string;
      results: CalculationResult[];
    }>;
    dispose: () => void;
  },
  publish: (results: CalculationResult[] | null, failed: boolean) => void,
  master?: DamageMaster,
) {
  let generation = 0;
  let host: ReturnType<typeof launch> | undefined;
  const cancel = () => {
    generation++;
    host?.dispose();
    host = undefined;
  };
  return {
    cancel,
    async run(input: FreeDraft) {
      cancel();
      const token = generation;
      const draft = structuredClone(input);
      publish(null, false);
      try {
        const conditionalOnly = draft.versions.engineVersion === "m02-v1";
        const requests = (
          conditionalOnly ? [false, true] : [false, true, false]
        ).map((critical) => ({
          protocolVersion: 1,
          requestId: crypto.randomUUID(),
          revision: 0,
          versions: {
            ...draft.versions,
            inferenceVersion: "m04",
            metaVersion: null,
          },
          kind: "calculate",
          payload: calculationContext(draft, critical, master),
        }));
        host = launch(draft);
        const result = await host.run(requests);
        if (token !== generation) return;
        const complete =
          result.status === "completed" &&
          result.results.length === requests.length;
        const results = complete
          ? conditionalOnly
            ? [
                ...result.results,
                {
                  status: "unsupported" as const,
                  versions: draft.versions,
                  reason: "エンジン m02-v1 では無条件分布は未対応です",
                },
              ]
            : result.results
          : null;
        publish(results, !complete);
      } catch {
        if (token === generation) publish(null, true);
      } finally {
        if (token === generation) {
          host?.dispose();
          host = undefined;
        }
      }
    },
  };
}
