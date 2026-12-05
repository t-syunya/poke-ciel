import { readFileSync } from "node:fs";
import { resolve, sep } from "node:path";
import vm from "node:vm";
import ts from "typescript";
import { csv, learnsetFor, toId } from "./audit.mjs";
import { checkTeam, encode, hash, updateMaster } from "./catalog.mjs";

// Trusted, locally supplied upstream snapshots only, matching the existing
// audit loader. vm is NOT a sandbox for untrusted source code. Every consumed
// byte must match a reviewed manifest before any module is evaluated.
export function extractSources(root, manifest) {
  const files = new Map();
  for (const [source, pin] of Object.entries(manifest.sources)) {
    if (!/^[a-z]+$/.test(source) || !/^[a-f0-9]{40}$/.test(pin.commit))
      throw new Error("Invalid source pin");
    if (pin.rightsConfirmed !== true || !pin.url || !pin.licensePath)
      throw new Error("Source rights unconfirmed");
    for (const [relative, expected] of Object.entries(pin.files)) {
      const base = resolve(root, source),
        path = resolve(base, relative);
      if (!path.startsWith(base + sep)) throw new Error("Source path escape");
      const bytes = readFileSync(path);
      if (hash(bytes) !== expected)
        throw new Error(`Source hash mismatch: ${source}/${relative}`);
      files.set(`${source}/${relative}`, bytes.toString("utf8"));
    }
    if (
      files.get(`${source}/UPSTREAM_COMMIT.txt`)?.trim() !== pin.commit ||
      !files.get(`${source}/${pin.licensePath}`)?.trim()
    )
      throw new Error("Source commit/license missing");
  }
  const read = (path) => {
    if (!files.has(path)) throw new Error(`Unpinned source: ${path}`);
    return files.get(path);
  };
  const table = (path, name) => {
    const code = ts.transpileModule(read(`showdown/${path}.ts`), {
      compilerOptions: { module: ts.ModuleKind.CommonJS },
    }).outputText;
    const context = { exports: {} };
    vm.runInNewContext(code, context, { timeout: 5000 });
    if (!context.exports[name]) throw new Error(`Missing export: ${name}`);
    return context.exports[name];
  };
  const merged = (path, name) => {
    const base = table(`data/${path}`, name),
      mod = table(`data/mods/champions/${path}`, name);
    for (const [id, entry] of Object.entries(mod))
      base[id] = entry.inherit ? { ...base[id], ...entry } : entry;
    return base;
  };
  const dex = table("data/pokedex", "Pokedex");
  if (files.has("showdown/data/mods/champions/pokedex.ts")) {
    for (const [id, entry] of Object.entries(
      table("data/mods/champions/pokedex", "Pokedex"),
    ))
      dex[id] = entry.inherit ? { ...dex[id], ...entry } : entry;
  }
  const learnsets = table("data/mods/champions/learnsets", "Learnsets");
  const moves = merged("moves", "Moves"),
    abilities = merged("abilities", "Abilities"),
    items = merged("items", "Items");
  const chart = table("data/typechart", "TypeChart");
  const pokemonJa = table("data/text/ja/pokedex", "PokedexText");
  const readCsv = (name) => csv(read(`pokeapi/data/v2/csv/${name}.csv`));
  const names = (kind, plural, column) => {
    const ja = new Map(
      readCsv(`${kind}_names`)
        .filter((r) => r.local_language_id === "1")
        .map((r) => [r[column], r.name]),
    );
    return new Map(
      readCsv(plural).map((r) => [toId(r.identifier), ja.get(r.id)]),
    );
  };
  const speciesNames = new Map(
    readCsv("pokemon_species_names")
      .filter((r) => r.local_language_id === "1")
      .map((r) => [Number(r.pokemon_species_id), r.name]),
  );
  const moveNames = names("move", "moves", "move_id"),
    abilityNames = names("ability", "abilities", "ability_id"),
    itemNames = names("item", "items", "item_id"),
    typeNames = names("type", "types", "type_id");
  const translation = (plural, exportName, fallback) => {
    for (const [id, entry] of Object.entries(
      table(`data/text/ja/${plural}`, exportName),
    ))
      if (!fallback.get(id) && entry.name) fallback.set(id, entry.name);
  };
  translation("moves", "MovesText", moveNames);
  translation("abilities", "AbilitiesText", abilityNames);
  translation("items", "ItemsText", itemNames);
  const named = (kind, id, nameJa) => ({
    id,
    nameJa: nameJa || null,
    nameEvidence: nameJa ? "pinned-upstream:ja" : null,
    aliases: manifest.aliases?.[kind]?.[id] || [],
  });
  const ids = new Set(manifest.rulesets.flatMap((rule) => rule.species));
  // Include required parents as reference records, without adding them to the
  // official participation list stored separately on each reviewed ruleset.
  for (const id of ids) {
    if (!dex[id]) throw new Error(`Unknown source species: ${id}`);
    const entry = dex[id];
    for (const parent of [
      entry.baseSpecies,
      entry.changesFrom,
      typeof entry.battleOnly === "string" ? entry.battleOnly : null,
    ])
      if (parent && toId(parent) !== id) ids.add(toId(parent));
  }
  const learned = new Set(),
    abilityIds = new Set(),
    typeIds = new Set();
  const species = [...ids].map((id) => {
    const entry = dex[id],
      own = learnsets[id]?.learnset;
    if (
      Object.keys(entry).some(
        (key) =>
          key.startsWith("required") &&
          !["requiredItem", "requiredItems"].includes(key),
      ) ||
      entry.battleOnly
    )
      throw new Error(`Unsupported form conditions: ${id}`);
    if (
      (entry.requiredItem !== undefined &&
        (typeof entry.requiredItem !== "string" ||
          !toId(entry.requiredItem))) ||
      (entry.requiredItems !== undefined &&
        (!Array.isArray(entry.requiredItems) ||
          !entry.requiredItems.length ||
          entry.requiredItems.some(
            (item) => typeof item !== "string" || !toId(item),
          ))) ||
      (entry.requiredItem !== undefined && entry.requiredItems !== undefined)
    )
      throw new Error(`Invalid form item requirements: ${id}`);
    const inherited = learnsetFor(id, dex, learnsets);
    if (!inherited) throw new Error(`Missing source learnset: ${id}`);
    for (const move of inherited.moves) learned.add(move);
    const types = entry.types.map(toId),
      ability = Object.values(entry.abilities).map(toId);
    for (const type of types) typeIds.add(type);
    for (const a of ability) abilityIds.add(a);
    const nameJa =
      (!entry.forme && speciesNames.get(entry.num)) || pokemonJa[id]?.name;
    const parent =
      entry.changesFrom ||
      (typeof entry.battleOnly === "string" && entry.battleOnly);
    return {
      ...named("species", id, nameJa),
      baseStats: entry.baseStats,
      types,
      abilities: [...new Set(ability)],
      requiredItems:
        entry.requiredItem !== undefined
          ? [toId(entry.requiredItem)]
          : (entry.requiredItems || []).map(toId),
      baseSpeciesId:
        entry.baseSpecies && toId(entry.baseSpecies) !== id
          ? toId(entry.baseSpecies)
          : null,
      changesFrom: parent ? toId(parent) : null,
      moves: own ? Object.keys(own) : null,
    };
  });
  // Keep the full chart: move-only attacking types also need names/references.
  for (const id of Object.keys(chart)) typeIds.add(toId(id));
  const output = {
    schemaVersion: 1,
    dataVersion: manifest.dataVersion,
    commit: manifest.sources.showdown.commit,
    sources: Object.entries(manifest.sources).map(([key, source]) => ({
      url: source.url,
      license: read(`${key}/${source.licensePath}`),
      commit: source.commit,
      rightsConfirmed: source.rightsConfirmed,
      inputHashes: source.files,
    })),
    nameSupplements: manifest.nameSupplements || {},
    species,
    moves: [...learned].map((id) => {
      if (!moves[id]) throw new Error(`Missing source move: ${id}`);
      const entry = moves[id];
      return {
        ...named("moves", id, moveNames.get(id)),
        type: toId(entry.type),
        category: entry.category.toLowerCase(),
        basePower: entry.basePower,
        // Declarative equivalent of the pinned Champions Scripts.init cap.
        pp: entry.pp > 20 ? 20 : entry.pp,
        priority: entry.priority,
        accuracy: entry.accuracy,
        // Reviewed sim/dex-moves.ts:490 at this fixed upstream commit.
        // Other snapshots retain unknown defaults; saved masters are untouched.
        ...(manifest.sources.showdown.commit ===
        "c06359d6f639525900f26cd90cefeb9761b74209"
          ? {
              critRatio:
                entry.critRatio === undefined || entry.critRatio === 0
                  ? 1
                  : entry.critRatio,
            }
          : entry.critRatio === undefined
            ? {}
            : { critRatio: entry.critRatio }),
        ...(entry.willCrit === undefined ? {} : { willCrit: entry.willCrit }),
      };
    }),
    abilities: [...abilityIds].map((id) => {
      if (!abilities[id]) throw new Error(`Missing source ability: ${id}`);
      return {
        ...named("abilities", id, abilityNames.get(id)),
        description: abilities[id].desc || null,
      };
    }),
    items: [...new Set(manifest.rulesets.flatMap((rule) => rule.items))].map(
      (id) => {
        if (!items[id]) throw new Error(`Missing source item: ${id}`);
        return {
          ...named("items", id, itemNames.get(id)),
          description: items[id].desc || null,
        };
      },
    ),
    types: [...typeIds].map((id) => ({
      ...named("types", id, typeNames.get(id)),
      effectiveness: Object.fromEntries(
        [...typeIds].map((target) => {
          const defending =
            chart[target] ||
            chart[Object.keys(chart).find((key) => toId(key) === target)];
          const code =
            defending.damageTaken[
              Object.keys(defending.damageTaken).find((key) => toId(key) === id)
            ];
          if (![0, 1, 2, 3].includes(code))
            throw new Error("Missing source type matchup");
          return [target, [1, 2, 0.5, 0][code]];
        }),
      ),
    })),
    rulesets: manifest.rulesets,
  };
  return Buffer.from(encode(output));
}

export async function updateSources(root, manifest, storage) {
  // Acquisition and conversion stay inside the transaction's failure boundary.
  let bytes;
  try {
    bytes = extractSources(root, manifest);
  } catch (error) {
    const pointer = await storage.latest();
    return {
      status: pointer ? "retained" : "unavailable",
      pointer,
      reason: error.message,
    };
  }
  return updateMaster({
    acquire: async () => bytes,
    pin: { commit: manifest.sources.showdown.commit, sha256: hash(bytes) },
    storage,
    regress: async (master) => {
      const cases = manifest.regressions;
      return (
        Array.isArray(cases) &&
        master.rulesets.every((rule) =>
          ["legal", "illegal"].every((expected) =>
            cases.some(
              (entry) =>
                entry.rulesetId === rule.id && entry.expected === expected,
            ),
          ),
        ) &&
        cases.every(
          (entry) =>
            ["legal", "illegal", "unsupported"].includes(entry.expected) &&
            checkTeam(master, entry.rulesetId, entry.team).status ===
              entry.expected,
        )
      );
    },
  });
}
