import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { calculateDamage } from "../../../packages/battle-engine/src/calculation";
import type { DamageMaster } from "../../../packages/battle-engine/src/damage";
import {
  prepareBattle,
  revealBattleInfo,
  setLatestState,
  setOpponent,
  setSelection,
} from "../../../packages/domain/src/battle";
import {
  compareBattleState,
  createBattleEditor,
} from "../../../packages/domain/src/battle-editor";
import {
  buildSchema,
  type CalculationResult,
  individualSchema,
  partySchema,
  showdownIdSchema,
  uuidSchema,
  workerRequestSchema,
} from "../../../packages/domain/src/index";
import rawBuild from "../../../tests/fixtures/domain/build-v1.json";
import { BattleCalculation, type BattleCatalog } from "./BattleCalculation";
import { BattleEditorView } from "./BattleWorkspace";
import * as calculationModel from "./battleCalculationModel";

const {
  battleCalculations,
  battleSelectionEntries,
  createBattleCalculationRunner,
  opponentBaseline,
} = calculationModel;

const id = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const master: DamageMaster = {
  dataVersion: "synthetic",
  species: [
    {
      id: "fixture",
      baseStats: { hp: 80, atk: 80, def: 80, spa: 80, spd: 80, spe: 80 },
      abilities: ["pressure"],
      learnset: ["tackle", "bodyslam", "growl"],
      types: ["normal"],
    },
  ],
  moves: [
    { id: "tackle", type: "normal", category: "physical", basePower: 40 },
    { id: "bodyslam", type: "normal", category: "physical", basePower: 85 },
    { id: "growl", type: "normal", category: "status", basePower: 0 },
  ],
  types: [{ id: "normal", effectiveness: { normal: 1 } }],
  rulesets: [
    {
      id: "synthetic",
      verified: true,
      unsupported: [],
      species: ["fixture"],
      items: [],
      minLevel: 50,
      maxLevel: 50,
      maxMoves: 4,
      maxPoints: 66,
      bannedCombinations: [],
    },
  ],
};
function fixture() {
  const build = buildSchema.parse({
    ...rawBuild,
    speciesId: "fixture",
    abilityId: "pressure",
    itemId: null,
    level: 50,
    natureId: "hardy",
    moves: ["tackle", "bodyslam"],
    statPoints: { hp: 0, atk: 0, def: 0, spa: 0, spd: 0, spe: 0 },
  });
  const individual = individualSchema.parse({
    schemaVersion: 1,
    revision: 0,
    kind: "individual",
    id: build.id,
    build,
    boxId: null,
    memo: "",
  });
  const versions = {
    rulesetId: "synthetic",
    dataVersion: "synthetic",
    engineVersion: "m02-v2",
  };
  const party = partySchema.parse({
    schemaVersion: 1,
    revision: 0,
    kind: "party",
    id: id(1),
    name: "fixture",
    ...versions,
    slots: [individual.id, null, null, null, null, null],
  });
  let battle = setOpponent(
    prepareBattle(
      party,
      [individual],
      versions,
      () => ({ status: "legal", reasons: [] }),
      {
        id: id(2),
        startedAt: "2026-12-06T00:00:00.000Z",
        nextPokemonId: () => id(3),
      },
    ),
    0,
    "fixture",
    id(4),
  );
  if (!battle.latest) throw new Error("Missing latest");
  battle.latest.activeSlots = {
    own: [uuidSchema.parse(id(3))],
    opponent: [uuidSchema.parse(id(4))],
  };
  battle = setLatestState(battle, battle.latest);
  return battle;
}

