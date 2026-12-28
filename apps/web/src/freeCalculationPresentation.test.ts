import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import type { CalculationResult } from "../../../packages/domain/src/index";
import { CatalogChoice } from "./CatalogChoice";
import type { FreeDraft } from "./freeCalculationModel";
import {
  catalogDisplayName,
  correctionInputLabel,
  distributionConditionLabel,
  legalitySummary,
  presentationDetail,
  presentationReason,
  presentCalculationResult,
  rankLabels,
  rulesetDisplayName,
  screensLabel,
  statLabels,
  statusLabel,
  terrainLabel,
  weatherLabel,
} from "./freeCalculationPresentation";

const catalog = {
  abilities: [{ id: "pressure", nameJa: "試験特性" }],
  items: [{ id: "choiceband", nameJa: "試験道具" }],
  moves: [{ id: "tackle", nameJa: "試験技" }],
  rulesets: [{ id: "synthetic", nameJa: "試験ルール" }],
};

it("自由計算の項目と分布条件を日本語化し、未知値に内部IDを出さない", () => {
  expect(statLabels).toMatchObject({
    hp: "HP",
    atk: "攻撃",
    def: "防御",
    spa: "特攻",
    spd: "特防",
    spe: "素早さ",
  });
  expect(rankLabels).toMatchObject({ accuracy: "命中", evasion: "回避" });
  expect(statusLabel("healthy")).toBe("状態なし");
  expect(statusLabel("brn")).toBe("やけど");
  expect(statusLabel("unknown")).toBe("名称不明");
  expect(statusLabel("constructor")).toBe("名称不明");
  expect(weatherLabel("none")).toBe("なし");
  expect(weatherLabel("sun")).toBe("にほんばれ");
  expect(weatherLabel("unknown")).toBe("名称不明");
  expect(weatherLabel("constructor")).toBe("名称不明");
  expect(terrainLabel("grassyterrain")).toBe("グラスフィールド");
  expect(terrainLabel("constructor")).toBe("名称不明");
  expect(distributionConditionLabel("on-hit")).toBe("通常（命中時）");
  expect(distributionConditionLabel("on-critical-hit")).toBe("急所（命中時）");
  expect(distributionConditionLabel("unconditional")).toBe(
    "命中・急所率を含む無条件分布",
  );
  expect(distributionConditionLabel("unknown")).toBe("不明");
  expect(distributionConditionLabel("constructor")).toBe("不明");
  expect(
    screensLabel({ reflect: true, lightScreen: false, auroraVeil: null }),
  ).toBe("リフレクター");
  expect(
    screensLabel({ reflect: false, lightScreen: false, auroraVeil: false }),
  ).toBe("なし");
});

it("カタログ名は日本語を優先し、名称欠損と未知IDは名称不明にする", () => {
  expect(catalogDisplayName(catalog.moves, "tackle")).toBe("試験技");
  expect(catalogDisplayName(catalog.moves, "unknown")).toBe("名称不明");
  expect(catalogDisplayName([{ id: "missing-name" }], "missing-name")).toBe(
    "名称不明",
  );
  expect(rulesetDisplayName({ id: "synthetic", nameJa: "試験ルール" })).toBe(
    "試験ルール",
  );
  expect(rulesetDisplayName({ id: "synthetic" })).toBe("名称不明");
  expect(rulesetDisplayName({ id: "first" }, 1)).toBe("名称不明（1）");
  expect(rulesetDisplayName({ id: "second", nameJa: "  " }, 2)).toBe(
    "名称不明（2）",
  );
});

it("検査失敗と計算理由を日本語化し、未知の英語を露出しない", () => {
  expect(
    legalitySummary({
      status: "illegal",
      reasons: ["Species unavailable", "Unknown check"],
    }),
  ).toBe("非合法 / 種族が利用できません / 確認が必要な条件");
  expect(presentationReason("Invalid domain context; Unknown check")).toBe(
    "計算入力が不正です / 未対応の計算条件",
  );
  expect(presentationReason("constructor")).toBe("未対応の計算条件");
  expect(presentationReason("エンジン m02-v1 では無条件分布は未対応です")).toBe(
    "エンジン m02-v1 では無条件分布は未対応です",
  );
  expect(
    presentationDetail(
      "Master critical probability 0.5; no additional critical effects",
      catalog,
    ),
  ).toBe("マスター急所率 0.5。追加の急所効果なし");
  expect(
    presentationDetail(
      "Independent master critical probability 0.5 and damage roll for every strike",
      catalog,
    ),
  ).toBe("各打でマスター急所率 0.5 とダメージ乱数を独立に判定します");
  expect(presentationDetail("constructor", catalog)).toBe("計算条件の詳細");
});

