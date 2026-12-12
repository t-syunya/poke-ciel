import type { DamageMaster } from "../../../../packages/battle-engine/src/damage";

/**
 * Mock-only synthetic catalog.
 *
 * This file exists so the design mock can run the real damage Worker without
 * the production catalog (`/api/catalog`, auth, D1/R2). Every number here is a
 * mock value; the UI must state that it is synthetic. Do not import this into
 * production routes and do not treat it as game-accurate data.
 */

export const MOCK_DATA_VERSION = "mock-synthetic-1";
export const MOCK_RULESET = "mock";
export const MOCK_ENGINE_VERSION = "m02-v2";

type Stats = {
  hp: number;
  atk: number;
  def: number;
  spa: number;
  spd: number;
  spe: number;
};

export type MockSpecies = {
  /** Showdown id, also used as the PokéAPI sprites lookup form. */
  id: string;
  nameJa: string;
  /** Sprites lookup form (same as id for these species). */
  form: string;
  types: string[];
  baseStats: Stats;
  /** Must be one of the abilities the engine supports for damage. */
  ability: string;
  /** Chooses the synthetic stat-point spread (physical vs special). */
  physical: boolean;
  gender?: "male" | "female";
  moves: string[];
};

type MoveData = {
  id: string;
  nameJa: string;
  type: string;
  category: "physical" | "special";
  basePower: number;
};

// Only moves the engine fixes explicit semantics for. Keeping to the ordinary
// table avoids accidental "unsupported" rows from multi-hit or fixed damage.
const MOCK_MOVE_LIST: MoveData[] = [
  {
    id: "tackle",
    nameJa: "たいあたり",
    type: "normal",
    category: "physical",
    basePower: 40,
  },
  {
    id: "bodyslam",
    nameJa: "のしかかり",
    type: "normal",
    category: "physical",
    basePower: 85,
  },
  {
    id: "flamethrower",
    nameJa: "かえんほうしゃ",
    type: "fire",
    category: "special",
    basePower: 90,
  },
  {
    id: "surf",
    nameJa: "なみのり",
    type: "water",
    category: "special",
    basePower: 90,
  },
  {
    id: "thunderbolt",
    nameJa: "10まんボルト",
    type: "electric",
    category: "special",
    basePower: 90,
  },
  {
    id: "energyball",
    nameJa: "エナジーボール",
    type: "grass",
    category: "special",
    basePower: 90,
  },
  {
    id: "icebeam",
    nameJa: "れいとうビーム",
    type: "ice",
    category: "special",
    basePower: 90,
  },
  {
    id: "bodypress",
    nameJa: "ボディプレス",
    type: "fighting",
    category: "physical",
    basePower: 80,
  },
  {
    id: "earthquake",
    nameJa: "じしん",
    type: "ground",
    category: "physical",
    basePower: 100,
  },
  {
    id: "psychic",
    nameJa: "サイコキネシス",
    type: "psychic",
    category: "special",
    basePower: 90,
  },
  {
    id: "psyshock",
    nameJa: "サイコショック",
    type: "psychic",
    category: "special",
    basePower: 80,
  },
  {
    id: "shadowball",
    nameJa: "シャドーボール",
    type: "ghost",
    category: "special",
    basePower: 80,
  },
  {
    id: "foulplay",
    nameJa: "イカサマ",
    type: "dark",
    category: "physical",
    basePower: 95,
  },
];

export const MOCK_MOVES: Record<string, MoveData> = Object.fromEntries(
  MOCK_MOVE_LIST.map((move) => [move.id, move]),
);

export function mockMoveName(id: string) {
  return MOCK_MOVES[id]?.nameJa ?? id;
}

const ABILITY_NAMES: Record<string, string> = {
  pressure: "プレッシャー",
  technician: "テクニシャン",
  immunity: "めんえき",
  torrent: "げきりゅう",
  static: "せいでんき",
  thickfat: "あついしぼう",
  adaptability: "てきおうりょく",
  furcoat: "ファーコート",
};

