import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import type {
  PlanningInput,
  PlanningReport,
} from "../../../packages/planning/src/index";
import { PlanningResults } from "./PlanningSupport";

it("renders unknown calculations without zero-valued damage and labels all assumptions", () => {
  const unknown = { status: "unsupported" as const, reason: "未対応の技" };
  const report: PlanningReport = {
    versions: {
      dataVersion: "fixture",
      rulesetId: "fixture",
      engineVersion: "m02-v2",
    },
    candidates: [
      {
        points: 0,
        stats: { status: "unsupported", reasons: ["配分不明"] },
        speed: { status: "unsupported", reasons: ["速度不明"] },
        relations: ["unknown"],
        targets: [unknown],
        decision: "unknown",
        bulk: null,
      },
    ],
    matrix: [{ ally: 0, foe: 0, moveId: "unknown", result: unknown }],
    ranking: [],
    minimumPoints: null,
    minimumSpeedPoints: null,
    coverage: [],
    selectedCoverage: [],
    aggregate: [unknown],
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
    createElement(PlanningResults, { report, input, name: (id) => id }),
  );
  expect(html).toContain("すべて実機未検証");
  expect(html).toContain("未対応: 未対応の技");
  expect(html).toContain("未対応・不明");
  expect(html).toContain("同速");
  expect(html).toContain("異なる相手へのダメージは合算しません");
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
    warnings: ["通常・命中時の仮定"],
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
    coverage: [],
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
    createElement(PlanningResults, { report, input, name: (id) => id }),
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
  expect(html).toContain("通常・命中時の仮定");
});