it("補正入力を日本語名へ置換し、HP等の表記を維持する", () => {
  const draft = {
    weather: "sun",
    terrain: "grassyterrain",
    attacker: {
      state: { abilityId: "pressure", itemId: null },
    },
    defender: {
      state: { abilityId: "missing", itemId: { kind: "unknown" } },
      screens: { reflect: true, lightScreen: false, auroraVeil: null },
    },
  } as unknown as Pick<
    FreeDraft,
    "weather" | "terrain" | "attacker" | "defender"
  >;
  expect(correctionInputLabel(draft, catalog)).toBe(
    "天候 にほんばれ / フィールド グラスフィールド / 特性 試験特性 → 名称不明 / 持ち物 なし → 不明 / 壁 リフレクター",
  );
});

it("計算診断の補正内訳を日本語化し、元の結果と内部契約を変更しない", () => {
  const versions = {
    rulesetId: "synthetic",
    dataVersion: "fixture",
    engineVersion: "m02-v2",
  };
  const result: CalculationResult = {
    status: "partial",
    versions,
    verified: false,
    distribution: {
      condition: "unconditional",
      outcomes: [{ damage: 10, probability: 1 }],
    },
    assumptions: [
      "補正内訳（通常・各打）: 攻撃補正: 特性 pressure / 相手特性 pressure / 道具 choiceband / 天候 sun、攻撃参照: 使用者 atk、防御参照: 相手 def、HP依存威力: floor(150 × 1 / 2) → 75",
      "Hit probability and critical probability conditional on hitting are explicit inputs",
      "Unknown new engine detail",
    ],
    warnings: [
      "Not hardware-verified; do not exclude candidates",
      "Move accuracy and critical rules are not hardware-verified; do not exclude candidates",
    ],
  };
  const original = structuredClone(result);
  const presented = presentCalculationResult(result, catalog);
  if (presented.status !== "partial") throw new Error("partial expected");
  expect(presented.assumptions).toEqual([
    "補正内訳（通常・各打）: 攻撃補正: 特性 試験特性 / 相手特性 試験特性 / 道具 試験道具 / 天候 にほんばれ、攻撃参照: 使用者 攻撃、防御参照: 相手 防御、HP依存威力: 切り捨て(150 × 1 / 2) → 75",
    "命中率と命中時の急所率は明示入力です",
    "計算条件の詳細",
  ]);
  expect(presented.warnings).toEqual([
    "実機未検証です。候補除外の根拠には使用しないでください",
    "技の命中・急所仕様は実機未検証です。候補除外の根拠には使用しないでください",
  ]);
  expect(result).toEqual(original);

  expect(
    presentCalculationResult(
      {
        status: "unsupported",
        versions,
        reason: "Invalid domain context; Unknown check",
      },
      catalog,
    ),
  ).toEqual({
    status: "unsupported",
    versions,
    reason: "計算入力が不正です / 未対応の計算条件",
  });
});

it("自由計算のカタログ選択は名称欠損と未知値を名称不明にでき、既存画面の既定表示を保つ", () => {
  const props = {
    label: "特性",
    entries: [{ id: "pressure" }],
    value: "unknown",
    onChange: () => {},
  };
  const html = renderToStaticMarkup(
    createElement(CatalogChoice, {
      ...props,
      missingNameLabel: "名称不明",
      unknownValueLabel: "名称不明",
    }),
  );
  expect(html).toContain('value="unknown"');
  expect(html).toContain(">名称不明</option>");
  expect(html).not.toContain(">pressure<");
  expect(html).not.toContain("不明・選択対象外");
  expect(renderToStaticMarkup(createElement(CatalogChoice, props))).toContain(
    "不明・選択対象外: unknown",
  );
});
