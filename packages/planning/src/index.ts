import { calculateDamage } from "../../battle-engine/src/calculation.ts";
import type { DamageMaster } from "../../battle-engine/src/damage.ts";
import { calculateKOChance } from "../../battle-engine/src/ko.ts";
import { calculateSpeed } from "../../battle-engine/src/speed.ts";
import { calculateStats } from "../../battle-engine/src/stats.ts";
import {
  type Build,
  type Context,
  contextSchema,
  showdownIdSchema,
} from "../../domain/src/index.ts";

export type PlanningSide = {
  build: Build;
  state: Context["attackerState"];
  screens: Context["attackerScreens"];
  moveId: string;
};
export type PlanningInput = {
  context: Context;
  allies: PlanningSide[];
  foes: PlanningSide[];
  axis: keyof NonNullable<Build["statPoints"]>;
  goal: "attack" | "survive";
  probability: number;
  hits: number;
  allMoves: boolean;
  distribution: "conditional" | "unconditional";
  tailwind: boolean;
  foeTailwind: boolean;
  trickRoom: boolean;
  selection: number[];
};
type Metric =
  | { status: "unsupported"; reason: string }
  | {
      status: "partial";
      min: number;
      max: number;
      hp: number;
      ko: number;
      guaranteedKO: boolean;
      guaranteedSurvival: boolean;
      outcomes: { damage: number; probability: number }[];
      warnings: string[];
    };

function side(context: Context, which: "attacker" | "defender"): PlanningSide {
  return {
    build: context[which],
    state: context[`${which}State`],
    screens: context[`${which}Screens`],
    moveId: context.moveId,
  };
}

function matchup(
  base: Context,
  a: PlanningSide,
  d: PlanningSide,
  moveId: string,
) {
  return contextSchema.parse({
    ...base,
    attacker: a.build,
    defender: d.build,
    attackerState: a.state,
    defenderState: d.state,
    attackerScreens: a.screens,
    defenderScreens: d.screens,
    moveId,
  });
}

/** Only explicitly full or unspecified HP follows a changed build's maximum. */
function hpSide(master: DamageMaster, rulesetId: string, value: PlanningSide) {
  const stats = calculateStats(master, rulesetId, value.build);
  const hp = value.state.currentHp;
  if (stats.status !== "success") return value;
  if (hp === null || (hp.kind === "exact" && hp.full === true))
    return {
      ...value,
      state: {
        ...value.state,
        currentHp: {
          kind: "exact" as const,
          value: stats.stats.hp,
          full: true,
          fainted: false,
        },
      },
    };
  return value;
}

function metric(
  master: DamageMaster,
  input: PlanningInput,
  context: Context,
): Metric {
  const result = calculateDamage(master, context.versions, context, {
    distribution: input.distribution,
  });
  if (result.status === "unsupported") return result;
  const stats = calculateStats(
    master,
    context.versions.rulesetId,
    context.defender,
  );
  const hp = context.defenderState.currentHp;
  if (
    stats.status !== "success" ||
    hp?.kind !== "exact" ||
    hp.value > stats.stats.hp ||
    hp.value <= 0 ||
    (hp.full !== null && hp.full !== (hp.value === stats.stats.hp)) ||
    hp.fainted === true
  )
    return {
      status: "unsupported",
      reason: "Positive, consistent exact target HP required",
    };
  const outcomes = result.distribution.outcomes.filter(
    (o) => o.probability > 0,
  );
  const min = Math.min(...outcomes.map((o) => o.damage));
  const max = Math.max(...outcomes.map((o) => o.damage));
  try {
    return {
      status: "partial",
      min,
      max,
      hp: hp.value,
      ko: calculateKOChance(result.distribution, hp.value, input.hits)
        .probability,
      guaranteedKO: min * input.hits >= hp.value,
      guaranteedSurvival: max * input.hits < hp.value,
      outcomes,
      warnings:
        result.status === "partial"
          ? [...result.warnings, ...result.assumptions]
          : [],
    };
  } catch {
    return {
      status: "unsupported",
      reason: "KO convolution work limit exceeded",
    };
  }
}

/** Independent snapshots on ONE target. Unknown attacks invalidate the total. */
export function aggregateAttacks(attacks: Metric[]) {
  if (!attacks.length || attacks.some((a) => a.status === "unsupported"))
    return {
      status: "unsupported" as const,
      reason: "All selected attacks must be supported",
    };
  const known = attacks.filter((a) => a.status === "partial");
  const hp = known[0]?.hp;
  if (!hp || known.some((a) => a.hp !== hp))
    return {
      status: "unsupported" as const,
      reason: "Same target HP required",
    };
  let sums = new Map([[0, 1]]);
  let work = 0;
  for (const attack of known) {
    const next = new Map<number, number>();
    const total = attack.outcomes.reduce((n, o) => n + o.probability, 0);
    for (const [sum, p] of sums) {
      for (const outcome of attack.outcomes) {
        if (++work > 1_000_000)
          return {
            status: "unsupported" as const,
            reason: "Aggregate work limit exceeded",
          };
        const damage = Math.min(hp, sum + outcome.damage);
        next.set(
          damage,
          (next.get(damage) ?? 0) + (p * outcome.probability) / total,
        );
      }
    }
    sums = next;
  }
  return {
    status: "partial" as const,
    min: known.reduce((n, a) => n + a.min, 0),
    max: known.reduce((n, a) => n + a.max, 0),
    ko: Math.min(1, Math.max(0, sums.get(hp) ?? 0)),
  };
}

