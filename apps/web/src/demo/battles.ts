import {
  type Battle,
  battleSchema,
  checkBattleStart,
} from "../../../../packages/domain/src/battle";
import { uuidSchema } from "../../../../packages/domain/src/index";
import { verifyCatalog } from "../../../../packages/master/src/browser.mjs";
import { checkTeam } from "../../../../packages/master/src/catalog.mjs";
import catalogFixture from "../../../../tests/fixtures/m04-catalog.json";
import battleFixture from "./battles-v1.mjs";

export type DemoBattleStore = {
  list(): Promise<Battle[]>;
  load(id: string): Promise<Battle | null>;
};

export async function validateDemoBattles(
  inputs: unknown,
  catalogInput: unknown,
): Promise<Battle[]> {
  const catalog = await verifyCatalog(catalogInput).catch(() => {
    throw new TypeError("Invalid demo battle data");
  });
  if (!Array.isArray(inputs)) throw new TypeError("Invalid demo battle data");
  const battles = inputs.map((input) => battleSchema.parse(input));
  if (
    new Set(battles.map((battle) => battle.id.toLowerCase())).size !==
    battles.length
  )
    throw new TypeError("Invalid demo battle data");
  for (const battle of battles) {
    if (battle.versions.dataVersion !== catalog.dataVersion)
      throw new TypeError("Invalid demo battle data");
    const legal = checkBattleStart(battle, (rulesetId, builds) =>
      checkTeam(catalog.master, rulesetId, builds),
    );
    if (legal.status !== "legal")
      throw new TypeError("Invalid demo battle data");
  }
  return battles;
}

export async function createDemoBattleStore(): Promise<DemoBattleStore> {
  const battles = await validateDemoBattles(battleFixture, catalogFixture);
  return {
    async list() {
      return structuredClone(battles);
    },
    async load(id) {
      const battleId = uuidSchema.parse(id);
      const battle = battles.find((candidate) => candidate.id === battleId);
      return battle ? structuredClone(battle) : null;
    },
  };
}
