import type { DamageMaster } from "../../../packages/battle-engine/src/damage";
import { calculateStats } from "../../../packages/battle-engine/src/stats";
import {
  type Battle,
  type BattleMember,
  battleContext,
  battleSchema,
} from "../../../packages/domain/src/battle";
import {
  type Build,
  buildSchema,
  type CalculationResult,
  type Context,
} from "../../../packages/domain/src/index";

export type BattleCalculation = {
  side: "own" | "opponent";
  moveId: string;
  critical: boolean;
  context: Context;
};

export function opponentBaselineFromMember(
  master: DamageMaster,
  member: BattleMember,
): Build {
  const species = master.species.find((row) => row.id === member.speciesId);
  if (!species) throw new TypeError("Opponent species unavailable");
  return buildSchema.parse({
    schemaVersion: 1,
    revision: 0,
    id: member.id,
    speciesId: member.speciesId,
    level: 50,
    stats: { hp: 0, atk: 0, def: 0, spa: 0, spd: 0, spe: 0 },
    statPoints: { hp: 0, atk: 0, def: 0, spa: 0, spd: 0, spe: 0 },
    natureId: "hardy",
    abilityId: member.revealed.abilityId ?? species.abilities[0] ?? null,
    itemId:
      typeof member.revealed.itemId === "object" &&
      member.revealed.itemId !== null
        ? null
        : member.revealed.itemId,
    moves: member.revealed.moves.length
      ? member.revealed.moves
      : species.learnset.slice(0, 4),
  });
}

/** A visible, calculation-only baseline. Never written back to a member. */
export function opponentBaseline(
  master: DamageMaster,
  battle: Battle,
  id: string,
): Build {
  const member = battle.opponent.find((row) => row?.id === id);
  if (!member) throw new TypeError("Opponent unavailable");
  return opponentBaselineFromMember(master, member);
}

export type CalculationTargets = { own: string; opponent: string };

export function resolveCalculationTargets(
  battle: Battle,
  targets: CalculationTargets,
): CalculationTargets {
  return {
    own: battle.own.some((row) => row?.id === targets.own) ? targets.own : "",
    opponent: battle.opponent.some((row) => row?.id === targets.opponent)
      ? targets.opponent
      : "",
  };
}

export type BattleSelectionEntry = {
  member: BattleMember;
  slot: number;
  order: number | null;
  lead: boolean;
};

export function battleSelectionEntries(
  members: readonly (BattleMember | null)[],
): BattleSelectionEntry[] {
  return members
    .flatMap((member, index) =>
      member
        ? [
            {
              member,
              slot: index + 1,
              order: member.selection.order,
              lead:
                member.selection.status === "selected" &&
                member.selection.order === 1,
            },
          ]
        : [],
    )
    .sort((left, right) => {
      const leftSelected = left.member.selection.status === "selected";
      const rightSelected = right.member.selection.status === "selected";
      if (leftSelected !== rightSelected) return leftSelected ? -1 : 1;
      if (leftSelected) {
        if (left.order === null && right.order !== null) return 1;
        if (left.order !== null && right.order === null) return -1;
        if (left.order !== null && right.order !== null)
          return left.order - right.order;
      }
      return left.slot - right.slot;
    });
}

