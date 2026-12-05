// Offline master pipeline. Callers supply pinned bytes and a storage adapter;
// no network, upstream callbacks, or production resources are invoked here.
import { createHash } from "node:crypto";
import {
  buildSchema,
  showdownIdSchema,
} from "../../packages/domain/src/index.ts";

export const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const requireValue = (condition, message) => {
  if (!condition) throw new Error(message);
};
const text = (value) => typeof value === "string" && value.trim().length > 0;
const list = (value) => Array.isArray(value) && value.length > 0;
const unique = (values) => new Set(values).size === values.length;
const compare = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const kinds = ["species", "moves", "abilities", "items", "types"];
const stats = ["hp", "atk", "def", "spa", "spd", "spe"];
// null denotes an unspecified nature; legality does not infer stat modifiers.
const natureIds = new Set([
  "hardy",
  "lonely",
  "brave",
  "adamant",
  "naughty",
  "bold",
  "docile",
  "relaxed",
  "impish",
  "lax",
  "timid",
  "hasty",
  "serious",
  "jolly",
  "naive",
  "modest",
  "mild",
  "quiet",
  "bashful",
  "rash",
  "calm",
  "gentle",
  "sassy",
  "careful",
  "quirky",
]);
function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.keys(value)
        .sort(compare)
        .map((key) => [key, canonical(value[key])]),
    );
  return value;
}
export const encode = (value) => JSON.stringify(canonical(value));
export const normalizeSearch = (value) =>
  value
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[ァ-ヶ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60))
    .replace(/\s+/g, "");

