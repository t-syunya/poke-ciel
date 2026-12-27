import { describe, expect, it } from "vitest";
import type { DamageMaster } from "../../../packages/battle-engine/src/damage";
import {
  prepareBattle,
  setOpponent,
  setSelection,
} from "../../../packages/domain/src/battle";
import {
  buildSchema,
  individualSchema,
  partySchema,
  showdownIdSchema,
} from "../../../packages/domain/src/index";
import rawBuild from "../../../tests/fixtures/domain/build-v1.json";
import {
  historyCalculationDraft,
  historyCalculationTargets,
  historyOpponentAssumptions,
} from "./historyCalculationModel";

function required<T>(value: T | null | undefined): T {
  if (value == null) throw new Error("Missing fixture value");
  return value;
}

const master: DamageMaster = {
  dataVersion: "old",
  species: [
    {
      id: "synthetic",
      baseStats: { hp: 80, atk: 80, def: 80, spa: 80, spd: 80, spe: 80 },
      abilities: ["pressure"],
      learnset: ["tackle", "bodyslam"],
      types: ["normal"],
    },
  ],
  moves: [
    {
      id: "tackle",
      type: "normal",
      category: "physical",
      basePower: 40,
      accuracy: 100,
      critRatio: 1,
    },
    {
      id: "bodyslam",
      type: "normal",
      category: "physical",
      basePower: 85,
      accuracy: 100,
      critRatio: 1,
    },
  ],
  types: [{ id: "normal", effectiveness: { normal: 1 } }],
  rulesets: [
    {
      id: "synthetic",
      verified: true,
      unsupported: [],
      species: ["synthetic"],
      items: [],
      minLevel: 50,
      maxLevel: 50,
      maxMoves: 4,
      maxPoints: 66,
      bannedCombinations: [],
    },
  ],
};

function battleFixture() {
  const build = buildSchema.parse({
    ...rawBuild,
    id: crypto.randomUUID(),
    speciesId: "synthetic",
    moves: ["tackle"],
  });
  const individual = individualSchema.parse({
    schemaVersion: 1,
    revision: build.revision,
    id: build.id,
    kind: "individual",
    build,
    memo: "",
    boxId: null,
  });
  const party = partySchema.parse({
    schemaVersion: 1,
    revision: 0,
    kind: "party",
    id: crypto.randomUUID(),
    name: "履歴確認",
    rulesetId: "synthetic",
    dataVersion: "old",
    engineVersion: "m02-v1",
    slots: [build.id, null, null, null, null, null],
  });
  const versions = {
    rulesetId: "synthetic",
    dataVersion: "old",
    engineVersion: "m02-v1",
  };
  return setOpponent(
    prepareBattle(
      party,
      [individual],
      versions,
      () => ({ status: "legal", reasons: [] }),
      {
        id: crypto.randomUUID(),
        startedAt: "2026-12-06T00:00:00.000Z",
        nextPokemonId: () => crypto.randomUUID(),
      },
    ),
    0,
    "synthetic",
    crypto.randomUUID(),
  );
}

