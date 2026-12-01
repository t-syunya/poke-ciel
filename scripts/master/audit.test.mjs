import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { audit, csv, learnsetFor, pins, toId } from "./audit.mjs";

test("CSV: 日本語、引用符、改行、CRLF、末尾空欄", () => {
  assert.deepEqual(csv('id,name,note\r\n1,"あ,""い""\nう",\r\n'), [
    { id: "1", name: 'あ,"い"\nう', note: "" },
  ]);
  assert.deepEqual(csv("a,b\n1,2"), [{ a: "1", b: "2" }]);
  for (const input of ['a\n"x', "a,b\n1", 'a\n"x"z', "a,a\n1,2"]) {
    assert.throws(() => csv(input));
  }
});
test("フォルム継承: 固有技、変身元、基底、未収録、循環", () => {
  const dex = {
    mega: { baseSpecies: "Base", battleOnly: "Eternal" },
    eternal: { baseSpecies: "Base" },
  };
  const sets = {
    base: { learnset: { tackle: ["9M"] } },
    eternal: { learnset: { protect: ["9M"] } },
  };
  assert.equal(learnsetFor("mega", dex, sets).source, "eternal");
  assert.deepEqual(learnsetFor("base", dex, sets).moves, ["tackle"]);
  assert.equal(learnsetFor("unknown", dex, sets), null);
  assert.throws(
    () =>
      learnsetFor(
        "a",
        { a: { baseSpecies: "B" }, b: { baseSpecies: "A" } },
        {},
      ),
    /cycle/,
  );
  assert.equal(toId("Charizard-Mega-X"), "charizardmegax");
});
test("公開照合結果: 固定版、欠損の明示、参照整合、画像拒否", () => {
  const r = JSON.parse(readFileSync("docs/fixtures/p00-05/audit.json", "utf8"));
  assert.deepEqual(r.upstream, pins);
  assert.equal(r.counts.eligibleEntries, r.coverage.length);
  assert.equal(new Set(r.coverage.map((p) => p.id)).size, r.coverage.length);
  assert.deepEqual(r.missing.moveReferences, []);
  assert.deepEqual(r.missing.abilityReferences, []);
  assert.deepEqual(r.missing.learnsets, []);
  assert(r.missing.japanese.length > 0);
  assert.equal(r.imagePolicy.permitted, false);
  assert(r.samples.every((p) => p.image === null && p.moves.length > 0));
  assert(
    r.coverage.every((p) => p.japanese || r.missing.japanese.includes(p.id)),
  );
  assert(r.rules.some((r) => r.id === "flatrules" && r.inherit));
  assert(Object.values(r.inputs).every((hash) => /^[0-9a-f]{64}$/.test(hash)));
});
test("取得元欠落は成功扱いにしない", () => {
  assert.throws(() => audit("docs/fixtures/p00-05/nonexistent"), /ENOENT/);
});