export function battleCalculations(
  master: DamageMaster,
  input: Battle,
  opponent: Build,
  expand: boolean,
  targets?: CalculationTargets,
): BattleCalculation[] {
  const battle = battleSchema.parse(input);
  if (master.dataVersion !== battle.versions.dataVersion)
    throw new TypeError("Catalog version mismatch");
  if (!battle.latest) return [];
  const own = battle.own.find(
    (row) => row?.id === (targets?.own ?? battle.latest?.activeSlots.own[0]),
  );
  const other = battle.opponent.find(
    (row) =>
      row?.id === (targets?.opponent ?? battle.latest?.activeSlots.opponent[0]),
  );
  if (!own?.startBuild || !other) return [];
  if (opponent.id !== other.id || opponent.speciesId !== other.speciesId)
    throw new TypeError("Stale opponent assumption");
  const ownSpecies = master.species.find(
    (row) => row.id === own.startBuild?.speciesId,
  );
  const otherSpecies = master.species.find((row) => row.id === other.speciesId);
  if (!ownSpecies || !otherSpecies)
    throw new TypeError("Catalog species unavailable");
  const moves = expand
    ? [...other.revealed.moves, ...otherSpecies.learnset]
    : other.revealed.moves;
  const result: BattleCalculation[] = [];
  for (const side of ["own", "opponent"] as const) {
    for (const moveId of new Set(
      side === "own" ? own.startBuild.moves : moves,
    )) {
      for (const critical of [false, true]) {
        const attacker =
          side === "own"
            ? own.startBuild
            : { ...opponent, moves: [moveId as Build["moves"][number]] };
        const defender = side === "own" ? opponent : own.startBuild;
        const context = battleContext(
          battle,
          side === "own" ? own.id : other.id,
          side === "own" ? other.id : own.id,
          { attacker, defender, moveId, critical },
        );
        context.weather ??= "none" as Context["weather"];
        context.terrain ??= "none" as Context["terrain"];
        for (const position of ["attacker", "defender"] as const) {
          const state = context[`${position}State`];
          const build = context[position];
          const member = build.id === own.id ? own : other;
          const stats = calculateStats(
            master,
            battle.versions.rulesetId,
            build,
          );
          const maxHp = battle.latest?.pokemon.find(
            (row) => row.pokemonId === build.id,
          )?.maxHp;
          if (
            maxHp != null &&
            stats.status === "success" &&
            maxHp !== stats.stats.hp
          )
            throw new TypeError(
              `${build.id === own.id ? "自分" : "相手"}の入力最大HP ${maxHp} と計算用構築の最大HP ${stats.stats.hp} が一致しません。最大HPまたは計算用構築を修正してください。`,
            );
          // These defaults are assumptions only; unknown facts remain null in battle.
          state.ranks = Object.fromEntries(
            Object.entries(state.ranks).map(([key, value]) => [
              key,
              value ?? 0,
            ]),
          ) as typeof state.ranks;
          state.status ??= "healthy";
          state.abilityId ??= member.revealed.abilityId ?? build.abilityId;
          if (state.itemId && typeof state.itemId === "object") {
            const revealed = member.revealed.itemId;
            state.itemId =
              revealed !== null && typeof revealed === "object"
                ? build.itemId
                : revealed;
          }
          if (state.currentHp === null && stats.status === "success")
            state.currentHp = {
              kind: "exact",
              value: stats.stats.hp,
              full: true,
              fainted: false,
            };
        }
        for (const screens of [
          context.attackerScreens,
          context.defenderScreens,
        ]) {
          screens.reflect ??= false;
          screens.lightScreen ??= false;
          screens.auroraVeil ??= false;
        }
        result.push({ side, moveId, critical, context });
      }
    }
  }
  return result;
}

/** Each snapshot owns its Worker. Cancellation invalidates queued completions. */
export function createBattleCalculationRunner(
  launch: () => {
    run: (
      requests: unknown[],
    ) => Promise<{ status: string; results: CalculationResult[] }>;
    dispose: () => void;
  },
  publish: (results: CalculationResult[] | null, failed: boolean) => void,
) {
  let generation = 0;
  let host: ReturnType<typeof launch> | undefined;
  function cancel() {
    generation++;
    host?.dispose();
    host = undefined;
  }
  return {
    cancel,
    async run(rows: BattleCalculation[]) {
      cancel();
      const token = generation;
      publish(null, false);
      if (!rows.length) return;
      try {
        const requests = rows.map((row) => ({
          protocolVersion: 1,
          requestId: crypto.randomUUID(),
          revision: 0,
          versions: {
            ...row.context.versions,
            inferenceVersion: "m05",
            metaVersion: null,
          },
          kind: "calculate",
          payload: structuredClone(row.context),
        }));
        host = launch();
        const results: CalculationResult[] = [];
        for (let offset = 0; offset < requests.length; offset += 144) {
          if (token !== generation) return;
          const batch = requests.slice(offset, offset + 144);
          const response = await host.run(batch);
          if (token !== generation) return;
          if (
            response.status !== "completed" ||
            response.results.length !== batch.length
          ) {
            publish(null, true);
            return;
          }
          results.push(...response.results);
        }
        publish(results, false);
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
