import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import vm from "node:vm";
import ts from "typescript";

export const pins = {
  pokeapi: "de6760be38b60a3024f1d9054330ff265f0dc619",
  showdown: "c06359d6f639525900f26cd90cefeb9761b74209",
};
export const toId = (name) => name.toLowerCase().replace(/[^a-z0-9]/g, "");

export function csv(text) {
  const rows = [];
  let row = [],
    field = "",
    quoted = false,
    closed = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') {
        field += '"';
        i++;
      } else if (c === '"') {
        quoted = false;
        closed = true;
      } else field += c;
    } else if (c === '"' && !field && !closed) quoted = true;
    else if (c === "," || c === "\n") {
      row.push(field);
      field = "";
      closed = false;
      if (c === "\n") {
        rows.push(row);
        row = [];
      }
    } else if (c === "\r" && text[i + 1] === "\n") {
      /* CRLF */
    } else {
      if (closed || c === '"') throw new Error("Malformed CSV quoting");
      field += c;
    }
  }
  if (quoted) throw new Error("Unterminated CSV field");
  if (field || row.length || closed) {
    row.push(field);
    rows.push(row);
  }
  const header = rows.shift();
  if (!header || new Set(header).size !== header.length)
    throw new Error("Invalid CSV header");
  return rows.map((values) => {
    if (values.length !== header.length) throw new Error("CSV column mismatch");
    return Object.fromEntries(header.map((key, i) => [key, values[i]]));
  });
}

export function learnsetFor(id, dex, learnsets, seen = new Set()) {
  if (seen.has(id)) throw new Error(`Learnset cycle: ${id}`);
  seen.add(id);
  if (learnsets[id]?.learnset)
    return { source: id, moves: Object.keys(learnsets[id].learnset).sort() };
  const parent =
    dex[id]?.changesFrom ||
    (typeof dex[id]?.battleOnly === "string" && dex[id].battleOnly) ||
    dex[id]?.baseSpecies;
  if (parent && toId(parent) !== id)
    return learnsetFor(toId(parent), dex, learnsets, seen);
  return null;
}

