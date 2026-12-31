import { describe, expect, it } from "vitest";
import { individualSchema } from "../../../../packages/domain/src/index";
import { verifyCatalog } from "../../../../packages/master/src/browser.mjs";
import { checkTeam } from "../../../../packages/master/src/catalog.mjs";
import rawIndividual from "../../../../tests/fixtures/domain/individual-v1.json";
import rawCatalog from "../../../../tests/fixtures/m04-catalog.json";
import { createDemoData, validateDemoData } from "./data";

const expectedCatalog = structuredClone(rawCatalog);
const expectedIndividual = structuredClone(rawIndividual);

describe("demo sample data", () => {
  it("creates legal demo data from the fixed synthetic fixtures", async () => {
    const result = await createDemoData();

    expect(result).toEqual({
      catalog: expectedCatalog,
      individual: expectedIndividual,
    });
    const catalog = await verifyCatalog(result.catalog);
    const individual = individualSchema.parse(result.individual);
    expect(checkTeam(catalog.master, "synthetic", [individual.build])).toEqual({
      status: "legal",
      reasons: [],
    });
    await expect(
      validateDemoData(result.individual, result.catalog),
    ).resolves.toEqual(result);
  });

  it("rejects invalid catalog and individual schema input with TypeError", async () => {
    await expect(
      validateDemoData(rawIndividual, {
        ...rawCatalog,
        sha256: "0".repeat(64),
      }),
    ).rejects.toBeInstanceOf(TypeError);
    await expect(
      validateDemoData({ ...rawIndividual, revision: "invalid" }, rawCatalog),
    ).rejects.toBeInstanceOf(TypeError);
  });

  it.each([
    ["species", { speciesId: "missing" }],
    ["ability", { abilityId: "missing" }],
    ["item", { itemId: "missing" }],
    ["moves", { moves: ["missing"] }],
  ])("rejects a broken %s reference with TypeError", async (_field, patch) => {
    const individual = structuredClone(rawIndividual) as unknown as {
      build: Record<string, unknown>;
    };
    Object.assign(individual.build, patch);

    await expect(
      validateDemoData(individual, rawCatalog),
    ).rejects.toBeInstanceOf(TypeError);
  });

  it("does not share nested state between fixtures or calls", async () => {
    const first = await createDemoData();
    first.individual.build.stats.hp = -1;
    first.individual.build.moves.length = 0;
    first.catalog.master.species.length = 0;

    expect(rawIndividual).toEqual(expectedIndividual);
    expect(rawCatalog).toEqual(expectedCatalog);
    const second = await createDemoData();
    expect(second).toEqual({
      catalog: expectedCatalog,
      individual: expectedIndividual,
    });
    expect(second.individual).not.toBe(first.individual);
    expect(second.catalog).not.toBe(first.catalog);
  });
});