describe("対戦計算の事実と仮定", () => {
  it("場に出していない未確認選出も比較でき、実際の場・選出・状態を変更しない", () => {
    const battle = setOpponent(fixture(), 1, "fixture", id(5));
    if (!battle.latest) throw new Error("Missing latest");
    battle.latest.activeSlots.own = [];
    const before = structuredClone(battle);
    const rows = battleCalculations(
      master,
      battle,
      opponentBaseline(master, battle, id(5)),
      true,
      { own: id(3), opponent: id(5) },
    );
    expect(rows).toHaveLength(10);
    expect(rows[0]?.context.defender.id).toBe(id(5));
    expect(battle).toEqual(before);
    expect(battle.opponent[1]?.selection.status).toBe("unknown");
    expect(
      battleCalculations(
        master,
        battle,
        opponentBaseline(master, battle, id(5)),
        true,
        {
          own: id(99),
          opponent: id(5),
        },
      ),
    ).toEqual([]);
    expect(() =>
      battleCalculations(
        master,
        battle,
        opponentBaseline(master, battle, id(4)),
        true,
        {
          own: id(3),
          opponent: id(5),
        },
      ),
    ).toThrow("Stale");
  });
  it("準備中の双方の技と通常/急所を作り、原本・未知情報を変更しない", () => {
    const battle = fixture();
    const before = structuredClone(battle);
    const assumption = opponentBaseline(master, battle, id(4));
    const rows = battleCalculations(master, battle, assumption, true);
    expect(rows).toHaveLength(10);
    expect(rows.map((row) => row.side)).toEqual([
      "own",
      "own",
      "own",
      "own",
      "opponent",
      "opponent",
      "opponent",
      "opponent",
      "opponent",
      "opponent",
    ]);
    for (const row of rows) {
      expect(row.context.attackerState.ranks.atk).toBe(0);
      expect(row.context.defenderState.currentHp?.kind).toBe("exact");
    }
    expect(
      calculateDamage(master, battle.versions, rows[0]?.context),
    ).toMatchObject({
      status: "partial",
      distribution: { outcomes: expect.any(Array) },
    });
    expect(battle).toEqual(before);
    expect(battle.opponent[0]?.revealed.moves).toEqual([]);
  });
  it("相手の判明技だけ表示し、全習得技展開で未対応技も保持する", () => {
    let battle = fixture();
    const member = battle.opponent[0];
    if (!member) throw new Error("Missing opponent");
    battle = revealBattleInfo(battle, {
      ...member.revealed,
      moves: [showdownIdSchema.parse("bodyslam")],
    });
    const assumption = opponentBaseline(master, battle, id(4));
    const known = battleCalculations(master, battle, assumption, false);
    expect(
      known.filter((row) => row.side === "opponent").map((row) => row.moveId),
    ).toEqual(["bodyslam", "bodyslam"]);
    const expanded = battleCalculations(master, battle, assumption, true);
    const unknown = expanded.find((row) => row.moveId === "growl");
    expect(unknown).toBeDefined();
    expect(
      calculateDamage(master, battle.versions, unknown?.context),
    ).toMatchObject({ status: "unsupported" });
    expect(
      expanded.find((row) => row.side === "opponent" && row.moveId === "tackle")
        ?.context.attacker.moves,
    ).toEqual(["tackle"]);
  });
  it("全技展開でもカタログ未収録の判明技を消さず、重複を除いて未対応として表示する", () => {
    const battle = fixture();
    const member = battle.opponent[0];
    if (!member) throw new Error("Missing opponent");
    const revealed = revealBattleInfo(battle, {
      ...member.revealed,
      moves: [
        showdownIdSchema.parse("unknownmove"),
        showdownIdSchema.parse("tackle"),
      ],
    });
    const before = structuredClone(revealed);
    const rows = battleCalculations(
      master,
      revealed,
      opponentBaseline(master, revealed, id(4)),
      true,
    ).filter((row) => row.side === "opponent");
    expect(rows.map((row) => row.moveId)).toEqual([
      "unknownmove",
      "unknownmove",
      "tackle",
      "tackle",
      "bodyslam",
      "bodyslam",
      "growl",
      "growl",
    ]);
    expect(
      calculateDamage(master, revealed.versions, rows[0]?.context),
    ).toMatchObject({
      status: "unsupported",
    });
    expect(revealed).toEqual(before);
  });
  it("入力最大HPと計算用構築の不一致を具体的に警告して計算を止める", () => {
    const battle = fixture();
    const row = battle.latest?.pokemon[0];
    if (!row) throw new Error("Missing state");
    row.maxHp = 100;
    row.state.currentHp = {
      kind: "exact",
      value: 100,
      full: true,
      fainted: false,
    };
    expect(() =>
      battleCalculations(
        master,
        battle,
        opponentBaseline(master, battle, id(4)),
        true,
      ),
    ).toThrow("自分の入力最大HP 100 と計算用構築の最大HP 155");
  });
  it("HP0・ランク±6・壁・仮想状態を計算へ渡し、実際は保持する", () => {
    const battle = fixture();
    const virtual = structuredClone(battle);
    const row = virtual.latest?.pokemon[0];
    if (!row || !virtual.latest) throw new Error("Missing latest");
    row.maxHp = 155;
    row.state.currentHp = {
      kind: "exact",
      value: 0,
      full: false,
      fainted: true,
    };
    row.state.ranks.atk = 6;
    row.state.ranks.def = -6;
    virtual.latest.screens.own.reflect = true;
    const results = battleCalculations(
      master,
      virtual,
      opponentBaseline(master, battle, id(4)),
      false,
    );
    expect(results[0]?.context.attackerState.currentHp).toMatchObject({
      value: 0,
    });
    expect(results[0]?.context.attackerState.ranks).toMatchObject({
      atk: 6,
      def: -6,
    });
    expect(results[0]?.context.attackerScreens.reflect).toBe(true);
    expect(battle.latest?.pokemon[0]?.state.currentHp).toBeNull();
  });
  it("仮想の双方HP・天候・フィールド・壁を計算入力へ反映し、実際のbattleと計算結果を分離する", () => {
    const battle = fixture();
    const actualBefore = structuredClone(battle);
    const virtual = structuredClone(battle);
    const own = virtual.latest?.pokemon.find((row) => row.pokemonId === id(3));
    const opponent = virtual.latest?.pokemon.find(
      (row) => row.pokemonId === id(4),
    );
    if (!virtual.latest || !own || !opponent)
      throw new Error("Missing virtual state");
    own.maxHp = 155;
    own.state.currentHp = {
      kind: "exact",
      value: 101,
      full: false,
      fainted: false,
    };
    opponent.maxHp = 155;
    opponent.state.currentHp = {
      kind: "exact",
      value: 77,
      full: false,
      fainted: false,
    };
    virtual.latest.weather = showdownIdSchema.parse("sun");
    virtual.latest.terrain = showdownIdSchema.parse("grassyterrain");
    virtual.latest.screens.own = {
      reflect: true,
      lightScreen: false,
      auroraVeil: false,
    };
    virtual.latest.screens.opponent = {
      reflect: false,
      lightScreen: true,
      auroraVeil: true,
    };
    const virtualBefore = structuredClone(virtual);
    const rows = battleCalculations(
      master,
      virtual,
      opponentBaseline(master, battle, id(4)),
      true,
    );
    const actualOwn = battleCalculations(
      master,
      battle,
      opponentBaseline(master, battle, id(4)),
      true,
    ).find((row) => row.side === "own");
    expect(actualOwn?.context).toMatchObject({
      weather: "none",
      terrain: "none",
      attackerState: { currentHp: { value: 155, full: true } },
      attackerScreens: {
        reflect: false,
        lightScreen: false,
        auroraVeil: false,
      },
    });
    const ownRow = rows.find((row) => row.side === "own");
    const opponentRow = rows.find((row) => row.side === "opponent");
    expect(ownRow?.context).toMatchObject({
      weather: "sun",
      terrain: "grassyterrain",
      attackerState: { currentHp: { value: 101 } },
      defenderState: { currentHp: { value: 77 } },
      attackerScreens: { reflect: true, lightScreen: false, auroraVeil: false },
      defenderScreens: {
        reflect: false,
        lightScreen: true,
        auroraVeil: true,
      },
    });
    expect(opponentRow?.context).toMatchObject({
      weather: "sun",
      terrain: "grassyterrain",
      attackerState: { currentHp: { value: 77 } },
      defenderState: { currentHp: { value: 101 } },
      attackerScreens: {
        reflect: false,
        lightScreen: true,
        auroraVeil: true,
      },
      defenderScreens: { reflect: true, lightScreen: false, auroraVeil: false },
    });
    expect(
      calculateDamage(master, battle.versions, actualOwn?.context),
    ).toMatchObject({ status: "partial" });
    expect(
      calculateDamage(master, virtual.versions, ownRow?.context),
    ).toMatchObject({ status: "unsupported" });
    expect(virtual).toEqual(virtualBefore);
    expect(battle).toEqual(actualBefore);
  });
  it("対象なしは送信せず、旧対象の仮定・カタログ版違いを拒否する", () => {
    const battle = fixture();
    const assumption = opponentBaseline(master, battle, id(4));
    const replacement = setOpponent(battle, 0, "fixture", id(5));
    if (!replacement.latest) throw new Error("Missing latest");
    expect(battleCalculations(master, replacement, assumption, true)).toEqual(
      [],
    );
    replacement.latest.activeSlots.opponent = [uuidSchema.parse(id(5))];
    expect(() =>
      battleCalculations(master, replacement, assumption, true),
    ).toThrow("Stale");
    expect(() =>
      battleCalculations(
        { ...master, dataVersion: "other" },
        battle,
        assumption,
        true,
      ),
    ).toThrow("version");
    expect(() => opponentBaseline(master, battle, id(99))).toThrow();
  });
  it("手動状態・判明情報は計算用仮定より優先し、不正な配分を送信しない", () => {
    let battle = fixture();
    const own = battle.own[0];
    if (!own || !battle.latest) throw new Error("Missing member");
    battle = revealBattleInfo(battle, {
      ...own.revealed,
      abilityId: showdownIdSchema.parse("static"),
      itemId: null,
    });
    const assumption = opponentBaseline(master, battle, id(4));
    const context = battleCalculations(
      master,
      battle,
      { ...assumption, itemId: showdownIdSchema.parse("choiceband") },
      false,
    )[0]?.context;
    expect(context?.attackerState.abilityId).toBe("static");
    expect(context?.attackerState.itemId).toBeNull();
    expect(context?.defenderState.itemId).toBe("choiceband");
    if (!battle.latest?.pokemon[0]) throw new Error("Missing state");
    battle.latest.pokemon[0].state.abilityId =
      showdownIdSchema.parse("pressure");
    expect(
      battleCalculations(master, battle, assumption, false)[0]?.context
        .attackerState.abilityId,
    ).toBe("pressure");
    expect(() =>
      battleCalculations(
        master,
        battle,
        {
          ...assumption,
          statPoints: { hp: 33, atk: 0, def: 0, spa: 0, spd: 0, spe: 0 },
        },
        false,
      ),
    ).toThrow();
  });
});

