import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import type { CalculationResult } from "../../../packages/domain/src/index";
import { CalculationCorrections } from "./CalculationCorrections";

it("Workerの補正記録を通常・急所別に表示し、重複と未知結果の表示を抑止する", () => {
  const versions = {
    rulesetId: "test",
    dataVersion: "test",
    engineVersion: "m02-v2",
  };
  const normal = "補正内訳（通常・各打）: 壁 ×0.5 <test>";
  const critical = "補正内訳（急所・各打）: 壁 急所で無視";
  const result: CalculationResult = {
    status: "partial",
    versions,
    verified: false,
    distribution: {
      condition: "unconditional",
      outcomes: [{ damage: 1, probability: 1 }],
    },
    assumptions: [normal, normal, critical, "Other assumption"],
    warnings: [],
  };
  const before = structuredClone(result);
  const render = (value: CalculationResult) =>
    renderToStaticMarkup(
      createElement(CalculationCorrections, { result: value }),
    );
  const html = render(result);
  expect(html).toContain("適用補正の内訳（実機未検証）");
  expect(html.match(/<li>/g)).toHaveLength(2);
  expect(html).toContain("&lt;test&gt;");
  expect(html).toContain(critical);
  expect(html).not.toContain("Other assumption");
  expect(result).toEqual(before);
  expect(render({ status: "unsupported", versions, reason: "unknown" })).toBe(
    "",
  );
  expect(render({ ...result, assumptions: [] })).toBe("");
});
