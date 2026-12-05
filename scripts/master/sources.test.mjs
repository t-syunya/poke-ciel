import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { generate, hash } from "./catalog.mjs";
import { extractSources, updateSources } from "./sources.mjs";
import { fileStorage } from "./storage.mjs";

async function snapshot() {
  const root = await mkdtemp(join(tmpdir(), "m01-upstream-"));
  const input = JSON.parse(
    await readFile(
      new URL("../../tests/fixtures/master/synthetic-v1.json", import.meta.url),
    ),
  );
  const regression = JSON.parse(
    await readFile(
      new URL("../../tests/fixtures/master/manifest-v1.json", import.meta.url),
    ),
  );
  const commit = "a".repeat(40);
  const manifest = {
    dataVersion: "synthetic-1",
    sources: {},
    rulesets: input.rulesets,
    regressions: regression.regressions,
  };
  for (const source of ["showdown", "pokeapi"])
    manifest.sources[source] = {
      commit,
      url: `fixture:${source}`,
      licensePath: "LICENSE",
      rightsConfirmed: true,
      files: {},
    };
  const put = async (source, path, value) => {
    const target = join(root, source, path);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, value);
    manifest.sources[source].files[path] = hash(value);
  };
  for (const source of ["showdown", "pokeapi"]) {
    await put(source, "UPSTREAM_COMMIT.txt", commit);
    await put(source, "LICENSE", "synthetic test only");
  }
  const table = (path, name, value) =>
    put(
      "showdown",
      `${path}.ts`,
      `export const ${name} = ${JSON.stringify(value)};`,
    );
  await table("data/pokedex", "Pokedex", {
    base: {
      num: 1,
      types: ["Normal"],
      abilities: { 0: "Ability" },
      baseStats: input.species[0].baseStats,
    },
    form: {
      num: 1,
      forme: "Form",
      baseSpecies: "Base",
      changesFrom: "Base",
      types: ["Normal"],
      abilities: { 0: "Ability" },
      baseStats: input.species[0].baseStats,
    },
  });
  await table("data/mods/champions/learnsets", "Learnsets", {
    base: { learnset: { first: ["0L1"], second: ["0L1"] } },
  });
  await table(
    "data/moves",
    "Moves",
    Object.fromEntries(
      input.moves.map((move) => [
        move.id,
        { ...move, type: "Normal", category: "Physical" },
      ]),
    ),
  );
  await table("data/mods/champions/moves", "Moves", {
    first: { inherit: true, basePower: 60, critRatio: 2, willCrit: true },
  });
  await table("data/abilities", "Abilities", {
    ability: { desc: "synthetic ability" },
  });
  await table("data/mods/champions/abilities", "Abilities", {});
  await table("data/items", "Items", { item: { desc: "synthetic item" } });
  await table("data/mods/champions/items", "Items", {});
  await table("data/typechart", "TypeChart", {
    normal: { damageTaken: { Normal: 0 } },
  });
  await table("data/text/ja/pokedex", "PokedexText", {
    form: { name: "テスト（フォルム）" },
  });
  await table("data/text/ja/moves", "MovesText", {
    first: { name: "技一" },
    second: { name: "技二" },
  });
  await table("data/text/ja/abilities", "AbilitiesText", {});
  await table("data/text/ja/items", "ItemsText", {});
  await put(
    "pokeapi",
    "data/v2/csv/pokemon_species_names.csv",
    "pokemon_species_id,local_language_id,name\n1,1,テスト\n",
  );
  for (const [singular, plural, id, ja] of [
    ["move", "moves", "first", ""],
    ["ability", "abilities", "ability", "特性"],
    ["item", "items", "item", "道具"],
    ["type", "types", "normal", "ノーマル"],
  ]) {
    await put(
      "pokeapi",
      `data/v2/csv/${plural}.csv`,
      `id,identifier\n1,${id}\n`,
    );
    await put(
      "pokeapi",
      `data/v2/csv/${singular}_names.csv`,
      `${singular}_id,local_language_id,name\n${ja ? `1,1,${ja}\n` : ""}`,
    );
  }
  return { root, manifest, put };
}
test("only the reviewed upstream revision resolves missing critical rank defaults", async () => {
  const { root, manifest, put } = await snapshot();
  const commit = "c06359d6f639525900f26cd90cefeb9761b74209";
  manifest.sources.showdown.commit = commit;
  await put("showdown", "UPSTREAM_COMMIT.txt", commit);
  const output = JSON.parse(extractSources(root, manifest));
  const ordinary = output.moves.find((move) => move.id === "second");
  assert.equal(ordinary.critRatio, 1);
  assert.equal(Object.hasOwn(ordinary, "willCrit"), false);
  const overridden = output.moves.find((move) => move.id === "first");
  assert.equal(overridden.critRatio, 2);
  assert.equal(overridden.willCrit, true);
  await put(
    "showdown",
    "data/mods/champions/moves.ts",
    "export const Moves = {first: {inherit: true, willCrit: false, critRatio: 0}};",
  );
  const prevented = JSON.parse(extractSources(root, manifest)).moves.find(
    (move) => move.id === "first",
  );
  assert.equal(prevented.willCrit, false);
  assert.equal(prevented.critRatio, 1);
});

