import type { BattleMember } from "../../../../../packages/domain/src/battle";
import {
  inferenceResultSchema,
  showdownIdSchema,
} from "../../../../../packages/domain/src/index";
import {
  OpponentInference,
  type OpponentInferenceState,
} from "../../BattlePresentation";
import type { ComponentExample } from "../ComponentCatalog";
import { syntheticBattle, syntheticSpecies } from "./syntheticBattle";

const baseOpponent = syntheticBattle.opponent[0];
if (!baseOpponent) throw new Error("Synthetic battle must have an opponent");

const knownOpponent: BattleMember = {
  ...baseOpponent,
  revealed: {
    ...baseOpponent.revealed,
    moves: [
      showdownIdSchema.parse("fakeout"),
      showdownIdSchema.parse("knockoff"),
    ],
    abilityId: showdownIdSchema.parse("intimidate"),
    itemId: null,
  },
};

const unobservedOpponent: BattleMember = {
  ...baseOpponent,
  revealed: {
    ...baseOpponent.revealed,
    moves: [],
    abilityId: null,
    itemId: { kind: "unknown" },
  },
};

const facts = {
  moves: [
    { id: "fakeout", nameJa: "ねこだまし" },
    { id: "knockoff", nameJa: "はたきおとす" },
    { id: "flareblitz", nameJa: "フレアドライブ" },
    { id: "partingshot", nameJa: "すてゼリフ" },
  ],
  abilities: [{ id: "intimidate", nameJa: "いかく" }],
  items: [],
};

const candidateResult = inferenceResultSchema.parse({
  schemaVersion: 1,
  revision: 0,
  targetPokemonId: baseOpponent.id,
  candidates: [
    {
      build: {
        schemaVersion: 1,
        revision: 0,
        id: "00000000-0000-4000-8000-000000000501",
        speciesId: "incineroar",
        level: 50,
        stats: { hp: 202, atk: 181, def: 144, spa: 90, spd: 110, spe: 90 },
        natureId: "adamant",
        statPoints: { hp: 2, atk: 32, def: 0, spa: 0, spd: 0, spe: 32 },
        abilityId: "intimidate",
        itemId: null,
        moves: ["fakeout", "knockoff", "flareblitz", "partingshot"],
      },
      weight: 0.75,
      listed: true,
    },
  ],
  weightMeaning: "approximate",
  contradictions: [],
  observationIds: [],
  observationHash: "component-catalog",
  search: { explored: 1, unexplored: 0, cutoffReason: null },
  versions: {
    rulesetId: "synthetic",
    dataVersion: "component-catalog",
    engineVersion: "m02-v2",
    inferenceVersion: "component-catalog",
    metaVersion: "component-catalog",
  },
  calculatedAt: "2026-12-31T00:00:00.000Z",
  expiresAt: "2027-01-01T00:00:00.000Z",
});

const emptyResult = { ...candidateResult, candidates: [] };

function render(inference: OpponentInferenceState, opponent: BattleMember) {
  return (
    <OpponentInference
      inference={inference}
      opponent={opponent}
      species={syntheticSpecies}
      facts={facts}
    />
  );
}

export const opponentInferenceExample: ComponentExample = {
  name: "OpponentInference",
  states: [
    {
      name: "判明情報",
      render: () => render({ status: "ready", result: null }, knownOpponent),
    },
    {
      name: "未観測",
      render: () =>
        render({ status: "idle", result: null }, unobservedOpponent),
    },
    {
      name: "推定中",
      render: () =>
        render({ status: "loading", result: null }, unobservedOpponent),
    },
    {
      name: "候補あり",
      render: () =>
        render({ status: "ready", result: candidateResult }, knownOpponent),
    },
    {
      name: "候補なし",
      render: () =>
        render({ status: "ready", result: emptyResult }, knownOpponent),
    },
  ],
};