describe("対戦画面の計算接続", () => {
  const catalog: BattleCatalog = {
    ...master,
    species: master.species.map((row) => ({ ...row, nameJa: "試験個体" })),
    moves: master.moves.map((row) => ({
      ...row,
      nameJa:
        row.id === "tackle"
          ? "たいあたり"
          : row.id === "bodyslam"
            ? "のしかかり"
            : "なきごえ",
    })),
    abilities: [{ id: "pressure", nameJa: "プレッシャー" }],
    items: [],
  };
  it("編集画面に実際と仮想の技一覧を同時に接続し、仮定・未検証を明示する", () => {
    const battle = fixture();
    const before = structuredClone(battle);
    const editor = compareBattleState(
      createBattleEditor(battle),
      battle.latest,
    );
    const html = renderToStaticMarkup(
      createElement(BattleEditorView, {
        editor,
        change: vi.fn(),
        species: catalog.species,
        master: catalog,
      }),
    );
    expect(html).toContain("実際の状態で計算");
    expect(html).toContain("仮想の状態で計算");
    expect(html.match(/たいあたり/g)).toHaveLength(4);
    expect(html).toContain("通常");
    expect(html).toContain("急所");
    expect(html).toContain("全習得技を展開");
    expect(html).toContain("未検証の計算は参考値");
    expect(html).toContain("統計は使用していません");
    expect(html).toContain("判明情報へ保存されません");
    expect(battle).toEqual(before);
  });
  it("部品カタログ用の指定では計算表示をWorker境界へ渡さない", () => {
    const battle = fixture();
    const editor = compareBattleState(
      createBattleEditor(battle),
      battle.latest,
    );
    const html = renderToStaticMarkup(
      createElement(BattleEditorView, {
        editor,
        change: vi.fn(),
        species: catalog.species,
        master: catalog,
        enableCalculation: false,
      }),
    );
    expect(html).toContain("この表示例では計算を実行しません。");
    expect(html).not.toContain("実際の状態で計算");
    expect(html).not.toContain("仮想の状態で計算");
  });
  it("通常表示は日本語の種族名・技名・配分ラベルを使い、内部IDを表示しない", () => {
    const html = renderToStaticMarkup(
      createElement(BattleCalculation, {
        targets: { own: id(3), opponent: id(4) },
        change: vi.fn(),
        editor: createBattleEditor(fixture()),
        master: catalog,
      }),
    );
    expect(html).toContain("試験個体");
    expect(html).toContain("たいあたり");
    expect(html).toContain("攻撃配分");
    expect(html).toContain("特攻配分");
    expect(html).toContain("素早さ配分");
    expect(html).not.toContain("atk配分");
    expect(html).not.toContain("spa配分");
    expect(html).not.toContain(">fixture<");
    expect(html).not.toContain(">tackle<");
  });
  it("名称欠損と未知IDは名称不明と表示し、内部IDや英語の補完表示を出さない", () => {
    const battle = fixture();
    const opponent = battle.opponent[0];
    if (!opponent) throw new Error("Missing opponent");
    const revealed = revealBattleInfo(battle, {
      ...opponent.revealed,
      abilityId: showdownIdSchema.parse("unknownability"),
      itemId: showdownIdSchema.parse("unknownitem"),
      moves: [showdownIdSchema.parse("unknownmove")],
    });
    const missingNames: BattleCatalog = {
      ...catalog,
      species: catalog.species.map(({ nameJa: _, ...row }) => row),
      moves: catalog.moves.map(({ nameJa: _, ...row }) => row),
      abilities: [{ id: "pressure" }],
      items: [],
    };
    const html = renderToStaticMarkup(
      createElement(BattleCalculation, {
        targets: { own: id(3), opponent: id(4) },
        change: vi.fn(),
        editor: createBattleEditor(revealed),
        master: missingNames,
      }),
    );
    expect(html.match(/>名称不明<\/option>/g)).toHaveLength(3);
    expect(html).toContain(">名称不明</td>");
    expect(html).not.toContain("不明・選択対象外");
    expect(html).not.toContain(">unknownmove<");
    expect(html).not.toContain(">unknownability</option>");
    expect(html).not.toContain(">unknownitem</option>");
    expect(html).not.toContain(">fixture<");

    const unknownSpecies = renderToStaticMarkup(
      createElement(BattleCalculation, {
        targets: { own: id(3), opponent: id(4) },
        change: vi.fn(),
        editor: createBattleEditor(
          setOpponent(fixture(), 0, "unknownspecies", id(4)),
        ),
        master: catalog,
      }),
    );
    expect(unknownSpecies).toContain("名称不明");
    expect(unknownSpecies).not.toContain("unknownspecies");
  });
  it("計算時の同期例外は日本語の案内へ変換し、最大HP不整合の診断だけを保持する", () => {
    const catalogMismatch = renderToStaticMarkup(
      createElement(BattleCalculation, {
        targets: { own: id(3), opponent: id(4) },
        change: vi.fn(),
        editor: createBattleEditor(fixture()),
        master: { ...catalog, dataVersion: "other" },
      }),
    );
    expect(catalogMismatch).toContain(
      "カタログの版が一致しません。カタログを更新して再試行してください。",
    );
    expect(catalogMismatch).not.toContain("Catalog version mismatch");

    const stale = vi
      .spyOn(calculationModel, "battleCalculations")
      .mockImplementationOnce(() => {
        throw new TypeError("Stale opponent assumption");
      });
    try {
      const staleHtml = renderToStaticMarkup(
        createElement(BattleCalculation, {
          targets: { own: id(3), opponent: id(4) },
          change: vi.fn(),
          editor: createBattleEditor(fixture()),
          master: catalog,
        }),
      );
      expect(staleHtml).toContain(
        "相手の計算用仮定が古くなりました。計算対象を選び直して再試行してください。",
      );
      expect(staleHtml).not.toContain("Stale opponent assumption");
    } finally {
      stale.mockRestore();
    }

    const battle = fixture();
    const row = battle.latest?.pokemon[0];
    if (!row) throw new Error("Missing state");
    row.maxHp = 100;
    row.state.currentHp = {
      kind: "exact",
      value: 100,
      full: true,
      fainted: false,
    };
    const maxHpMismatch = renderToStaticMarkup(
      createElement(BattleCalculation, {
        targets: { own: id(3), opponent: id(4) },
        change: vi.fn(),
        editor: createBattleEditor(battle),
        master: catalog,
      }),
    );
    expect(maxHpMismatch).toContain(
      "自分の入力最大HP 100 と計算用構築の最大HP 155 が一致しません。最大HPまたは計算用構築を修正してください。",
    );
  });
  it("未選択対象・カタログ欠落は数値を出さず説明する", () => {
    const battle = fixture();
    if (!battle.latest) throw new Error("Missing latest");
    battle.latest.activeSlots.opponent = [];
    expect(
      renderToStaticMarkup(
        createElement(BattleCalculation, {
          editor: createBattleEditor(battle),
          master: catalog,
          targets: { own: id(3), opponent: "" },
          change: () => {},
        }),
      ),
    ).toContain("準備中も計算できます");
    battle.latest.activeSlots.opponent = [uuidSchema.parse(id(4))];
    expect(
      renderToStaticMarkup(
        createElement(BattleCalculation, {
          editor: createBattleEditor(battle),
          master: { ...catalog, species: [] },
          targets: { own: id(3), opponent: id(4) },
          change: () => {},
        }),
      ),
    ).toContain("固定版カタログの対象を確認できない");
  });
  it("選出順・先発を射影し、計算対象ボタンへ表示する", () => {
    const source = fixture().own[0];
    if (!source) throw new Error("Missing own member");
    const member = (n: number, selection: (typeof source)["selection"]) => ({
      ...structuredClone(source),
      id: uuidSchema.parse(id(n)),
      selection,
    });
    const entries = battleSelectionEntries([
      member(10, { status: "selected", order: 2 }),
      null,
      member(11, { status: "selected", order: 1 }),
      member(12, { status: "selected", order: null }),
      member(13, { status: "not-selected", order: 1 }),
    ]);
    expect(
      entries.map(({ slot, order, lead }) => ({ slot, order, lead })),
    ).toEqual([
      { slot: 3, order: 1, lead: true },
      { slot: 1, order: 2, lead: false },
      { slot: 4, order: null, lead: false },
      { slot: 5, order: 1, lead: false },
    ]);

    let battle = setOpponent(fixture(), 1, "fixture", id(5));
    battle = setSelection(battle, "opponent", id(5), {
      status: "selected",
      order: 1,
    });
    battle = setSelection(battle, "opponent", id(4), {
      status: "selected",
      order: 2,
    });
    const html = renderToStaticMarkup(
      createElement(BattleCalculation, {
        targets: { own: id(3), opponent: id(5) },
        change: vi.fn(),
        editor: createBattleEditor(battle),
        master: catalog,
      }),
    );
    const buttons = Array.from(
      html.matchAll(/<button[^>]*aria-label="([^"]+)"[^>]*>(.*?)<\/button>/g),
      (match) => ({ label: match[1], body: match[2] }),
    );
    expect(buttons).toEqual([
      { label: "1: 試験個体", body: "1: 試験個体" },
      { label: "2: 試験個体（先発）", body: "2: 試験個体（先発）" },
      { label: "1: 試験個体（選出順2）", body: "1: 試験個体（選出順2）" },
    ]);
  });
});

