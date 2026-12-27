import type { Battle } from "../../domain/src/battle.ts";
import type { ShowdownId, UUID } from "../../domain/src/index.ts";
import { searchHistory } from "./search.ts";

function buildIdentity(battle: Pick<Battle, "partyId" | "partyRevision">) {
  const partyId = battle.partyId.toLowerCase() as UUID;
  return { partyId, key: `${partyId}:${battle.partyRevision}` };
}

export type BuildOutcomeSummary = {
  partyId: UUID;
  partyRevision: number;
  total: number;
  wins: number;
  losses: number;
  draws: number;
  unknown: number;
  decided: number;
  winRate: number | null;
};

export function summarizeBuildOutcomes(
  input: readonly Battle[],
): BuildOutcomeSummary[] {
  const summaries = new Map<string, BuildOutcomeSummary>();
  for (const battle of searchHistory(input)) {
    const { partyId, key } = buildIdentity(battle);
    let summary = summaries.get(key);
    if (!summary) {
      summary = {
        partyId,
        partyRevision: battle.partyRevision,
        total: 0,
        wins: 0,
        losses: 0,
        draws: 0,
        unknown: 0,
        decided: 0,
        winRate: null,
      };
      summaries.set(key, summary);
    }
    summary.total++;
    const outcome = battle.result?.outcome ?? "unknown";
    if (outcome === "win") summary.wins++;
    else if (outcome === "loss") summary.losses++;
    else if (outcome === "draw") summary.draws++;
    else summary.unknown++;
    summary.decided = summary.wins + summary.losses;
    summary.winRate = summary.decided ? summary.wins / summary.decided : null;
  }
  return [...summaries.values()].sort(
    (left, right) =>
      left.partyId.localeCompare(right.partyId) ||
      left.partyRevision - right.partyRevision,
  );
}

export type BuildSelectionMemberSummary = {
  slot: number;
  selected: number;
  notSelected: number;
  unknown: number;
  selectionRate: number | null;
};

export type BuildSelectionCombinationSummary = {
  slots: number[];
  count: number;
  selectionRate: number | null;
};

export type BuildSelectionSummary = {
  partyId: UUID;
  partyRevision: number;
  total: number;
  known: number;
  unknown: number;
  members: BuildSelectionMemberSummary[];
  combinations: BuildSelectionCombinationSummary[];
};

type SelectionAccumulator = {
  partyId: UUID;
  partyRevision: number;
  total: number;
  known: number;
  unknown: number;
  members: Map<number, BuildSelectionMemberSummary>;
  combinations: Map<string, { slots: number[]; count: number }>;
};

function compareSlots(left: readonly number[], right: readonly number[]) {
  const shared = Math.min(left.length, right.length);
  for (let index = 0; index < shared; index++) {
    const difference = (left[index] ?? 0) - (right[index] ?? 0);
    if (difference) return difference;
  }
  return left.length - right.length;
}

export type EncounteredBuildSummary = {
  speciesIds: ShowdownId[];
  count: number;
};

export function summarizeEncounteredBuilds(
  input: readonly Battle[],
): EncounteredBuildSummary[] {
  const summaries = new Map<string, EncounteredBuildSummary>();
  for (const battle of searchHistory(input)) {
    if (battle.opponent.some((member) => member === null)) continue;
    const speciesIds = battle.opponent
      .flatMap((member) => (member ? [member.speciesId] : []))
      .sort();
    const key = speciesIds.join(",");
    const summary = summaries.get(key);
    if (summary) summary.count++;
    else summaries.set(key, { speciesIds, count: 1 });
  }
  return [...summaries.values()].sort((left, right) =>
    left.speciesIds.join(",").localeCompare(right.speciesIds.join(",")),
  );
}

export type RevealedInfoSummary = {
  total: number;
  moves: { id: ShowdownId; count: number }[];
  abilities: { id: ShowdownId; count: number }[];
  items: { id: ShowdownId; count: number }[];
  unrecorded: { moves: number; abilities: number; items: number };
  noItem: number;
};