export function audit(root) {
  const inputs = {};
  function read(path) {
    const bytes = readFileSync(resolve(root, path));
    inputs[path] = createHash("sha256").update(bytes).digest("hex");
    return bytes.toString("utf8");
  }
  for (const [source, pin] of Object.entries(pins)) {
    if (read(`${source}/UPSTREAM_COMMIT.txt`).trim() !== pin)
      throw new Error(`Commit mismatch: ${source}`);
    read(`${source}/${source === "pokeapi" ? "LICENSE.md" : "LICENSE"}`);
  }
  function table(path, key) {
    const output = ts.transpileModule(read(`showdown/${path}.ts`), {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
      },
    }).outputText;
    const context = { exports: {} };
    vm.runInNewContext(output, context, { timeout: 5000 });
    if (!context.exports[key]) throw new Error(`Missing table: ${key}`);
    return context.exports[key];
  }
  const base = "data/mods/champions/";
  const dex = table("data/pokedex", "Pokedex");
  const formats = table(`${base}formats-data`, "FormatsData");
  const learnsets = table(`${base}learnsets`, "Learnsets");
  const moves = {
    ...table("data/moves", "Moves"),
    ...table(`${base}moves`, "Moves"),
  };
  const rules = table(`${base}rulesets`, "Rulesets");
  const items = {
    ...table("data/items", "Items"),
    ...table(`${base}items`, "Items"),
  };
  const abilities = {
    ...table("data/abilities", "Abilities"),
    ...table(`${base}abilities`, "Abilities"),
  };
  read(`showdown/${base}scripts.ts`);
  const pokemonJa = table("data/text/ja/pokedex", "PokedexText");
  const csvTable = (name) => csv(read(`pokeapi/data/v2/csv/${name}.csv`));
  const speciesNames = new Map(
    csvTable("pokemon_species_names")
      .filter((r) => r.local_language_id === "1")
      .map((r) => [Number(r.pokemon_species_id), r.name]),
  );
  const translations = {};
  for (const [kind, tableName, exportName] of [
    ["move", "moves", "MovesText"],
    ["ability", "abilities", "AbilitiesText"],
    ["item", "items", "ItemsText"],
  ]) {
    const ja = table(`data/text/ja/${tableName}`, exportName);
    const names = new Map(
      csvTable(`${kind}_names`)
        .filter((r) => r.local_language_id === "1")
        .map((r) => [r[`${kind}_id`], r.name]),
    );
    translations[kind] = Object.fromEntries(
      csvTable(tableName)
        .map((r) => [toId(r.identifier), names.get(r.id)])
        .filter(([, name]) => name),
    );
    for (const [id, entry] of Object.entries(ja))
      if (entry.name) translations[kind][id] ??= entry.name;
  }
  const entries = Object.entries(formats)
    .filter(([, f]) => !f.isNonstandard && f.tier !== "Illegal")
    .map(([id]) => {
      if (!dex[id]) throw new Error(`Unknown species: ${id}`);
      const p = dex[id];
      const learned = learnsetFor(id, dex, learnsets);
      const japanese =
        (!p.forme && speciesNames.get(p.num)) || pokemonJa[id]?.name || null;
      return {
        id,
        num: p.num,
        baseSpecies: p.baseSpecies ? toId(p.baseSpecies) : id,
        forme: p.forme || null,
        japanese,
        nameSource:
          !p.forme && speciesNames.has(p.num)
            ? "pokeapi:ja-hrkt"
            : japanese
              ? "showdown:ja"
              : null,
        learnsetSource: learned?.source || null,
        moves: learned?.moves || [],
        image: null,
      };
    })
    .sort((a, b) => a.id.localeCompare(b.id, "en"));
  const missing = {
    japanese: entries.filter((p) => !p.japanese).map((p) => p.id),
    learnsets: entries.filter((p) => !p.learnsetSource).map((p) => p.id),
    moveReferences: [
      ...new Set(entries.flatMap((p) => p.moves.filter((id) => !moves[id]))),
    ].sort(),
    moveJapanese: [
      ...new Set(
        entries.flatMap((p) => p.moves.filter((id) => !translations.move[id])),
      ),
    ].sort(),
    abilityJapanese: [
      ...new Set(
        entries.flatMap((p) =>
          Object.values(dex[p.id].abilities)
            .map(toId)
            .filter((id) => !translations.ability[id]),
        ),
      ),
    ].sort(),
    abilityReferences: [
      ...new Set(
        entries.flatMap((p) =>
          Object.values(dex[p.id].abilities)
            .map(toId)
            .filter((id) => !abilities[id]),
        ),
      ),
    ].sort(),
    itemJapanese: Object.keys(items)
      .filter((id) => !translations.item[id])
      .sort(),
  };
  return {
    schemaVersion: 1,
    upstream: pins,
    inputs,
    scope:
      "Champions formats-data explicit entries; not official game completeness or format legality",
    counts: {
      eligibleEntries: entries.length,
      forms: entries.filter((p) => p.forme).length,
      learnsetEntries: Object.keys(learnsets).length,
      distinctMoves: new Set(entries.flatMap((p) => p.moves)).size,
    },
    missing,
    rules: Object.entries(rules).map(([id, rule]) => ({
      id,
      inherit: !!rule.inherit,
      ruleset: rule.ruleset || [],
      banlist: rule.banlist || [],
      unbanlist: rule.unbanlist || [],
      hasCallbacks: Object.values(rule).some((v) => typeof v === "function"),
    })),
    imagePolicy: {
      permitted: false,
      fallback: "text",
      reason: "No artwork permission evidence in supplied sources",
    },
    samples: ["venusaur", "charizardmegax", "pikachu", "rotomwash"].map(
      (id) => entries.find((p) => p.id === id) || { id, absent: true },
    ),
    coverage: entries.map(({ moves, ...p }) => ({
      ...p,
      moveCount: moves.length,
    })),
  };
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  console.log(
    JSON.stringify(audit(process.argv[2] || "data/phase00-sources"), null, 2),
  );
}