export const MOCK_OWN_PARTY: [MockSpecies, ...MockSpecies[]] = [
  {
    id: "garchomp",
    nameJa: "ガブリアス",
    form: "garchomp",
    types: ["dragon", "ground"],
    baseStats: { hp: 108, atk: 130, def: 95, spa: 80, spd: 85, spe: 102 },
    ability: "pressure",
    physical: true,
    moves: ["earthquake", "bodyslam", "bodypress", "tackle"],
  },
  {
    id: "urshifurapidstrike",
    nameJa: "ウーラオス",
    form: "urshifurapidstrike",
    types: ["fighting", "water"],
    baseStats: { hp: 100, atk: 130, def: 100, spa: 63, spd: 60, spe: 97 },
    ability: "pressure",
    physical: true,
    moves: ["surf", "bodypress", "tackle", "bodyslam"],
  },
  {
    id: "gholdengo",
    nameJa: "サーフゴー",
    form: "gholdengo",
    types: ["steel", "ghost"],
    baseStats: { hp: 87, atk: 60, def: 95, spa: 133, spd: 91, spe: 84 },
    ability: "immunity",
    physical: false,
    moves: ["shadowball", "thunderbolt", "psyshock", "psychic"],
  },
  {
    id: "primarina",
    nameJa: "アシレーヌ",
    form: "primarina",
    types: ["water", "fairy"],
    baseStats: { hp: 80, atk: 74, def: 74, spa: 126, spd: 116, spe: 60 },
    ability: "thickfat",
    physical: false,
    gender: "female",
    moves: ["surf", "icebeam", "psychic", "energyball"],
  },
  {
    id: "kingambit",
    nameJa: "ドドゲザン",
    form: "kingambit",
    types: ["dark", "steel"],
    baseStats: { hp: 100, atk: 135, def: 120, spa: 60, spd: 85, spe: 50 },
    ability: "pressure",
    physical: true,
    moves: ["foulplay", "bodypress", "bodyslam", "tackle"],
  },
  {
    id: "indeedeef",
    nameJa: "イエッサン",
    form: "indeedeef",
    types: ["psychic", "normal"],
    baseStats: { hp: 60, atk: 65, def: 55, spa: 105, spd: 95, spe: 85 },
    ability: "static",
    physical: false,
    gender: "female",
    moves: ["psychic", "shadowball", "bodyslam", "tackle"],
  },
];

export const MOCK_OPPONENT_PARTY: [MockSpecies, ...MockSpecies[]] = [
  {
    id: "baxcalibur",
    nameJa: "セグレイブ",
    form: "baxcalibur",
    types: ["dragon", "ice"],
    baseStats: { hp: 115, atk: 145, def: 92, spa: 75, spd: 86, spe: 87 },
    ability: "pressure",
    physical: true,
    moves: ["icebeam", "earthquake", "bodypress", "bodyslam"],
  },
  {
    id: "dragonite",
    nameJa: "カイリュー",
    form: "dragonite",
    types: ["dragon", "flying"],
    baseStats: { hp: 91, atk: 134, def: 95, spa: 100, spd: 100, spe: 80 },
    ability: "thickfat",
    physical: true,
    moves: ["flamethrower", "icebeam", "earthquake", "bodyslam"],
  },
  {
    id: "dragapult",
    nameJa: "ドラパルト",
    form: "dragapult",
    types: ["dragon", "ghost"],
    baseStats: { hp: 88, atk: 120, def: 75, spa: 100, spd: 75, spe: 142 },
    ability: "adaptability",
    physical: false,
    moves: ["shadowball", "thunderbolt", "psychic", "bodyslam"],
  },
  {
    id: "garganacl",
    nameJa: "キョジオーン",
    form: "garganacl",
    types: ["rock"],
    baseStats: { hp: 100, atk: 100, def: 130, spa: 45, spd: 90, spe: 35 },
    ability: "furcoat",
    physical: true,
    moves: ["earthquake", "bodypress", "bodyslam", "tackle"],
  },
  {
    id: "corviknight",
    nameJa: "アーマーガア",
    form: "corviknight",
    types: ["flying", "steel"],
    baseStats: { hp: 98, atk: 87, def: 105, spa: 53, spd: 85, spe: 67 },
    ability: "pressure",
    physical: true,
    moves: ["bodypress", "foulplay", "bodyslam", "tackle"],
  },
  {
    id: "ironvaliant",
    nameJa: "テツノブジン",
    form: "ironvaliant",
    types: ["fairy", "fighting"],
    baseStats: { hp: 74, atk: 130, def: 90, spa: 120, spd: 60, spe: 116 },
    ability: "static",
    physical: false,
    moves: ["psychic", "psyshock", "bodypress", "thunderbolt"],
  },
];

export const MOCK_ALL_SPECIES: MockSpecies[] = [
  ...MOCK_OWN_PARTY,
  ...MOCK_OPPONENT_PARTY,
];

export const MOCK_SPECIES_BY_ID: Record<string, MockSpecies> =
  Object.fromEntries(MOCK_ALL_SPECIES.map((species) => [species.id, species]));

const ALL_TYPES = [
  "normal",
  "fire",
  "water",
  "electric",
  "grass",
  "ice",
  "fighting",
  "poison",
  "ground",
  "flying",
  "psychic",
  "bug",
  "rock",
  "ghost",
  "dragon",
  "dark",
  "steel",
  "fairy",
] as const;

type TypeId = (typeof ALL_TYPES)[number];

function chart(
  overrides: Partial<Record<TypeId, number>>,
): Record<string, number> {
  return Object.fromEntries(
    ALL_TYPES.map((type) => [type, overrides[type] ?? 1]),
  );
}