function summarizeRevealedCounts(counts: Map<ShowdownId, number>) {
  return [...counts]
    .map(([id, count]) => ({ id, count }))
    .sort((left, right) => left.id.localeCompare(right.id));
}

export function summarizeRevealedInfo(
  input: readonly Battle[],
): RevealedInfoSummary {
  const moves = new Map<ShowdownId, number>();
  const abilities = new Map<ShowdownId, number>();
  const items = new Map<ShowdownId, number>();
  const unrecorded = { moves: 0, abilities: 0, items: 0 };
  let total = 0;
  let noItem = 0;
  const add = (counts: Map<ShowdownId, number>, id: ShowdownId) =>
    counts.set(id, (counts.get(id) ?? 0) + 1);
  for (const battle of searchHistory(input)) {
    for (const member of battle.opponent) {
      if (!member) continue;
      total++;
      const revealed = member.revealed;
      if (revealed.moves.length === 0) unrecorded.moves++;
      else for (const moveId of revealed.moves) add(moves, moveId);
      if (revealed.abilityId === null) unrecorded.abilities++;
      else add(abilities, revealed.abilityId);
      if (revealed.itemId === null) noItem++;
      else if (typeof revealed.itemId === "string") add(items, revealed.itemId);
      else unrecorded.items++;
    }
  }
  return {
    total,
    moves: summarizeRevealedCounts(moves),
    abilities: summarizeRevealedCounts(abilities),
    items: summarizeRevealedCounts(items),
    unrecorded,
    noItem,
  };
}

export function summarizeBuildSelections(
  input: readonly Battle[],
): BuildSelectionSummary[] {
  const summaries = new Map<string, SelectionAccumulator>();
  for (const battle of searchHistory(input)) {
    const { partyId, key } = buildIdentity(battle);
    let summary = summaries.get(key);
    if (!summary) {
      summary = {
        partyId,
        partyRevision: battle.partyRevision,
        total: 0,
        known: 0,
        unknown: 0,
        members: new Map(),
        combinations: new Map(),
      };
      summaries.set(key, summary);
    }
    summary.total++;
    const selected: number[] = [];
    let hasMember = false;
    let complete = true;
    for (const [index, member] of battle.own.entries()) {
      if (!member) continue;
      hasMember = true;
      const slot = index + 1;
      let counts = summary.members.get(slot);
      if (!counts) {
        counts = {
          slot,
          selected: 0,
          notSelected: 0,
          unknown: 0,
          selectionRate: null,
        };
        summary.members.set(slot, counts);
      }
      if (member.selection.status === "selected") {
        counts.selected++;
        selected.push(slot);
      } else if (member.selection.status === "not-selected") {
        counts.notSelected++;
      } else {
        counts.unknown++;
        complete = false;
      }
    }
    if (!hasMember || !complete) {
      summary.unknown++;
      continue;
    }
    summary.known++;
    const combinationKey = selected.join(",");
    const combination = summary.combinations.get(combinationKey);
    if (combination) combination.count++;
    else
      summary.combinations.set(combinationKey, { slots: selected, count: 1 });
  }
  return [...summaries.values()]
    .sort(
      (left, right) =>
        left.partyId.localeCompare(right.partyId) ||
        left.partyRevision - right.partyRevision,
    )
    .map((summary) => ({
      partyId: summary.partyId,
      partyRevision: summary.partyRevision,
      total: summary.total,
      known: summary.known,
      unknown: summary.unknown,
      members: [...summary.members.values()]
        .sort((left, right) => left.slot - right.slot)
        .map((member) => {
          const known = member.selected + member.notSelected;
          return {
            ...member,
            selectionRate: known ? member.selected / known : null,
          };
        }),
      combinations: [...summary.combinations.values()]
        .sort((left, right) => compareSlots(left.slots, right.slots))
        .map((combination) => ({
          ...combination,
          selectionRate: summary.known
            ? combination.count / summary.known
            : null,
        })),
    }));
}