// A pinned source bundle contains already extracted text tables. Raw executable
// Showdown modules must be audited/extracted separately; never evaluate them here.
export function generate(bytes, pin) {
  requireValue(
    /^[0-9a-f]{40}$/.test(pin.commit) && /^[0-9a-f]{64}$/.test(pin.sha256),
    "Invalid pin",
  );
  requireValue(hash(bytes) === pin.sha256, "Input hash mismatch");
  const input = JSON.parse(bytes.toString());
  requireValue(input.commit === pin.commit, "Commit mismatch");
  const master = structuredClone(input);
  requireValue(
    master.schemaVersion === 1 &&
      typeof master.dataVersion === "string" &&
      /^[a-z0-9-]+$/.test(master.dataVersion),
    "Unknown master version",
  );
  requireValue(list(master.sources), "Missing attribution");
  for (const source of master.sources) {
    requireValue(
      text(source.url) &&
        text(source.license) &&
        /^[0-9a-f]{40}$/.test(source.commit),
      "Invalid source provenance",
    );
    requireValue(source.rightsConfirmed === true, "Rights unconfirmed");
  }
  const maps = {};
  for (const kind of kinds) {
    requireValue(list(master[kind]), `Empty ${kind}`);
    maps[kind] = new Map();
    for (const entry of master[kind]) {
      requireValue(
        entry.image === undefined || entry.image === null,
        "Images not approved",
      );
      showdownIdSchema.parse(entry.id);
      requireValue(!maps[kind].has(entry.id), `Duplicate ${entry.id}`);
      const supplement = master.nameSupplements?.[kind]?.[entry.id];
      if (!text(entry.nameJa) && supplement) {
        requireValue(
          text(supplement.evidence) && text(supplement.nameJa),
          "Unsubstantiated name",
        );
        entry.nameJa = supplement.nameJa;
        entry.nameEvidence = supplement.evidence;
      }
      requireValue(
        text(entry.nameJa) && text(entry.nameEvidence),
        `Missing Japanese name: ${entry.id}`,
      );
      requireValue(
        Array.isArray(entry.aliases) && entry.aliases.every(text),
        "Invalid aliases",
      );
      maps[kind].set(entry.id, entry);
    }
    master[kind].sort((a, b) => compare(a.id, b.id));
  }
  const refs = (values, kind) => {
    requireValue(
      list(values) &&
        unique(values) &&
        values.every((id) => maps[kind].has(id)),
      `Invalid ${kind} reference`,
    );
  };
  for (const move of master.moves) {
    refs([move.type], "types");
    requireValue(
      ["physical", "special", "status"].includes(move.category),
      "Invalid move category",
    );
    requireValue(
      Number.isSafeInteger(move.basePower) &&
        move.basePower >= 0 &&
        Number.isSafeInteger(move.pp) &&
        move.pp >= 1 &&
        Number.isSafeInteger(move.priority) &&
        move.priority >= -7 &&
        move.priority <= 5,
      "Invalid move parameters",
    );
    requireValue(
      move.accuracy === true ||
        (Number.isFinite(move.accuracy) &&
          move.accuracy >= 0 &&
          move.accuracy <= 100),
      "Invalid move accuracy",
    );
  }
  for (const move of master.moves) {
    requireValue(
      move.critRatio === undefined ||
        (Number.isInteger(move.critRatio) &&
          move.critRatio >= 0 &&
          move.critRatio <= 4),
      "Invalid move critical ratio",
    );
    requireValue(
      move.willCrit === undefined || typeof move.willCrit === "boolean",
      "Invalid move guaranteed critical flag",
    );
  }
  const learn = (id, seen = new Set()) => {
    requireValue(!seen.has(id), "Learnset cycle");
    seen.add(id);
    const entry = maps.species.get(id);
    requireValue(entry, "Unknown learnset parent");
    if (entry.moves !== null) {
      refs(entry.moves, "moves");
      return entry.moves;
    }
    requireValue(entry.changesFrom || entry.baseSpeciesId, "Missing learnset");
    return learn(entry.changesFrom || entry.baseSpeciesId, seen);
  };
  for (const entry of master.species) {
    requireValue(
      stats.every(
        (key) =>
          Number.isInteger(entry.baseStats?.[key]) &&
          entry.baseStats[key] >= 1 &&
          entry.baseStats[key] <= 255,
      ),
      "Invalid base stats",
    );
    refs(entry.types, "types");
    requireValue(
      Object.keys(entry).every(
        (key) => !key.startsWith("required") || key === "requiredItems",
      ) && !entry.battleOnly,
      "Unsupported form conditions",
    );
    if (entry.requiredItems === undefined) entry.requiredItems = [];
    requireValue(
      Array.isArray(entry.requiredItems) &&
        unique(entry.requiredItems) &&
        entry.requiredItems.every((id) => {
          try {
            showdownIdSchema.parse(id);
            return true;
          } catch {
            return false;
          }
        }),
      "Invalid form item requirements",
    );
    refs(entry.abilities, "abilities");
    for (const parent of [entry.baseSpeciesId, entry.changesFrom])
      requireValue(
        parent === null || maps.species.has(parent),
        "Unknown form parent",
      );
    requireValue(
      entry.baseSpeciesId !== entry.id && entry.changesFrom !== entry.id,
      "Self form reference",
    );
    entry.learnset = [...learn(entry.id)].sort(compare);
    const seen = new Set([entry.id]);
    let parent = entry.baseSpeciesId;
    while (parent !== null) {
      requireValue(!seen.has(parent), "Base species cycle");
      seen.add(parent);
      parent = maps.species.get(parent).baseSpeciesId;
    }
  }
  for (const type of master.types) {
    requireValue(
      type.effectiveness &&
        Object.keys(type.effectiveness).length === master.types.length,
      "Incomplete type chart",
    );
    for (const target of master.types)
      requireValue(
        [0, 0.5, 1, 2].includes(type.effectiveness[target.id]),
        "Invalid type chart",
      );
  }
  requireValue(
    list(master.rulesets) && unique(master.rulesets.map((r) => r.id)),
    "Missing/duplicate rules",
  );
  for (const rule of master.rulesets) {
    const supported = [
      "id",
      "verified",
      "evidence",
      "unsupported",
      "species",
      "items",
      "minTeam",
      "maxTeam",
      "minLevel",
      "maxLevel",
      "maxMoves",
      "maxPoints",
      "speciesClause",
      "itemClause",
      "bannedCombinations",
    ];
    requireValue(
      Object.keys(rule).every((key) => supported.includes(key)),
      "Unknown rule semantics",
    );
    showdownIdSchema.parse(rule.id);
    requireValue(
      rule.verified === true && text(rule.evidence),
      "Rules unverified",
    );
    requireValue(
      Array.isArray(rule.unsupported) && rule.unsupported.length === 0,
      "Unsupported rules",
    );
    refs(rule.species, "species");
    refs(rule.items, "items");
    requireValue(
      [
        rule.minTeam,
        rule.maxTeam,
        rule.minLevel,
        rule.maxLevel,
        rule.maxMoves,
        rule.maxPoints,
      ].every(Number.isSafeInteger),
      "Invalid rule limits",
    );
    requireValue(
      rule.minTeam >= 1 &&
        rule.maxTeam >= rule.minTeam &&
        rule.maxTeam <= 6 &&
        rule.minLevel >= 1 &&
        rule.maxLevel >= rule.minLevel &&
        rule.maxLevel <= 100 &&
        rule.maxMoves >= 1 &&
        rule.maxMoves <= 4 &&
        rule.maxPoints >= 0,
      "Invalid rule bounds",
    );
    requireValue(
      typeof rule.speciesClause === "boolean" &&
        typeof rule.itemClause === "boolean" &&
        Array.isArray(rule.bannedCombinations),
      "Invalid clauses",
    );
    for (const combo of rule.bannedCombinations) refs(combo, "moves");
  }
  master.inputSha256 = pin.sha256;
  master.imagePolicy = { permitted: false, fallback: "text" };
  return canonical(master);
}

