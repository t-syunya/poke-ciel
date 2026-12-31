import { individualSchema } from "../../../../packages/domain/src/index";
import { verifyCatalog } from "../../../../packages/master/src/browser.mjs";
import { checkTeam } from "../../../../packages/master/src/catalog.mjs";
import individualFixture from "../../../../tests/fixtures/domain/individual-v1.json";
import catalogFixture from "../../../../tests/fixtures/m04-catalog.json";

export async function validateDemoData(
  individualInput: unknown,
  catalogInput: unknown,
) {
  const catalog = await verifyCatalog(catalogInput).catch(() => {
    throw new TypeError("Invalid demo data");
  });
  const individual = individualSchema.parse(individualInput);
  if (
    checkTeam(catalog.master, "synthetic", [individual.build]).status !==
    "legal"
  ) {
    throw new TypeError("Invalid demo data");
  }
  return { catalog, individual };
}

export function createDemoData() {
  return validateDemoData(individualFixture, catalogFixture);
}
