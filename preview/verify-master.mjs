// 審査済みの固定資料から、配信用ファイルと同じ内容を再生成できることを確認する。
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { readMaster } from "../scripts/master/catalog.mjs";
import { updateSources } from "../scripts/master/sources.mjs";
import { fileStorage } from "../scripts/master/storage.mjs";
import build from "../tests/fixtures/domain/build-v1.json" with {
  type: "json",
};
import master from "./master.json" with { type: "json" };

const [, , root, output] = process.argv;
if (!root || !output)
  throw new Error(
    "node preview/verify-master.mjs snapshot-directory output-directory",
  );
const sources = {};
for (const source of master.sources) {
  const key = source.url.includes("/pokeapi/") ? "pokeapi" : "showdown";
  sources[key] = {
    ...source,
    licensePath: key === "pokeapi" ? "LICENSE.md" : "LICENSE",
    files: source.inputHashes,
  };
}
const member = {
  ...build,
  speciesId: "garchomp",
  abilityId: "roughskin",
  moves: ["earthquake"],
  statPoints: { hp: 2, atk: 32, def: 0, spa: 0, spd: 0, spe: 32 },
};
const rulesetId = master.rulesets[0].id;
const storage = fileStorage(resolve(output));
const result = await updateSources(
  resolve(root),
  {
    dataVersion: master.dataVersion,
    sources,
    rulesets: master.rulesets,
    regressions: [
      { rulesetId, team: [member], expected: "legal" },
      { rulesetId, team: [{ ...member, level: 49 }], expected: "illegal" },
      { rulesetId: "unknown", team: [member], expected: "unsupported" },
    ],
  },
  storage,
);
assert.equal(result.status, "updated", result.reason);
assert.deepEqual(await readMaster(storage, result.pointer), master);
