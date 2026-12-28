import { type Build, buildSchema } from "../../domain/src/index.ts";

const keys = ["hp", "atk", "def", "spa", "spd", "spe"] as const;
type Stat = (typeof keys)[number];
type Stats = Record<Stat, number>;
/** Structural view of an M01-validated master; never loads executable sources. */
export type StatMaster = {
  species: {
    id: string;
    baseStats: Stats;
    abilities: string[];
    learnset: string[];
    requiredItems?: string[];
  }[];
  rulesets: {
    id: string;
    verified: boolean;
    unsupported: string[];
    species: string[];
    items: string[];
    minLevel: number;
    maxLevel: number;
    maxMoves: number;
    maxPoints: number;
    bannedCombinations: string[][];
  }[];
};
const natureOrder = [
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
];
const natureStats = ["atk", "def", "spe", "spa", "spd"] as const;
type Validation = {
  status: "legal" | "illegal" | "unsupported" | "unrestricted";
  reasons: string[];
};

export function validatePokemon(
  master: StatMaster,
  rulesetId: string,
  input: unknown,
): Validation {
  const rule = master.rulesets.find((r) => r.id === rulesetId);
  const unspecified = rulesetId === "" || rulesetId === "未選択";
  if (!unspecified && (!rule || !rule.verified || rule.unsupported.length))
    return {
      status: "unsupported",
      reasons: ["Unknown or unsupported ruleset"],
    };
  let build: Build;
  try {
    build = buildSchema.parse(input);
  } catch {
    return { status: "illegal", reasons: ["Invalid domain build"] };
  }
  if (unspecified)
    return build.statPoints === null
      ? { status: "illegal", reasons: ["Stat points"] }
      : { status: "unrestricted", reasons: [] };
  if (!rule)
    return {
      status: "unsupported",
      reasons: ["Unknown or unsupported ruleset"],
    };
  const species = master.species.find((s) => s.id === build.speciesId);
  if (!species || !rule.species.includes(build.speciesId))
    return { status: "illegal", reasons: ["Species unavailable"] };
  const reasons: string[] = [];
  if (!species.abilities.includes(build.abilityId ?? ""))
    reasons.push("Ability unavailable");
  if (build.itemId !== null && !rule.items.includes(build.itemId))
    reasons.push("Item unavailable");
  if (
    species.requiredItems?.length &&
    !species.requiredItems.includes(build.itemId ?? "")
  )
    reasons.push("Required form item");
  if (build.natureId !== null && !natureOrder.includes(build.natureId))
    reasons.push("Nature unavailable");
  if (build.level < rule.minLevel || build.level > rule.maxLevel)
    reasons.push("Level");
  if (
    !build.moves.length ||
    build.moves.length > rule.maxMoves ||
    new Set(build.moves).size !== build.moves.length ||
    build.moves.some((m) => !species.learnset.includes(m))
  )
    reasons.push("Moves unavailable");
  if (
    rule.bannedCombinations.some((combo) =>
      combo.every((m) => build.moves.some((move) => move === m)),
    )
  )
    reasons.push("Move combination");
  if (
    build.statPoints === null ||
    Object.values(build.statPoints).reduce((a, b) => a + b, 0) > rule.maxPoints
  )
    reasons.push("Stat points");
  return { status: reasons.length ? "illegal" : "legal", reasons };
}

/** Champions default level-50 formula; unknown nature/points remain unknown. */
export function calculateStats(
  master: StatMaster,
  rulesetId: string,
  input: unknown,
):
  | { status: "success"; stats: Stats; verified: false }
  | { status: "unsupported"; reasons: string[] } {
  const validation = validatePokemon(master, rulesetId, input);
  if (validation.status !== "legal")
    return { status: "unsupported", reasons: validation.reasons };
  const build = buildSchema.parse(input);
  const species = master.species.find((s) => s.id === build.speciesId);
  if (
    !species ||
    build.level !== 50 ||
    build.natureId === null ||
    build.statPoints === null ||
    species.baseStats.hp === 1
  )
    return {
      status: "unsupported",
      reasons: ["Requires known nature, points, level 50 and HP base above 1"],
    };
  if (
    keys.some(
      (key) =>
        !Number.isInteger(species.baseStats[key]) ||
        species.baseStats[key] < 1 ||
        species.baseStats[key] > 255,
    )
  )
    return { status: "unsupported", reasons: ["Invalid master base stats"] };
  const nature = natureOrder.indexOf(build.natureId);
  const plus = natureStats[Math.floor(nature / 5)];
  const minus = natureStats[nature % 5];
  const stats = {} as Stats;
  for (const key of keys) {
    const base =
      species.baseStats[key] + build.statPoints[key] + (key === "hp" ? 75 : 20);
    stats[key] =
      key === "hp" || plus === minus
        ? base
        : Math.floor(
            (base * (key === plus ? 110 : key === minus ? 90 : 100)) / 100,
          );
  }
  return { status: "success", stats, verified: false };
}
