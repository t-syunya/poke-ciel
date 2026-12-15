import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { assertOwnStatPoints } from "../../apps/web/src/ownStatPoints.ts";
import { individualSchema } from "../../packages/domain/src/index.ts";
import { search } from "../../packages/master/src/catalog.mjs";

test("own editor accepts zero allocation and rejects legacy unknown without rewriting it", async () => {
  const build = JSON.parse(
    await readFile(
      new URL("../../tests/fixtures/domain/build-v1.json", import.meta.url),
    ),
  );
  const value = individualSchema.parse({
    schemaVersion: 1,
    revision: 0,
    id: build.id,
    kind: "individual",
    build: { ...build, statPoints: null },
    memo: "",
    boxId: null,
  });
  const original = structuredClone(value);
  assert.throws(() => assertOwnStatPoints(value), /配分不明/);
  assert.deepEqual(value, original);
  const confirmed = individualSchema.parse({
    ...value,
    build: {
      ...value.build,
      statPoints: { hp: 0, atk: 0, def: 0, spa: 0, spd: 0, spe: 0 },
    },
  });
  assert.doesNotThrow(() => assertOwnStatPoints(confirmed));
  assert.deepEqual(value, original);
});

test("catalog search resolves partial Japanese Garchomp input", () => {
  const master = {
    species: [{ id: "garchomp", nameJa: "ガブリアス", aliases: [] }],
  };
  for (const input of ["ガブリアス", "ガブ", "がぶり", "ｶﾞﾌﾞﾘｱｽ"])
    assert.equal(search(master, input)[0]?.id, "garchomp");
  assert.deepEqual(search(master, "不存在"), []);
});