export function typeCoverage(master: DamageMaster, builds: Build[]) {
  return master.types.map((attack) => {
    const factors = builds.map((build) => {
      const species = master.species.find((s) => s.id === build.speciesId);
      const factors = species?.types.map((type) => attack.effectiveness[type]);
      return factors?.length &&
        factors.every((n) => n !== undefined && Number.isFinite(n) && n >= 0)
        ? factors.reduce<number>((n, f) => n * (f ?? 1), 1)
        : null;
    });
    return {
      type: attack.id,
      factors,
      weak: factors.filter((f) => f !== null && f > 1).length,
      resist: factors.filter((f) => f !== null && f > 0 && f < 1).length,
      immune: factors.filter((f) => f === 0).length,
      unknown: factors.filter((f) => f === null).length,
    };
  });
}

/** Bounded detached exploration; the UI executes this in a dedicated Worker. */
export async function planBuilds(
  masterInput: DamageMaster,
  raw: PlanningInput,
  progress: (completed: number, total: number) => void = () => {},
  yieldTask: () => Promise<void> = () => Promise.resolve(),
) {
  const master = structuredClone(masterInput);
  const input = structuredClone(raw);
  const context = contextSchema.parse(input.context);
  if (
    context.versions.engineVersion !== "m02-v2" ||
    context.versions.dataVersion !== master.dataVersion ||
    context.critical !== false
  )
    throw new RangeError("M08 requires the exact m02-v2 master tuple");
  if (
    !["hp", "atk", "def", "spa", "spd", "spe"].includes(input.axis) ||
    !["attack", "survive"].includes(input.goal) ||
    !Number.isFinite(input.probability) ||
    input.probability < 0 ||
    input.probability > 1 ||
    !Number.isInteger(input.hits) ||
    input.hits < 1 ||
    input.hits > 4 ||
    !["conditional", "unconditional"].includes(input.distribution) ||
    [input.allMoves, input.tailwind, input.foeTailwind, input.trickRoom].some(
      (x) => typeof x !== "boolean",
    ) ||
    !Array.isArray(input.allies) ||
    !Array.isArray(input.foes) ||
    input.allies.length < 1 ||
    input.allies.length > 6 ||
    input.foes.length < 1 ||
    input.foes.length > 6 ||
    !Array.isArray(input.selection) ||
    input.selection.length > 3 ||
    new Set(input.selection).size !== input.selection.length ||
    input.selection.some(
      (n) => !Number.isInteger(n) || n < 0 || n >= input.allies.length,
    )
  )
    throw new RangeError("Invalid bounded planning request");
  const rulesetId = context.versions.rulesetId;
  const normalize = (s: PlanningSide) => {
    const parsed = matchup(context, s, s, s.moveId);
    const stats = calculateStats(master, rulesetId, parsed.attacker);
    const hp = parsed.attackerState.currentHp;
    if (
      stats.status === "success" &&
      hp?.kind === "exact" &&
      (hp.value > stats.stats.hp ||
        (hp.full !== null && hp.full !== (hp.value === stats.stats.hp)) ||
        (hp.fainted !== null && hp.fainted !== (hp.value === 0)))
    )
      throw new RangeError("Inconsistent input HP");
    return hpSide(master, rulesetId, {
      ...side(parsed, "attacker"),
      moveId: s.moveId,
    });
  };
  const allies = input.allies.map(normalize);
  const foes = input.foes.map(normalize);
  const source = normalize(side(context, "attacker"));
  const speed = (s: PlanningSide, tailwind: boolean) =>
    calculateSpeed(master, rulesetId, s.build, s.state, {
      weather: context.weather as Parameters<
        typeof calculateSpeed
      >[4]["weather"],
      tailwind,
    });
  const foeSpeeds = foes.map((s) => speed(s, input.foeTailwind));
  const candidates = [];
  const total = 33 + allies.length;
  progress(0, total);
  for (let points = 0; points <= 32; points++) {
    const build = {
      ...source.build,
      statPoints:
        source.build.statPoints === null
          ? null
          : { ...source.build.statPoints, [input.axis]: points },
    };
    const candidate = hpSide(master, rulesetId, { ...source, build });
    const stats = calculateStats(master, rulesetId, build);
    const hp = candidate.state.currentHp;
    const inconsistentHp =
      stats.status === "success" &&
      hp?.kind === "exact" &&
      (hp.value > stats.stats.hp ||
        (hp.full !== null && hp.full !== (hp.value === stats.stats.hp)) ||
        (hp.fainted !== null && hp.fainted !== (hp.value === 0)));
    const effective = speed(candidate, input.tailwind);
    const relations = foeSpeeds.map((foe) =>
      effective.status !== "success" || foe.status !== "success"
        ? "unknown"
        : effective.speed === foe.speed
          ? "tie"
          : effective.speed > foe.speed !== input.trickRoom
            ? "before"
            : "after",
    );
    const targets = foes.map(
      (foe): Metric =>
        inconsistentHp
          ? { status: "unsupported", reason: "Inconsistent candidate HP" }
          : metric(
              master,
              input,
              input.goal === "attack"
                ? matchup(context, candidate, foe, candidate.moveId)
                : matchup(context, foe, candidate, foe.moveId),
            ),
    );
    const decisions = targets.map((m) => {
      if (m.status === "unsupported") return "unknown";
      const probability = input.goal === "attack" ? m.ko : 1 - m.ko;
      const certain =
        input.goal === "attack" ? m.guaranteedKO : m.guaranteedSurvival;
      const passed =
        input.probability === 1 ? certain : probability >= input.probability;
      return passed ? "met" : "not-met";
    });
    candidates.push({
      points,
      stats,
      speed: effective,
      relations,
      targets,
      decision: decisions.includes("not-met")
        ? "not-met"
        : decisions.includes("unknown")
          ? "unknown"
          : "met",
      bulk:
        stats.status === "success"
          ? {
              physical: stats.stats.hp * stats.stats.def,
              special: stats.stats.hp * stats.stats.spd,
            }
          : null,
    });
    progress(points + 1, total);
    await yieldTask();
  }
  const matrix = [];
  const selectedMetrics: Metric[][] = foes.map(() => []);
  for (const [a, ally] of allies.entries()) {
    const species = master.species.find((s) => s.id === ally.build.speciesId);
    const moves = (
      input.allMoves ? (species?.learnset ?? []) : ally.build.moves
    ).filter(
      (id) => master.moves.find((m) => m.id === id)?.category !== "status",
    );
    if (moves.length > 512) throw new RangeError("Too many legal moves");
    for (const [d, foe] of foes.entries()) {
      for (const moveId of moves) {
        const attacker = input.allMoves
          ? {
              ...ally,
              build: { ...ally.build, moves: [showdownIdSchema.parse(moveId)] },
            }
          : ally;
        const original = calculateStats(master, rulesetId, ally.build);
        matrix.push({
          ally: a,
          foe: d,
          moveId,
          result:
            original.status === "success"
              ? metric(master, input, matchup(context, attacker, foe, moveId))
              : {
                  status: "unsupported" as const,
                  reason: original.reasons.join(" / "),
                },
        });
      }
      if (input.selection.includes(a))
        selectedMetrics[d]?.push(
          metric(master, input, matchup(context, ally, foe, ally.moveId)),
        );
    }
    progress(34 + a, total);
    await yieldTask();
  }
  const ranking = [
    ...allies.map((s, index) => ({
      side: "ally",
      index,
      result: speed(s, input.tailwind),
    })),
    ...foeSpeeds.map((result, index) => ({ side: "foe", index, result })),
  ].sort((a, b) => {
    if (a.result.status !== "success")
      return b.result.status === "success" ? 1 : 0;
    if (b.result.status !== "success") return -1;
    return (b.result.speed - a.result.speed) * (input.trickRoom ? -1 : 1);
  });
  const firstMet = candidates.findIndex((c) => c.decision === "met");
  const firstBefore = candidates.findIndex((c) =>
    c.relations.every((r) => r === "before"),
  );
  return {
    versions: context.versions,
    candidates,
    matrix,
    ranking,
    minimumPoints:
      firstMet >= 0 &&
      !candidates.slice(0, firstMet).some((c) => c.decision === "unknown")
        ? firstMet
        : null,
    minimumSpeedPoints:
      firstBefore >= 0 &&
      !candidates
        .slice(0, firstBefore)
        .some((c) => c.relations.includes("unknown"))
        ? firstBefore
        : null,
    coverage: typeCoverage(
      master,
      allies.map((s) => s.build),
    ),
    selectedCoverage: typeCoverage(
      master,
      input.selection
        .map((i) => allies[i]?.build)
        .filter((b): b is Build => !!b),
    ),
    aggregate: selectedMetrics.map(aggregateAttacks),
  };
}
export type PlanningReport = Awaited<ReturnType<typeof planBuilds>>;
