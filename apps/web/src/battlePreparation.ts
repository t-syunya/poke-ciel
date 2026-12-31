import {
  activateBattle,
  type Battle,
  battleSchema,
  prepareBattle,
} from "../../../packages/domain/src/battle";
import {
  type BattleEditor,
  parseBattleEditor,
} from "../../../packages/domain/src/battle-editor";
import {
  individualSchema,
  partySchema,
  uuidSchema,
} from "../../../packages/domain/src/index";
import { checkTeam } from "../../../packages/master/src/catalog.mjs";
import type { SyncSession } from "../../../packages/sync/src/session.mjs";
import type { BattleCatalog } from "./BattleCalculation";
import { battleCalculations, opponentBaseline } from "./battleCalculationModel";

export type BattleWorkspaceInitialState = {
  saved: {
    id: string;
    sequence: number;
    editor: BattleEditor;
  };
  catalog: BattleCatalog;
};

export function activateSelectedBattle(input: unknown): Battle {
  const battle = battleSchema.parse(input);
  if (battle.status !== "preparing")
    throw new TypeError("Preparing battle required");
  const latest = battle.latest;
  if (!latest) throw new TypeError("Battle state unavailable");
  const starter = battle.own.find(
    (member) =>
      member?.selection.status === "selected" && member.selection.order === 1,
  );
  if (!starter) throw new TypeError("Starting member unavailable");
  const opponentId =
    battle.opponent.find(
      (member) =>
        member?.selection.status === "selected" && member.selection.order === 1,
    )?.id ?? battle.opponent.find((member) => member !== null)?.id;
  const opponent =
    latest.activeSlots.opponent.length > 0
      ? latest.activeSlots.opponent
      : opponentId
        ? [opponentId]
        : [];
  return activateBattle({
    ...battle,
    latest: {
      ...latest,
      activeSlots: { own: [starter.id], opponent },
    },
  });
}

export function prepareInitialBattle(
  input: unknown,
  catalog: BattleCatalog,
): BattleWorkspaceInitialState {
  if (!input || typeof input !== "object" || Array.isArray(input))
    throw new TypeError("Invalid saved battle");
  const row = input as Record<string, unknown>;
  if (
    Object.keys(row).sort().join(",") !== "editor,id,sequence" ||
    typeof row.sequence !== "number" ||
    !Number.isSafeInteger(row.sequence) ||
    row.sequence < 0
  )
    throw new TypeError("Invalid saved battle");
  const id = uuidSchema.parse(row.id);
  const editor = parseBattleEditor(row.editor);
  if (editor.battle.id !== id) throw new TypeError("Battle identity mismatch");
  const saved = { id, sequence: row.sequence, editor };
  const battle = saved.editor.battle;
  const latest = battle.latest;
  if (!latest) throw new TypeError("Battle state unavailable");
  if (battle.versions.engineVersion !== "m02-v2")
    throw new TypeError("Engine unavailable");
  if (catalog.dataVersion !== battle.versions.dataVersion)
    throw new TypeError("Catalog version mismatch");
  const ownTarget = latest.pokemon.find(
    (target) => target.pokemonId === latest.activeSlots.own[0],
  );
  const opponentTarget = latest.pokemon.find(
    (target) => target.pokemonId === latest.activeSlots.opponent[0],
  );
  if (ownTarget?.maxHp == null || opponentTarget?.maxHp == null)
    throw new TypeError("Battle target HP unavailable");
  const opponentId = opponentTarget.pokemonId;
  const baseline = opponentBaseline(catalog, battle, opponentId);
  if (!battleCalculations(catalog, battle, baseline, false).length)
    throw new TypeError("Battle target unavailable");
  return { saved, catalog: structuredClone(catalog) };
}

/** Read through the authenticated session and pin all data before capturing.
 * Confirm the start copy before exposing an editable battle. */
export async function prepareSessionBattle(
  session: Pick<
    SyncSession,
    | "owner"
    | "generation"
    | "loadCollection"
    | "loadCatalog"
    | "confirmBattleStart"
    | "listLocalBattles"
  >,
  partyId: string,
  options: Parameters<typeof prepareBattle>[4],
  storage: Pick<
    Storage,
    "getItem" | "setItem" | "removeItem"
  > = globalThis.localStorage,
) {
  const owner = session.owner;
  const generation = session.generation;
  const assertCurrent = () => {
    if (!owner || session.owner !== owner || session.generation !== generation)
      throw new Error("Session changed");
  };
  assertCurrent();
  const key = `poke-ciel-battle-start-v1:${JSON.stringify([owner, partyId])}`;
  const unfinished = storage.getItem(key);
  const remembered =
    unfinished === null ? null : battleSchema.parse(JSON.parse(unfinished));
  if (remembered && remembered.partyId !== partyId)
    throw new TypeError("Party reference mismatch");
  const confirm = async (battle: ReturnType<typeof prepareBattle>) => {
    // Retain the original copy independently of outbox acknowledgements until
    // the editor is durable, including failures before the outbox is written.
    const copy = JSON.stringify(battle);
    storage.setItem(key, copy);
    await session.confirmBattleStart(battle);
    assertCurrent();
    return () => {
      assertCurrent();
      if (storage.getItem(key) === copy) storage.removeItem(key);
    };
  };
  const pending = remembered
    ? null
    : (await session.listLocalBattles()).find(
        (row) =>
          row.status === "pending" &&
          row.payload.revision === 0 &&
          row.payload.status === "preparing" &&
          row.payload.kind === "battle" &&
          row.payload.partyId === partyId,
      );
  assertCurrent();
  const previous = remembered ?? pending?.payload;
  if (previous) {
    const battle = previous;
    if (battle.kind !== "battle") throw new Error("Battle required");
    const complete = await confirm(battle);
    const catalog = await session.loadCatalog(battle.versions.dataVersion);
    assertCurrent();
    if (catalog.dataVersion !== battle.versions.dataVersion)
      throw new TypeError("Catalog version mismatch");
    return { battle, catalog, complete };
  }
  const loaded = await session.loadCollection(partyId);
  assertCurrent();
  const party = partySchema.parse(loaded.payload);
  if (
    loaded.resourceId !== partyId ||
    party.id !== partyId ||
    loaded.revision !== party.revision
  )
    throw new TypeError("Party reference mismatch");
  if (party.engineVersion !== "m02-v2")
    throw new TypeError("Engine unavailable");
  const catalog = await session.loadCatalog(party.dataVersion);
  assertCurrent();
  if (catalog.dataVersion !== party.dataVersion)
    throw new TypeError("Catalog version mismatch");
  const individuals = await Promise.all(
    [...new Set(party.slots.filter((id) => id !== null))].map(async (id) => {
      assertCurrent();
      const row = await session.loadCollection(id);
      assertCurrent();
      const individual = individualSchema.parse(row.payload);
      if (
        row.resourceId !== id ||
        individual.id !== id ||
        row.revision !== individual.revision
      )
        throw new TypeError("Individual reference mismatch");
      return individual;
    }),
  );
  assertCurrent();
  const battle = prepareBattle(
    party,
    individuals,
    {
      rulesetId: party.rulesetId,
      dataVersion: party.dataVersion,
      engineVersion: party.engineVersion,
    },
    (rule, builds) => checkTeam(catalog.master, rule, builds),
    options,
  );
  const complete = await confirm(battle);
  return { battle, catalog, complete };
}