describe("履歴の計算入力", () => {
  it("当時版の完全一致を保ち、最新版を別の版として独立に複製する", () => {
    const battle = battleFixture();
    const original = structuredClone(battle);
    const targets = historyCalculationTargets(battle).initial;
    const latestMaster = { ...structuredClone(master), dataVersion: "new" };
    const recorded = historyCalculationDraft(
      battle,
      master,
      "recorded",
      targets,
    );
    const latest = historyCalculationDraft(
      battle,
      latestMaster,
      "latest",
      targets,
    );
    expect(recorded.versions).toEqual(battle.versions);
    expect(latest.versions).toEqual({
      rulesetId: battle.versions.rulesetId,
      dataVersion: "new",
      engineVersion: "m02-v2",
    });
    recorded.attacker.build.moves.push(
      "bodyslam" as (typeof recorded.attacker.build.moves)[number],
    );
    recorded.attacker.state.ranks.atk = 6;
    recorded.defender.build.moves.length = 0;
    expect(latest.attacker.build.moves).toEqual(["tackle"]);
    expect(latest.defender.build.moves.length).toBeGreaterThan(0);
    expect(battle).toEqual(original);
  });

  it("版・ルール・種族・対象の欠損を別版や既定値で代用しない", () => {
    const battle = battleFixture();
    const targets = historyCalculationTargets(battle).initial;
    expect(() =>
      historyCalculationDraft(
        battle,
        { ...structuredClone(master), dataVersion: "new" },
        "recorded",
        targets,
      ),
    ).toThrow(/記録と一致/);
    expect(() =>
      historyCalculationDraft(
        battle,
        { ...structuredClone(master), rulesets: [] },
        "latest",
        targets,
      ),
    ).toThrow(/ルール/);
    expect(() =>
      historyCalculationDraft(
        battle,
        { ...structuredClone(master), species: [] },
        "latest",
        targets,
      ),
    ).toThrow(/種族/);
    expect(() =>
      historyCalculationDraft(battle, master, "recorded", {
        ...targets,
        own: crypto.randomUUID(),
      }),
    ).toThrow(/対象/);
  });

  it("選出順を計算対象の既定値に使い、期限切れ推定を持ち込まない", () => {
    let battle = battleFixture();
    const firstOwn = required(battle.own[0]);
    const secondOwn = crypto.randomUUID() as typeof firstOwn.id;
    const secondBuild = firstOwn.startBuild
      ? buildSchema.parse({
          ...structuredClone(firstOwn.startBuild),
          id: crypto.randomUUID(),
        })
      : null;
    battle.own[1] = {
      ...structuredClone(firstOwn),
      id: secondOwn,
      startBuild: secondBuild,
      revealed: { ...structuredClone(firstOwn.revealed), pokemonId: secondOwn },
    };
    const latest = required(battle.latest);
    const firstState = required(
      latest.pokemon.find((row) => row.pokemonId === firstOwn.id),
    );
    battle.latest = {
      ...latest,
      weather: showdownIdSchema.parse("rain"),
      terrain: showdownIdSchema.parse("electricterrain"),
      pokemon: [
        ...latest.pokemon,
        { ...structuredClone(firstState), pokemonId: secondOwn },
      ].map((row) => ({
        ...row,
        maxHp: 300,
        state: {
          ...row.state,
          currentHp: {
            kind: "exact" as const,
            value: 1,
            full: false,
            fainted: false,
          },
          status: "brn" as const,
          ranks: { ...row.state.ranks, atk: 6 },
        },
      })),
    };
    battle = setSelection(battle, "own", secondOwn, {
      status: "selected",
      order: 1,
    });
    battle = setSelection(battle, "own", firstOwn.id, {
      status: "selected",
      order: 2,
    });
    const candidates = historyCalculationTargets(battle);
    expect(candidates.initial.own).toBe(secondOwn);
    expect(candidates.own.map((row) => row.slot)).toEqual([2, 1]);
    const draft = historyCalculationDraft(
      battle,
      master,
      "recorded",
      candidates.initial,
    );
    expect(draft.attacker.state.currentHp).toBeNull();
    expect(draft.attacker.state.status).toBe("healthy");
    expect(draft.attacker.state.ranks.atk).toBe(0);
    expect(draft.weather).toBe("none");
    expect(draft.terrain).toBe("none");
  });

  it("未判明の相手情報だけを計算用の仮定として示す", () => {
    const unknown = required(battleFixture().opponent[0]);
    expect(historyOpponentAssumptions(unknown)).toEqual([
      "計算用の仮定（履歴の判明情報ではありません）: 相手はレベル50・配分0・がんばりや。両欄ともランク0・状態異常なし・壁・天候・フィールドなし。",
      "相手の特性は未判明のため、対象版カタログの先頭候補を計算に使います。",
      "相手の技は未判明のため、対象版カタログの習得技先頭4件を計算に使います。",
      "相手の持ち物は未判明のため、計算用に「なし」として補います。判明した「なし」とは区別してください。",
    ]);
    const knownNoItem = structuredClone(unknown);
    knownNoItem.revealed = {
      ...knownNoItem.revealed,
      abilityId: showdownIdSchema.parse("pressure"),
      itemId: null,
      moves: [showdownIdSchema.parse("tackle")],
    };
    expect(historyOpponentAssumptions(knownNoItem)).toEqual([
      "計算用の仮定（履歴の判明情報ではありません）: 相手はレベル50・配分0・がんばりや。両欄ともランク0・状態異常なし・壁・天候・フィールドなし。",
    ]);
  });
});
