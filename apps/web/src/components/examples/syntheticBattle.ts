import type { Battle } from "../../../../../packages/domain/src/battle";
import { battleSchema } from "../../../../../packages/domain/src/battle";
import type { NamedEntry } from "../../CatalogChoice";

const roster = [
  ["rotomwash", "ウォッシュロトム", 157, 157],
  ["garchomp", "ガブリアス", 183, 92],
  ["tatsugiristretchymega", "メガシャリタツ", 150, 150],
  ["incineroar", "ガオガエン", 202, 144],
  ["whimsicott", "エルフーン", 141, 98],
  ["rillaboom", "ゴリランダー", 205, 205],
] as const;

export const syntheticSpecies: NamedEntry[] = roster.map(([id, nameJa]) => ({
  id,
  nameJa,
}));

const identifier = (value: number) =>
  `00000000-0000-4000-8000-${String(value).padStart(12, "0")}`;
const baseBuild = {
  schemaVersion: 1,
  revision: 0,
  id: identifier(301),
  level: 50,
  stats: { hp: 180, atk: 120, def: 100, spa: 90, spd: 100, spe: 110 },
  natureId: null,
  statPoints: null,
  abilityId: null,
  itemId: null,
  moves: [],
};
const ranks = {
  atk: null,
  def: null,
  spa: null,
  spd: null,
  spe: null,
  accuracy: null,
  evasion: null,
};

function member(
  value: number,
  speciesId: string,
  selection: {
    status: "unknown" | "selected" | "not-selected";
    order: number | null;
  },
  owned: boolean,
) {
  return {
    id: identifier(value),
    speciesId,
    startBuild: owned ? { ...baseBuild, speciesId } : null,
    selection,
    revealed: {
      schemaVersion: 1,
      revision: 0,
      pokemonId: identifier(value),
      moves: [],
      abilityId: null,
      itemId: { kind: "unknown" },
    },
  };
}

const own = roster.map(([speciesId], index) =>
  member(
    201 + index,
    speciesId,
    index < 3
      ? { status: "selected", order: index + 1 }
      : { status: "not-selected", order: null },
    true,
  ),
);
const opponent = [
  member(211, "incineroar", { status: "unknown", order: null }, false),
  member(212, "rillaboom", { status: "unknown", order: null }, false),
  null,
  null,
  null,
  null,
];

function hpRow(value: number, maxHp: number, currentHp: number) {
  return {
    pokemonId: identifier(value),
    maxHp,
    state: {
      currentHp: {
        kind: "exact",
        value: currentHp,
        full: currentHp === maxHp,
        fainted: false,
      },
      ranks,
      status: null,
      abilityId: null,
      itemId: { kind: "unknown" },
    },
  };
}

export const syntheticBattle: Battle = battleSchema.parse({
  schemaVersion: 1,
  kind: "battle",
  id: identifier(101),
  revision: 0,
  startedAt: "2026-12-31T00:00:00.000Z",
  status: "active",
  versions: {
    rulesetId: "synthetic",
    dataVersion: "component-catalog",
    engineVersion: "m02-v2",
  },
  partyId: identifier(102),
  partyRevision: 0,
  own,
  opponent,
  latest: {
    activeSlots: { own: [identifier(202)], opponent: [identifier(212)] },
    pokemon: [
      ...roster.map(([, , maxHp, currentHp], index) =>
        hpRow(201 + index, maxHp, currentHp),
      ),
      hpRow(211, 202, 120),
      hpRow(212, 205, 168),
    ],
    weather: null,
    terrain: null,
    screens: {
      own: { reflect: null, lightScreen: null, auroraVeil: null },
      opponent: { reflect: null, lightScreen: null, auroraVeil: null },
    },
  },
  result: null,
});
