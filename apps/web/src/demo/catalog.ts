import { verifyCatalog } from "../../../../packages/master/src/browser.mjs";
import { encode } from "../../../../packages/master/src/catalog.mjs";
import { sha256 } from "../../../../packages/storage/src/snapshots.mjs";
import catalogFixture from "../../../../tests/fixtures/m04-catalog.json";
import type { BattleCatalog } from "../BattleCalculation";

const demoRuleset = {
  bannedCombinations: [],
  evidence: "synthetic demo only",
  id: "syntheticdemo",
  itemClause: true,
  items: ["choiceband"],
  maxLevel: 50,
  maxMoves: 4,
  maxPoints: 66,
  maxTeam: 6,
  minLevel: 50,
  minTeam: 1,
  species: ["alpha", "beta"],
  speciesClause: false,
  unsupported: [],
  verified: true,
};

export async function validateDemoBattleCatalog(
  input: unknown,
): Promise<BattleCatalog> {
  const catalog = await verifyCatalog(input).catch(() => {
    throw new TypeError("Invalid demo battle catalog");
  });
  return catalog.master as BattleCatalog;
}

export function createDemoBattleCatalog(): Promise<BattleCatalog> {
  return createDemoBattleCatalogEnvelope().then(
    (catalog) => catalog.master as BattleCatalog,
  );
}

export async function createDemoBattleCatalogEnvelope() {
  const source = await verifyCatalog(catalogFixture).catch(() => {
    throw new TypeError("Invalid demo battle catalog");
  });
  const master = {
    ...source.master,
    rulesets: [...source.master.rulesets, demoRuleset],
  };
  const input = {
    ...source,
    master,
    sha256: await sha256(new TextEncoder().encode(encode(master))),
  };
  return verifyCatalog(input).catch(() => {
    throw new TypeError("Invalid demo battle catalog");
  });
}
