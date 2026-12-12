import type { DamageMaster } from "../../../../packages/battle-engine/src/damage";
import type { Battle } from "../../../../packages/domain/src/battle";
import { type Build, buildSchema } from "../../../../packages/domain/src/index";
import { opponentBaseline } from "../battleCalculationModel";
import { type MockSpecies, statPointsFor } from "./mockCatalog";

/** Champions-style stat points: at most 32 per stat and 66 in total. */
export const MOCK_POINTS_PER_STAT = 32;
export const MOCK_POINTS_TOTAL = 66;

export const MOCK_STAT_KEYS = [
  "hp",
  "atk",
  "def",
  "spa",
  "spd",
  "spe",
] as const;

export type MockStatKey = (typeof MOCK_STAT_KEYS)[number];
export type MockStatPoints = Record<MockStatKey, number>;

export type MockSpread = {
  natureId: string;
  statPoints: MockStatPoints;
};

export const MOCK_STAT_LABELS: Record<MockStatKey, string> = {
  hp: "HP",
  atk: "攻撃",
  def: "防御",
  spa: "特攻",
  spd: "特防",
  spe: "素早",
};

const NATURE_ORDER = [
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
] as const;

const NATURE_NAMES: Record<string, string> = {
  hardy: "がんばりや",
  lonely: "さみしがり",
  brave: "ゆうかん",
  adamant: "いじっぱり",
  naughty: "やんちゃ",
  bold: "ずぶとい",
  docile: "すなお",
  relaxed: "のんき",
  impish: "わんぱく",
  lax: "のうてんき",
  timid: "おくびょう",
  hasty: "せっかち",
  serious: "まじめ",
  jolly: "ようき",
  naive: "むじゃき",
  modest: "ひかえめ",
  mild: "おっとり",
  quiet: "れいせい",
  bashful: "てれや",
  rash: "うっかりや",
  calm: "おだやか",
  gentle: "おとなしい",
  sassy: "なまいき",
  careful: "しんちょう",
  quirky: "きまぐれ",
};

// Mirrors the engine's nature table: +10% / -10% on two of atk/def/spe/spa/spd.
const NATURE_STATS = ["atk", "def", "spe", "spa", "spd"] as const;

export type MockNature = {
  id: string;
  nameJa: string;
  plus: MockStatKey | null;
  minus: MockStatKey | null;
};

export const MOCK_NATURES: MockNature[] = NATURE_ORDER.map((id, index) => {
  const plus = NATURE_STATS[Math.floor(index / 5)] ?? "atk";
  const minus = NATURE_STATS[index % 5] ?? "atk";
  return {
    id,
    nameJa: NATURE_NAMES[id] ?? id,
    plus: plus === minus ? null : plus,
    minus: plus === minus ? null : minus,
  };
});

export function mockNature(natureId: string): MockNature | null {
  return MOCK_NATURES.find((nature) => nature.id === natureId) ?? null;
}

export function mockNatureEffect(natureId: string) {
  const nature = mockNature(natureId);
  if (!nature?.plus || !nature.minus) return null;
  return { plus: nature.plus, minus: nature.minus };
}

/** A physical/special spread that matches each synthetic species. */
export function defaultMockSpread(species: MockSpecies): MockSpread {
  return {
    natureId: species.physical ? "adamant" : "modest",
    statPoints: { ...statPointsFor(species) },
  };
}

export function mockPointTotal(statPoints: MockStatPoints) {
  return MOCK_STAT_KEYS.reduce((sum, key) => sum + statPoints[key], 0);
}

/**
 * Adds or removes points without exceeding the per-stat or total budget.
 * Lowering another stat frees points for the next change.
 */
export function setMockPoint(
  spread: MockSpread,
  key: MockStatKey,
  rawValue: number,
): MockSpread {
  const others = mockPointTotal(spread.statPoints) - spread.statPoints[key];
  const value = Math.max(
    0,
    Math.min(
      MOCK_POINTS_PER_STAT,
      MOCK_POINTS_TOTAL - others,
      Math.round(rawValue),
    ),
  );
  return {
    ...spread,
    statPoints: { ...spread.statPoints, [key]: value },
  };
}

/**
 * The calculation-only opponent build. It starts from the shared baseline and
 * overrides only the assumed spread; it is never written back to a member.
 */
export function mockOpponentBuild(
  master: DamageMaster,
  battle: Battle,
  id: string,
  spread: MockSpread,
): Build {
  const baseline = opponentBaseline(master, battle, id);
  return buildSchema.parse({
    ...baseline,
    natureId: spread.natureId,
    statPoints: { ...spread.statPoints },
  });
}
