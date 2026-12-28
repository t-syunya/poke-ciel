import type { DamageMaster } from "../../../packages/battle-engine/src/damage";
import {
  type Battle,
  type BattleMember,
  battleSchema,
} from "../../../packages/domain/src/battle";
import type { Context } from "../../../packages/domain/src/index";
import { opponentBaselineFromMember } from "./battleCalculationModel";
import { calculationSide, type FreeDraft } from "./freeCalculationModel";

export const LATEST_ENGINE_VERSION = "m02-v2" as const;
export type HistoryCalculationRole = "recorded" | "latest";
export type HistoryCalculationTargets = { own: string; opponent: string };
export type HistoryTarget = { id: string; speciesId: string; slot: number };

const historyCalculationDiagnostics = {
  recordedVersionMismatch: "当時版のカタログ版が記録と一致しません",
  rulesetUnavailable: "対象版のルールがカタログにありません",
  targetUnavailable: "履歴から計算対象を特定できません",
  ownSpeciesUnavailable: "履歴の自分側種族が対象版のカタログにありません",
  opponentSpeciesUnavailable: "履歴の相手側種族が対象版のカタログにありません",
} as const;
const knownHistoryCalculationDiagnostics = new Set<string>(
  Object.values(historyCalculationDiagnostics),
);

export function knownHistoryCalculationDiagnostic(
  reason: unknown,
): string | undefined {
  return reason instanceof Error &&
    knownHistoryCalculationDiagnostics.has(reason.message)
    ? reason.message
    : undefined;
}

function orderedTargets(
  members: (BattleMember | null)[],
  eligible: (member: BattleMember) => boolean,
): HistoryTarget[] {
  const present = members.flatMap((member, index) =>
    member !== null && eligible(member)
      ? [{ member, slot: index + 1, order: member.selection.order ?? 99 }]
      : [],
  );
  const selected = present
    .filter(({ member }) => member.selection.status === "selected")
    .sort((left, right) => left.order - right.order);
  const remaining = present.filter(
    ({ member }) => member.selection.status !== "selected",
  );
  return [...selected, ...remaining].map(({ member, slot }) => ({
    slot,
    id: member.id,
    speciesId: member.speciesId,
  }));
}

export function historyCalculationTargets(input: Battle) {
  const battle = battleSchema.parse(input);
  const own = orderedTargets(
    battle.own,
    (member) => member.startBuild !== null,
  );
  const opponent = orderedTargets(battle.opponent, () => true);
  return {
    own,
    opponent,
    initial: {
      own: own[0]?.id ?? "",
      opponent: opponent[0]?.id ?? "",
    } satisfies HistoryCalculationTargets,
  };
}

export function historyOpponentAssumptions(member: BattleMember | null) {
  if (!member) return [];
  const assumptions = [
    "計算用の仮定（履歴の判明情報ではありません）: 相手はレベル50・配分0・がんばりや。両欄ともランク0・状態異常なし・壁・天候・フィールドなし。",
  ];
  if (!member.revealed.abilityId)
    assumptions.push(
      "相手の特性は未判明のため、対象版カタログの先頭候補を計算に使います。",
    );
  if (!member.revealed.moves.length)
    assumptions.push(
      "相手の技は未判明のため、対象版カタログの習得技先頭4件を計算に使います。",
    );
  if (
    typeof member.revealed.itemId === "object" &&
    member.revealed.itemId !== null
  )
    assumptions.push(
      "相手の持ち物は未判明のため、計算用に「なし」として補います。判明した「なし」とは区別してください。",
    );
  return assumptions;
}

/** Build a detached calculation copy from persisted history data only.
 * Temporary observations and expired inference results are never consulted. */
export function historyCalculationDraft(
  input: Battle,
  master: DamageMaster,
  role: HistoryCalculationRole,
  targets: HistoryCalculationTargets,
): FreeDraft {
  const battle = battleSchema.parse(input);
  if (role === "recorded" && master.dataVersion !== battle.versions.dataVersion)
    throw new TypeError(historyCalculationDiagnostics.recordedVersionMismatch);
  const versions: Context["versions"] =
    role === "recorded"
      ? { ...battle.versions }
      : {
          rulesetId: battle.versions.rulesetId,
          dataVersion: master.dataVersion,
          engineVersion: LATEST_ENGINE_VERSION,
        };
  if (!master.rulesets.some((rule) => rule.id === versions.rulesetId))
    throw new TypeError(historyCalculationDiagnostics.rulesetUnavailable);
  const own = battle.own.find(
    (member) =>
      member !== null &&
      member.id === targets.own &&
      member.startBuild !== null,
  );
  const other = battle.opponent.find(
    (member) => member !== null && member.id === targets.opponent,
  );
  const ownBuild = own?.startBuild;
  if (!ownBuild || !other)
    throw new TypeError(historyCalculationDiagnostics.targetUnavailable);
  if (!master.species.some((row) => row.id === ownBuild.speciesId))
    throw new TypeError(historyCalculationDiagnostics.ownSpeciesUnavailable);
  if (!master.species.some((row) => row.id === other.speciesId))
    throw new TypeError(
      historyCalculationDiagnostics.opponentSpeciesUnavailable,
    );
  const opponent = opponentBaselineFromMember(master, other);
  return {
    versions,
    attacker: calculationSide(ownBuild),
    defender: calculationSide(opponent),
    weather: "none",
    terrain: "none",
  };
}
