import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import type { CalculationResult } from "../../../packages/domain/src/index";
import {
  BattleDamageDisplay,
  type BattleDamageDisplayState,
  type BattleDamageRow,
} from "./BattleDamageDisplay";

const versions = { rulesetId: "r", dataVersion: "d", engineVersion: "m02-v2" };
const rows: readonly BattleDamageRow[] = [
  { key: "own", side: "own", moveName: "技A", critical: false },
  { key: "opp", side: "opponent", moveName: "技B", critical: true },
];
type Outcome = { damage: number; probability: number };

function distribution(...outcomes: Outcome[]) {
  return { condition: "unconditional" as const, outcomes };
}

function render(state: BattleDamageDisplayState, input = rows) {
  return renderToStaticMarkup(
    <BattleDamageDisplay title="実際の状態で計算" rows={input} state={state} />,
  );
}

function success(
  verified: boolean,
  outcomes: readonly Outcome[] = [
    { damage: 20, probability: 0.5 },
    { damage: 30, probability: 0.5 },
  ],
): CalculationResult {
  return {
    status: "success",
    versions,
    verified,
    distribution: distribution(...outcomes),
  };
}

function partial(verified: boolean): CalculationResult {
  return {
    status: "partial",
    versions,
    verified,
    distribution: distribution({ damage: 40, probability: 1 }),
    assumptions: ["仮定"],
    warnings: ["警告"],
  };
}

const unsupported: CalculationResult = {
  status: "unsupported",
  versions,
  reason: "理由",
};

it("計算中は見出しと技行を保ち、各セルにダッシュだけを表示する", () => {
  const html = render({ status: "calculating" });
  expect(html).toContain('<section aria-label="実際の状態で計算">');
  expect(html).toContain("<h4>実際の状態で計算</h4>");
  expect(html).toContain("<p>計算中</p>");
  expect(html).toContain(
    "<tr><td>与ダメージ</td><td>技A</td><td>通常</td><td>—</td></tr><tr><td>被ダメージ</td><td>技B</td><td>急所</td><td>—</td></tr>",
  );
});

it("失敗時は再試行を案内し、計算中や旧値を表示しない", () => {
  const html = render({ status: "failed" });
  expect(html).toContain('<p role="alert">計算できませんでした。');
  expect(html).toContain("状態を変更して再試行してください。");
  expect(html.match(/<td>—<\/td>/g)).toHaveLength(2);
  expect(html).not.toMatch(/計算中|20–30|未検証の条件/);
});

it("成功結果は確率が正のダメージだけを範囲表示する", () => {
  const html = render({
    status: "complete",
    results: [
      success(true, [
        { damage: 1, probability: 0 },
        { damage: 20, probability: 0.25 },
        { damage: 35, probability: 0.75 },
        { damage: 999, probability: 0 },
      ]),
    ],
  });
  expect(html).toContain("<td>20–35</td>");
  expect(html).not.toMatch(/1–999|role="alert"|計算中/);
});

it("未検証の成功・partial結果は参考値の警告を表示する", () => {
  const successHtml = render({ status: "complete", results: [success(false)] });
  const partialHtml = render({
    status: "complete",
    results: [partial(false)],
  });
  for (const html of [successHtml, partialHtml]) {
    expect(html).toContain(
      '<p role="alert">未検証の条件を含みます。計算結果は参考値です。</p>',
    );
  }
  expect(partialHtml).toContain("<td>40–40</td>");
});

it("未対応は候補を除外しないと表示し、失敗alertや旧値を出さない", () => {
  const html = render({ status: "complete", results: [unsupported] });
  expect(html.match(/<td>未対応・候補を除外しません<\/td>/g)).toHaveLength(1);
  expect(html).not.toMatch(/role="alert"|計算できませんでした。|20–30/);
});

it("技行がない場合は既存の不足案内だけを表示する", () => {
  const html = render({ status: "calculating" }, []);
  expect(html).toContain("計算できる技がありません。");
  expect(html).toContain("「相手の全習得技を展開」を有効にしてください。");
  expect(html).not.toMatch(/計算中|<td>/);
});