const EFFECTIVENESS: Record<string, Record<string, number>> = {
  normal: chart({ rock: 0.5, ghost: 0, steel: 0.5 }),
  fire: chart({
    fire: 0.5,
    water: 0.5,
    grass: 2,
    ice: 2,
    bug: 2,
    rock: 0.5,
    dragon: 0.5,
    steel: 2,
  }),
  water: chart({
    fire: 2,
    water: 0.5,
    grass: 0.5,
    ground: 2,
    rock: 2,
    dragon: 0.5,
  }),
  electric: chart({
    water: 2,
    electric: 0.5,
    grass: 0.5,
    ground: 0,
    flying: 2,
    dragon: 0.5,
  }),
  grass: chart({
    fire: 0.5,
    water: 2,
    grass: 0.5,
    poison: 0.5,
    ground: 2,
    flying: 0.5,
    bug: 0.5,
    rock: 2,
    dragon: 0.5,
    steel: 0.5,
  }),
  ice: chart({
    fire: 0.5,
    water: 0.5,
    grass: 2,
    ice: 0.5,
    ground: 2,
    flying: 2,
    dragon: 2,
    steel: 0.5,
  }),
  fighting: chart({
    normal: 2,
    ice: 2,
    poison: 0.5,
    flying: 0.5,
    psychic: 0.5,
    bug: 0.5,
    rock: 2,
    ghost: 0,
    dark: 2,
    steel: 2,
    fairy: 0.5,
  }),
  poison: chart({
    grass: 2,
    poison: 0.5,
    ground: 0.5,
    rock: 0.5,
    ghost: 0.5,
    steel: 0,
    fairy: 2,
  }),
  ground: chart({
    fire: 2,
    electric: 2,
    grass: 0.5,
    poison: 2,
    flying: 0,
    bug: 0.5,
    rock: 2,
    steel: 2,
  }),
  flying: chart({
    electric: 0.5,
    grass: 2,
    fighting: 2,
    bug: 2,
    rock: 0.5,
    steel: 0.5,
  }),
  psychic: chart({ fighting: 2, poison: 2, psychic: 0.5, dark: 0, steel: 0.5 }),
  bug: chart({
    fire: 0.5,
    grass: 2,
    fighting: 0.5,
    poison: 0.5,
    flying: 0.5,
    psychic: 2,
    ghost: 0.5,
    dark: 2,
    steel: 0.5,
    fairy: 0.5,
  }),
  rock: chart({
    fire: 2,
    ice: 2,
    fighting: 0.5,
    ground: 0.5,
    flying: 2,
    bug: 2,
    steel: 0.5,
  }),
  ghost: chart({ normal: 0, psychic: 2, ghost: 2, dark: 0.5 }),
  dragon: chart({ dragon: 2, steel: 0.5, fairy: 0 }),
  dark: chart({ fighting: 0.5, psychic: 2, ghost: 2, dark: 0.5, fairy: 0.5 }),
  steel: chart({
    fire: 0.5,
    water: 0.5,
    electric: 0.5,
    ice: 2,
    rock: 2,
    steel: 0.5,
    fairy: 2,
  }),
  fairy: chart({
    fire: 0.5,
    fighting: 2,
    poison: 0.5,
    dragon: 2,
    dark: 2,
    steel: 0.5,
  }),
};

export type MockCatalog = DamageMaster & {
  species: (DamageMaster["species"][number] & { nameJa: string })[];
  moves: (DamageMaster["moves"][number] & { nameJa: string })[];
  abilities: { id: string; nameJa: string }[];
  items: { id: string; nameJa: string }[];
};

function statPointsFor(species: MockSpecies) {
  return species.physical
    ? { hp: 32, atk: 32, def: 2, spa: 0, spd: 0, spe: 0 }
    : { hp: 32, atk: 0, def: 0, spa: 32, spd: 2, spe: 0 };
}

export { statPointsFor };

export const mockCatalog: MockCatalog = {
  dataVersion: MOCK_DATA_VERSION,
  rulesets: [
    {
      id: MOCK_RULESET,
      verified: true,
      unsupported: [],
      species: MOCK_ALL_SPECIES.map((species) => species.id),
      items: [],
      minLevel: 50,
      maxLevel: 50,
      maxMoves: 4,
      maxPoints: 66,
      bannedCombinations: [],
    },
  ],
  species: MOCK_ALL_SPECIES.map((species) => ({
    id: species.id,
    nameJa: species.nameJa,
    baseStats: { ...species.baseStats },
    abilities: [species.ability],
    learnset: [...species.moves],
    types: [...species.types],
  })),
  moves: MOCK_MOVE_LIST.map((move) => ({
    id: move.id,
    nameJa: move.nameJa,
    type: move.type,
    category: move.category,
    basePower: move.basePower,
  })),
  types: Object.entries(EFFECTIVENESS).map(([id, effectiveness]) => ({
    id,
    effectiveness,
  })),
  abilities: Object.entries(ABILITY_NAMES).map(([id, nameJa]) => ({
    id,
    nameJa,
  })),
  items: [],
};
