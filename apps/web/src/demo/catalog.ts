import { verifyCatalog } from "../../../../packages/master/src/browser.mjs";
import catalogFixture from "../../../../tests/fixtures/m04-catalog.json";
import type { BattleCatalog } from "../BattleCalculation";

export async function validateDemoBattleCatalog(
  input: unknown,
): Promise<BattleCatalog> {
  const catalog = await verifyCatalog(input).catch(() => {
    throw new TypeError("Invalid demo battle catalog");
  });
  return catalog.master as BattleCatalog;
}

export function createDemoBattleCatalog(): Promise<BattleCatalog> {
  return validateDemoBattleCatalog(catalogFixture);
}