describe("対戦Workerの寿命", () => {
  const rows = () => {
    const battle = fixture();
    return battleCalculations(
      master,
      battle,
      opponentBaseline(master, battle, id(4)),
      false,
    );
  };
  it("144件で分割し順序を保ち、途中キャンセル後は次のバッチを送らない", async () => {
    const source = rows();
    const input = Array.from({ length: 290 }, (_, index) => {
      const row = source[index % source.length];
      if (!row) throw new Error("Missing calculation row");
      return row;
    });
    const expected = input.map((row) =>
      calculateDamage(master, row.context.versions, row.context),
    );
    let offset = 0;
    const run = vi.fn(async (requests: unknown[]) => {
      const results = expected.slice(offset, offset + requests.length);
      offset += requests.length;
      return { status: "completed", results };
    });
    const publish = vi.fn();
    const runner = createBattleCalculationRunner(
      () => ({ run, dispose: vi.fn() }),
      publish,
    );
    await runner.run(input);
    expect(run.mock.calls.map(([batch]) => batch.length)).toEqual([
      144, 144, 2,
    ]);
    expect(publish.mock.lastCall).toEqual([expected, false]);
    run.mockClear();
    run.mockImplementation(async () => {
      runner.cancel();
      return { status: "completed", results: expected.slice(0, 144) };
    });
    await runner.run(input);
    expect(run).toHaveBeenCalledOnce();
    expect(publish.mock.lastCall).toEqual([null, false]);
  });
  it("高速切替・キャンセル後の遅延成功/失敗を捨て、最新版だけ表示する", async () => {
    const pending: {
      resolve: (value: {
        status: string;
        results: CalculationResult[];
      }) => void;
      reject: (error: Error) => void;
      dispose: ReturnType<typeof vi.fn>;
    }[] = [];
    const publish = vi.fn();
    const runner = createBattleCalculationRunner(() => {
      const dispose = vi.fn();
      return {
        dispose,
        run: () =>
          new Promise((resolve, reject) =>
            pending.push({ resolve, reject, dispose }),
          ),
      };
    }, publish);
    const first = runner.run(rows());
    const latest = rows();
    const second = runner.run(latest);
    expect(pending[0]?.dispose).toHaveBeenCalledOnce();
    pending[1]?.resolve({
      status: "completed",
      results: latest.map((row) =>
        calculateDamage(master, row.context.versions, row.context),
      ),
    });
    await second;
    const count = publish.mock.calls.length;
    pending[0]?.reject(new Error("late crash"));
    await first;
    expect(publish).toHaveBeenCalledTimes(count);
    expect(publish.mock.lastCall?.[0]).toHaveLength(latest.length);
    const third = runner.run(rows());
    runner.cancel();
    pending[2]?.resolve({ status: "completed", results: [] });
    await third;
    expect(publish.mock.lastCall).toEqual([null, false]);
  });
  it("共通Worker契約で送信し、不完全バッチを数値として表示しない", async () => {
    const publish = vi.fn();
    const run = vi.fn(async (requests: unknown[]) => {
      for (const request of requests)
        expect(workerRequestSchema.parse(request).kind).toBe("calculate");
      return { status: "completed", results: [] };
    });
    const dispose = vi.fn();
    const runner = createBattleCalculationRunner(
      () => ({ run, dispose }),
      publish,
    );
    await runner.run(rows());
    expect(publish.mock.lastCall).toEqual([null, true]);
    expect(dispose).toHaveBeenCalledOnce();
    await runner.run([]);
    expect(run).toHaveBeenCalledOnce();
    expect(publish.mock.lastCall).toEqual([null, false]);
  });
});
