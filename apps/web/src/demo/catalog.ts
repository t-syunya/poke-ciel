import { verifyCatalog } from "../../../../packages/master/src/browser.mjs";
import { encode } from "../../../../packages/master/src/catalog.mjs";
import { sha256 } from "../../../../packages/storage/src/snapshots.mjs";
import catalogFixture from "../../../../tests/fixtures/m04-catalog.json";
import type { BattleCatalog } from "../BattleCalculation";

const ledgerSpecies = {
  alpha: { id: "garchomp", nameJa: "ガブリアス" },
  beta: { id: "rotomwash", nameJa: "ウォッシュロトム" },
} as const;

export function mapDemoSpeciesId(id: string) {
  return Object.hasOwn(ledgerSpecies, id)
    ? ledgerSpecies[id as keyof typeof ledgerSpecies].id
    : id;
}

function mapCatalog(master: BattleCatalog): BattleCatalog {
  return {
    ...master,
    species: master.species.map((entry) => {
      if (!Object.hasOwn(ledgerSpecies, entry.id)) return entry;
      return {
        ...entry,
        ...ledgerSpecies[entry.id as keyof typeof ledgerSpecies],
      };
    }),
    rulesets: master.rulesets.map((ruleset) => ({
      ...ruleset,
      species: ruleset.species.map(mapDemoSpeciesId),
    })),
  } as BattleCatalog;
}

async function verifiedCatalog(input: unknown) {
  const catalog = await verifyCatalog(input).catch(() => {
    throw new TypeError("Invalid demo battle catalog");
  });
  const master = mapCatalog(catalog.master as BattleCatalog);
  return {
    ...catalog,
    master,
    sha256: await sha256(new TextEncoder().encode(encode(master))),
  } as Awaited<ReturnType<typeof verifyCatalog>>;
}

export async function validateDemoBattleCatalog(
  input: unknown,
): Promise<BattleCatalog> {
  return (await verifiedCatalog(input)).master as BattleCatalog;
}

export async function createDemoCatalogEnvelope() {
  return verifiedCatalog(catalogFixture);
}

export function createDemoBattleCatalog(): Promise<BattleCatalog> {
  return validateDemoBattleCatalog(catalogFixture);
}