test("fixed local upstream CSV/TS snapshots normalize names, inheritance, moves and type chart", async () => {
  const { root, manifest } = await snapshot();
  const bytes = extractSources(root, manifest);
  const master = generate(bytes, {
    commit: manifest.sources.showdown.commit,
    sha256: hash(bytes),
  });
  assert.equal(master.moves.find((move) => move.id === "first").basePower, 60);
  assert.equal(
    master.species.find((entry) => entry.id === "form").nameJa,
    "テスト（フォルム）",
  );
  assert.equal(master.moves.find((move) => move.id === "first").critRatio, 2);
  assert.equal(master.moves.find((move) => move.id === "first").willCrit, true);
  assert.equal(
    master.moves.find((move) => move.id === "second").critRatio,
    undefined,
  );
  assert.equal(master.types[0].effectiveness.normal, 1);
  assert.equal(master.items[0].nameJa, "道具");
  assert.deepEqual(bytes, extractSources(root, manifest));
  const storage = fileStorage(join(root, "output"));
  assert.equal(
    (await updateSources(root, manifest, storage)).status,
    "updated",
  );
  const latest = await storage.latest();
  await writeFile(join(root, "showdown/data/moves.ts"), "corrupt");
  assert.equal(
    (await updateSources(root, manifest, storage)).status,
    "retained",
  );
  assert.deepEqual(await storage.latest(), latest);
  assert.equal(
    (
      await updateSources(
        root,
        manifest,
        fileStorage(join(root, "first-failure")),
      )
    ).status,
    "unavailable",
  );
});
test("source acquisition rejects unpinned files, changed bytes, rights, commits and path escapes", async () => {
  const { root, manifest, put } = await snapshot();
  for (const mutate of [
    (m) => {
      m.sources.showdown.commit = "main";
    },
    (m) => {
      m.sources.showdown.rightsConfirmed = false;
    },
    (m) => {
      m.sources.showdown.files["../escape"] = "0".repeat(64);
    },
    (m) => {
      m.sources.showdown.files.LICENSE = "0".repeat(64);
    },
    (m) => {
      delete m.sources.showdown.files["data/moves.ts"];
    },
    (m) => {
      m.sources.showdown.commit = "b".repeat(40);
    },
  ]) {
    const broken = structuredClone(manifest);
    mutate(broken);
    assert.throws(() => extractSources(root, broken));
  }
  await put("showdown", "data/abilities.ts", "export const Wrong = {};");
  assert.throws(() => extractSources(root, manifest), /Missing export/);
});

test("Champions initialization caps upstream PP after mod inheritance", async () => {
  const { root, manifest, put } = await snapshot();
  const pp = {
    bulletseed: 30,
    lightscreen: 30,
    poisonpowder: 35,
    first: 20,
    second: 5,
  };
  await put(
    "showdown",
    "data/moves.ts",
    `export const Moves = ${JSON.stringify(
      Object.fromEntries(
        Object.entries(pp).map(([id, value]) => [
          id,
          {
            type: "Normal",
            category: "Physical",
            basePower: 50,
            pp: value,
            priority: 0,
            accuracy: 100,
          },
        ]),
      ),
    )};`,
  );
  await put(
    "showdown",
    "data/mods/champions/moves.ts",
    "export const Moves = {first: {inherit: true, pp: 25}};",
  );
  await put(
    "showdown",
    "data/mods/champions/learnsets.ts",
    `export const Learnsets = ${JSON.stringify({
      base: {
        learnset: Object.fromEntries(
          Object.keys(pp).map((id) => [id, ["0L1"]]),
        ),
      },
    })};`,
  );
  const output = JSON.parse(extractSources(root, manifest));
  assert.deepEqual(
    Object.fromEntries(output.moves.map((move) => [move.id, move.pp])),
    {
      bulletseed: 20,
      lightscreen: 20,
      poisonpowder: 20,
      first: 20,
      second: 5,
    },
  );
});

test("form requirements survive extraction and unsupported conditions fail closed", async () => {
  const { root, manifest, put } = await snapshot();
  const dex = {
    base: {
      num: 1,
      types: ["Normal"],
      abilities: { 0: "Ability" },
      baseStats: { hp: 50, atk: 50, def: 50, spa: 50, spd: 50, spe: 50 },
    },
  };
  dex.form = {
    ...dex.base,
    forme: "Form",
    baseSpecies: "Base",
    changesFrom: "Base",
  };
  for (const condition of [
    { requiredItem: "It em" },
    { requiredItems: ["It em", "Other Item"] },
  ]) {
    await put(
      "showdown",
      "data/pokedex.ts",
      "export const Pokedex = " +
        JSON.stringify({ ...dex, form: { ...dex.form, ...condition } }),
    );
    const bytes = extractSources(root, manifest);
    const master = generate(bytes, {
      commit: manifest.sources.showdown.commit,
      sha256: hash(bytes),
    });
    assert.deepEqual(
      master.species.find((entry) => entry.id === "form").requiredItems,
      condition.requiredItem ? ["item"] : ["item", "otheritem"],
    );
  }
  for (const condition of [
    { requiredMove: "First" },
    { requiredAbility: "Ability" },
    { battleOnly: "Base" },
    { requiredItems: [] },
    { requiredItem: "" },
  ]) {
    await put(
      "showdown",
      "data/pokedex.ts",
      "export const Pokedex = " +
        JSON.stringify({ ...dex, form: { ...dex.form, ...condition } }),
    );
    assert.throws(() => extractSources(root, manifest), /form/);
  }
});
