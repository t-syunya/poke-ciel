import {
  battleSchema,
  prepareBattle,
} from "../../../packages/domain/src/battle";
import {
  individualSchema,
  partySchema,
} from "../../../packages/domain/src/index";
import { checkTeam } from "../../../packages/master/src/catalog.mjs";
import type { SyncSession } from "../../../packages/sync/src/session.mjs";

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
