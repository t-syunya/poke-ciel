import {
  type Battle,
  battleSchema,
  checkBattleStart,
} from "../../../../packages/domain/src/battle";
import {
  assertBattleTransition,
  type BattleEditor,
  createBattleEditor,
  parseBattleEditor,
} from "../../../../packages/domain/src/battle-editor";
import { uuidSchema } from "../../../../packages/domain/src/index";
import { checkTeam } from "../../../../packages/master/src/catalog.mjs";
import battleFixture from "./battles-v1.mjs";
import {
  createDemoBattleCatalogEnvelope,
  validateDemoBattleCatalog,
} from "./catalog";

export type DemoLocalBattle = {
  id: string;
  sequence: number;
  editor: BattleEditor;
};

export type DemoBattleStore = {
  list(): Promise<DemoLocalBattle[]>;
  load(id: string): Promise<DemoLocalBattle | null>;
  reset(id: string): Promise<DemoLocalBattle>;
  loadCatalog(
    version: string,
  ): Promise<Awaited<ReturnType<typeof createDemoBattleCatalogEnvelope>>>;
  save(
    id: string,
    expectedSequence: number | null,
    input: unknown,
  ): Promise<DemoLocalBattle>;
  close(): void;
};

export async function validateDemoBattles(
  inputs: unknown,
  catalogInput: unknown,
): Promise<Battle[]> {
  const catalog = await validateDemoBattleCatalog(catalogInput);
  return validateBattleList(inputs, catalog);
}

async function validateBattleList(
  inputs: unknown,
  catalog: Awaited<ReturnType<typeof validateDemoBattleCatalog>>,
): Promise<Battle[]> {
  const abilityIds = new Set(catalog.abilities.map(({ id }) => id));
  const itemIds = new Set(catalog.items.map(({ id }) => id));
  if (!Array.isArray(inputs) || inputs.length === 0)
    throw new TypeError("Invalid demo battle data");
  const battles = inputs.map((input) => battleSchema.parse(input));
  if (
    new Set(battles.map((battle) => battle.id.toLowerCase())).size !==
    battles.length
  )
    throw new TypeError("Invalid demo battle data");
  for (const battle of battles) {
    if (battle.versions.dataVersion !== catalog.dataVersion)
      throw new TypeError("Invalid demo battle data");
    const activeSize = battle.status === "active" ? 1 : 0;
    if (
      !battle.latest ||
      battle.status === "finished" ||
      battle.latest.activeSlots.own.length !== activeSize ||
      battle.latest.activeSlots.opponent.length !== activeSize
    )
      throw new TypeError("Invalid demo battle data");
    const legal = checkBattleStart(battle, (rulesetId, builds) =>
      checkTeam(catalog, rulesetId, builds),
    );
    if (legal.status !== "legal")
      throw new TypeError("Invalid demo battle data");
    for (const [side, members] of [
      ["own", battle.own],
      ["opponent", battle.opponent],
    ] as const) {
      for (const member of members) {
        if (!member) continue;
        const species = catalog.species.find(
          (candidate) => candidate.id === member.speciesId,
        );
        if (
          !species ||
          member.revealed.moves.some(
            (moveId) => !species.learnset.includes(moveId),
          ) ||
          (side === "opponent" && member.revealed.moves.length === 0) ||
          (member.revealed.abilityId !== null &&
            (!species.abilities.includes(member.revealed.abilityId) ||
              !abilityIds.has(member.revealed.abilityId))) ||
          (typeof member.revealed.itemId === "string" &&
            !itemIds.has(member.revealed.itemId))
        )
          throw new TypeError("Invalid demo battle data");
      }
    }
    for (const pokemon of battle.latest.pokemon) {
      if (
        (pokemon.state.abilityId !== null &&
          !abilityIds.has(pokemon.state.abilityId)) ||
        (typeof pokemon.state.itemId === "string" &&
          !itemIds.has(pokemon.state.itemId))
      )
        throw new TypeError("Invalid demo battle data");
    }
  }
  return battles;
}

export async function createDemoBattleStore(): Promise<DemoBattleStore> {
  const catalog = await createDemoBattleCatalogEnvelope().catch(() => {
    throw new TypeError("Invalid demo battle data");
  });
  const battles = await validateBattleList(
    battleFixture,
    catalog.master as Awaited<ReturnType<typeof validateDemoBattleCatalog>>,
  );
  const initialRows = new Map<string, DemoLocalBattle>(
    battles.map((battle) => [
      battle.id,
      { id: battle.id, sequence: 0, editor: createBattleEditor(battle) },
    ]),
  );
  const rows = new Map(
    [...initialRows].map(([id, row]) => [id, structuredClone(row)]),
  );
  let closed = false;
  const assertOpen = () => {
    if (closed) throw new Error("Demo battle store closed");
  };
  return {
    async list() {
      assertOpen();
      return structuredClone([...rows.values()]);
    },
    async load(id) {
      const battleId = uuidSchema.parse(id);
      assertOpen();
      const row = rows.get(battleId);
      return row ? structuredClone(row) : null;
    },
    async reset(id) {
      const battleId = uuidSchema.parse(id);
      assertOpen();
      const row = initialRows.get(battleId);
      if (!row) throw new TypeError("Demo battle required");
      rows.set(battleId, structuredClone(row));
      return structuredClone(row);
    },
    async loadCatalog(version) {
      assertOpen();
      if (version !== catalog.dataVersion)
        throw new TypeError("Demo catalog version mismatch");
      return structuredClone(catalog);
    },
    async save(id, expectedSequence, input) {
      const battleId = uuidSchema.parse(id);
      const editor = parseBattleEditor(input);
      if (editor.battle.id !== battleId)
        throw new TypeError("Battle identity mismatch");
      if (
        expectedSequence !== null &&
        (!Number.isSafeInteger(expectedSequence) || expectedSequence < 0)
      )
        throw new TypeError("Invalid local sequence");
      assertOpen();
      const saved = rows.get(battleId);
      if ((saved?.sequence ?? null) !== expectedSequence)
        throw new Error("Local battle conflict");
      if (
        saved &&
        JSON.stringify(saved.editor.battle) !== JSON.stringify(editor.battle)
      )
        assertBattleTransition(saved.editor.battle, editor.battle);
      if (saved && saved.editor.battle.revision !== editor.battle.revision)
        throw new TypeError("Local edit cannot acknowledge a revision");
      const sequence = expectedSequence === null ? 0 : expectedSequence + 1;
      if (!Number.isSafeInteger(sequence))
        throw new TypeError("Local sequence overflow");
      const row = { id: battleId, sequence, editor };
      rows.set(battleId, structuredClone(row));
      return structuredClone(row);
    },
    close() {
      if (closed) return;
      closed = true;
      rows.clear();
    },
  };
}