export function search(master, query, kind = "species") {
  requireValue(
    kinds.includes(kind) && typeof query === "string",
    "Invalid search",
  );
  const needle = normalizeSearch(query);
  if (!needle) return [];
  return master[kind]
    .filter((entry) =>
      [entry.nameJa, ...entry.aliases].some((name) =>
        normalizeSearch(name).includes(needle),
      ),
    )
    .sort((a, b) => compare(a.id, b.id));
}

export function checkTeam(master, rulesetId, input) {
  const rule = master.rulesets.find((r) => r.id === rulesetId);
  if (!rule || !rule.verified || rule.unsupported.length)
    return {
      status: "unsupported",
      reasons: ["Unknown or unsupported ruleset"],
    };
  const reasons = [];
  let team;
  try {
    requireValue(Array.isArray(input), "Invalid team input");
    team = Array.from(input, (build) => buildSchema.parse(build));
  } catch {
    return { status: "illegal", reasons: ["Invalid domain build"] };
  }
  if (team.length < rule.minTeam || team.length > rule.maxTeam)
    reasons.push("Team size");
  const species = new Set(),
    items = new Set(),
    individuals = new Set();
  for (const build of team) {
    const entry = master.species.find((e) => e.id === build.speciesId);
    if (!entry || !rule.species.includes(build.speciesId)) {
      reasons.push("Species unavailable");
      continue;
    }
    let base = entry;
    const seen = new Set();
    while (base.baseSpeciesId) {
      if (seen.has(base.id))
        return { status: "unsupported", reasons: ["Form cycle"] };
      seen.add(base.id);
      base = master.species.find((e) => e.id === base.baseSpeciesId);
    }
    const individualId = build.id.toLowerCase();
    if (individuals.has(individualId)) reasons.push("Duplicate individual");
    individuals.add(individualId);
    if (rule.speciesClause && species.has(base.id))
      reasons.push("Species clause");
    species.add(base.id);
    if (
      build.itemId !== null &&
      (!rule.items.includes(build.itemId) ||
        (rule.itemClause && items.has(build.itemId)))
    )
      reasons.push("Item clause");
    if (build.itemId !== null) items.add(build.itemId);
    if (!entry.abilities.includes(build.abilityId))
      reasons.push("Ability unavailable");
    if (
      entry.requiredItems?.length &&
      !entry.requiredItems.includes(build.itemId)
    )
      reasons.push("Required form item");
    if (build.natureId !== null && !natureIds.has(build.natureId))
      reasons.push("Nature unavailable");
    if (build.level < rule.minLevel || build.level > rule.maxLevel)
      reasons.push("Level");
    if (
      !build.moves.length ||
      build.moves.length > rule.maxMoves ||
      !unique(build.moves) ||
      build.moves.some((id) => !entry.learnset.includes(id))
    )
      reasons.push("Moves unavailable");
    if (
      rule.bannedCombinations.some((combo) =>
        combo.every((id) => build.moves.includes(id)),
      )
    )
      reasons.push("Move combination");
    if (
      build.statPoints === null ||
      Object.values(build.statPoints).reduce((a, b) => a + b, 0) >
        rule.maxPoints
    )
      reasons.push("Stat points");
  }
  return { status: reasons.length ? "illegal" : "legal", reasons };
}

// Storage contract: putIfAbsent is immutable, get returns bytes, and
// compareAndSwapLatest atomically compares the complete previous pointer.
// versions/<dataVersion>.sha256 permanently binds a version to one digest;
// putIfAbsent must publish complete bytes atomically across all writers.
// Failed staging objects can remain; old keys are never deleted or overwritten.
export async function updateMaster({ acquire, pin, storage, regress }) {
  const previous = await storage.latest();
  try {
    const master = generate(await acquire(), pin);
    requireValue((await regress(master)) === true, "Regression rejected");
    const bytes = encode(master),
      digest = hash(bytes);
    const key = `masters/${master.dataVersion}/${digest}.json`;
    await storage.putIfAbsent(key, bytes);
    requireValue(
      hash(await storage.get(key)) === digest,
      "Stored hash mismatch",
    );
    const versionKey = `versions/${master.dataVersion}.sha256`;
    await storage.putIfAbsent(versionKey, digest);
    requireValue(
      (await storage.get(versionKey)).toString() === digest,
      "Data version content conflict",
    );
    const pointer = { key, sha256: digest, dataVersion: master.dataVersion };
    requireValue(
      await storage.compareAndSwapLatest(previous, pointer),
      "Concurrent update",
    );
    return { status: "updated", pointer };
  } catch (error) {
    const pointer = await storage.latest();
    return {
      status: pointer ? "retained" : "unavailable",
      pointer,
      reason: error.message,
    };
  }
}

export async function readMaster(storage, pointer) {
  requireValue(pointer, "Master unavailable");
  const bytes = await storage.get(pointer.key);
  requireValue(hash(bytes) === pointer.sha256, "Read hash mismatch");
  const master = JSON.parse(bytes);
  requireValue(
    master.dataVersion === pointer.dataVersion && master.schemaVersion === 1,
    "Read version mismatch",
  );
  return master;
}
