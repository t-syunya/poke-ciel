import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import type {
  PlanningInput,
  PlanningReport,
} from "../../../packages/planning/src/index";
import { PlanningResults } from "./PlanningSupport";

const catalog = {
  abilities: [{ id: "pressure", nameJa: "試験特性" }],
  items: [{ id: "choiceband", nameJa: "試験道具" }],
  moves: [{ id: "tackle", nameJa: "試験技" }],
  rulesets: [{ id: "synthetic", nameJa: "試験ルール" }],
};

const names = {
  name: (id: string) => (id === "base" ? "テスト" : "名称不明"),
  moveName: (id: string) => (id === "tackle" ? "試験技" : "名称不明"),
  rulesetName: (id: string) => (id === "synthetic" ? "試験ルール" : "名称不明"),
  typeName: (id: string) => (id === "normal" ? "ノーマル" : "名称不明"),
  catalog,
};

it("renders unknown calculations without zero-valued damage and labels all assumptions", () => {
  const unknown = {
    status: "unsupported" as const,
    reason: "Positive, consistent exact target HP required",
  };
  const report: PlanningReport = {
    versions: {
      dataVersion: "fixture",
      rulesetId: "synthetic",
      engineVersion: "m02-v2",
    },
    candidates: [
      {
        points: 0,
        stats: {
          status: "unsupported",
          reasons: ["Stat points", "Future stat failure"],
        },
        speed: {
          status: "unsupported",
          reasons: ["Unsupported speed ability"],
        },
        relations: ["unknown"],
        targets: [unknown],
        decision: "unknown",
        bulk: null,
      },
    ],
    matrix: [{ ally: 0, foe: 0, moveId: "unknown", result: unknown }],
    ranking: [
      {
        side: "ally",
        index: 0,
        result: {
          status: "unsupported",
          reasons: ["Unknown speed state or field"],
        },
      },
    ],
    minimumPoints: null,
    minimumSpeedPoints: null,
    coverage: [
      {
        type: "normal",
        factors: [1],
        weak: 0,
        resist: 0,
        immune: 0,
        unknown: 0,
      },
    ],
    selectedCoverage: [],
    aggregate: [
      {
        status: "unsupported",
        reason: "All selected attacks must be supported",
      },
      { status: "unsupported", reason: "Future aggregate failure" },
    ],
  };
  // Only presentation fields are consumed; mechanics use the tested planner.
  const input = {
    distribution: "conditional",
    hits: 1,
    axis: "spe",
    trickRoom: false,
    selection: [],
    allies: [],
    foes: [],
  } as unknown as PlanningInput;
  const html = renderToStaticMarkup(
    createElement(PlanningResults, { report, input, ...names }),
  );
  expect(html).toContain("すべて実機未検証");
  expect(html).toContain("版: fixture / 試験ルール / m02-v2");
  expect(html).toContain("能力配分がルールの範囲外です / 確認が必要な条件");
  expect(html).toContain("未対応の素早さ特性です");
  expect(html).toContain(
    "未対応: 防御側のHPが正確かつ整合している必要があります",
  );
  expect(html).toContain("未対応: 素早さの状態またはフィールドが不明です");
  expect(html).toContain(
    "合算未対応: 選択したすべての攻撃を計算できる必要があります",
  );
  expect(html).toContain("合算未対応: 未対応の計算条件");
  expect(html).toContain("<th>ノーマル</th>");
  expect(html).toContain("未対応・不明");
  expect(html).toContain("同速");
  expect(html).toContain("異なる相手へのダメージは合算しません");
  expect(html).not.toContain("synthetic");
  expect(html).not.toContain(">normal<");
  expect(html).not.toContain("Future ");
  expect(html).not.toContain("0.00%");
  expect(html).not.toContain("<meter");
});

it("renders allocation probability meters and the fixed-target aggregate", () => {
  const known = {
    status: "partial" as const,
    min: 24,
    max: 28,
    hp: 27,
    ko: 0.375,
    guaranteedKO: false,
    guaranteedSurvival: false,
    outcomes: [{ damage: 24, probability: 1 }],
    warnings: [
      "補正内訳（通常・各打）: 使用者 atk ×1.5 / 道具 choiceband / 特性 pressure",
      "Conditioned on a landed non-critical hit",
      "Future assumption",
    ],
  };
  const report: PlanningReport = {
    versions: { dataVersion: "v", rulesetId: "r", engineVersion: "m02-v2" },
    candidates: [
      {
        points: 0,
        stats: { status: "unsupported", reasons: ["表示テスト"] },
        speed: { status: "unsupported", reasons: ["表示テスト"] },
        relations: ["tie"],
        targets: [known],
        decision: "not-met",
        bulk: null,
      },
    ],
    matrix: [{ ally: 0, foe: 0, moveId: "tackle", result: known }],
    ranking: [],
    minimumPoints: null,
    minimumSpeedPoints: null,
    coverage: [
      {
        type: "normal",
        factors: [1],
        weak: 0,
        resist: 0,
        immune: 0,
        unknown: 0,
      },
    ],
    selectedCoverage: [],
    aggregate: [{ status: "partial", min: 48, max: 56, ko: 1 }],
  };
  const input = {
    distribution: "unconditional",
    goal: "attack",
    hits: 2,
    axis: "atk",
    trickRoom: false,
    selection: [0, 1],
    allies: [],
    foes: [],
  } as unknown as PlanningInput;
  const html = renderToStaticMarkup(
    createElement(PlanningResults, { report, input, ...names }),
  );
  expect(html).toContain("37.50%");
  expect(html).toContain("自分から相手への攻撃");
  expect(html).toContain('aria-label="配分0 相手1 相手の撃破率"');
  const survivalHtml = renderToStaticMarkup(
    createElement(PlanningResults, {
      report,
      input: { ...input, goal: "survive" },
      name: (id) => id,
    }),
  );
  expect(survivalHtml).toContain("相手から自分への攻撃");
  expect(survivalHtml).toContain("自分の被撃破率 37.50%");
  expect(survivalHtml).toContain("自分の生存率 62.50%");
  expect(survivalHtml).toContain('aria-label="配分0 相手1 自分の被撃破率"');
  expect(survivalHtml).not.toContain("相手の撃破率");
  expect(html).toContain('value="0.375"');
  expect(html).toContain("合算 48〜56");
  expect(html).toContain("命中・急所率を含む無条件");
  expect(html).toContain("使用者 攻撃 ×1.5 / 道具 試験道具 / 特性 試験特性");
  expect(html).toContain("命中かつ非急所の条件です");
  expect(html).toContain("計算条件の詳細");
  expect(html).toContain("試験技");
  expect(html).not.toContain("choiceband");
  expect(html).not.toContain("pressure");
  expect(html).not.toContain("Future assumption");
});
