import { expect, it } from "vitest";
import {
  calculationContext,
  calculationSide,
  type FreeDraft,
} from "../apps/web/src/freeCalculationModel";
import { calculateDamage } from "../packages/battle-engine/src/calculation";
import { buildSchema } from "../packages/domain/src/index";
import { verifyCatalog } from "../packages/master/src/browser.mjs";
import rawBuild from "./fixtures/domain/build-v1.json";
import catalog from "./fixtures/m04-catalog.json";

it("合成M01のスキーマ・hashを照合してM02の通常・急所・無条件分布に接続する", async () => {
  const verified = await verifyCatalog(catalog);
  expect(verified.dataVersion).toBe(catalog.dataVersion);
  const build = buildSchema.parse({
    ...rawBuild,
    speciesId: "alpha",
    moves: ["tackle"],
    abilityId: "pressure",
    itemId: null,
    natureId: "hardy",
    level: 50,
    statPoints: { hp: 0, atk: 0, def: 0, spa: 0, spd: 0, spe: 0 },
  });
  const value: FreeDraft = {
    versions: {
      rulesetId: "synthetic",
      dataVersion: verified.dataVersion,
      engineVersion: "m02-v2",
    },
    attacker: calculationSide(build),
    defender: calculationSide(build),
    weather: "none",
    terrain: "none",
  };
  const normal = calculateDamage(
    verified.master,
    value.versions,
    calculationContext(value, false),
  );
  const critical = calculateDamage(
    verified.master,
    value.versions,
    calculationContext(value, true),
  );
  const unconditional = calculateDamage(
    verified.master,
    value.versions,
    calculationContext(value, false),
    { distribution: "unconditional" },
  );
  expect(normal.status).toBe("partial");
  expect(critical.status).toBe("partial");
  expect(unconditional.status).toBe("partial");
  if (
    normal.status === "unsupported" ||
    critical.status === "unsupported" ||
    unconditional.status === "unsupported"
  )
    throw new Error("Expected supported fixture");
  expect(normal.distribution.condition).toBe("on-hit");
  expect(critical.distribution.condition).toBe("on-critical-hit");
  expect(unconditional.distribution.condition).toBe("unconditional");
  expect(normal.distribution).not.toEqual(critical.distribution);
  expect(normal.verified).toBe(false);
  await expect(
    verifyCatalog({ ...catalog, sha256: "0".repeat(64) }),
  ).rejects.toThrow();
});
