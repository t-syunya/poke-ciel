import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { MockWorkspace } from "./MockWorkspace";

it("renders the mock workspace without network data", () => {
  const html = renderToStaticMarkup(<MockWorkspace />);
  expect(html).toContain("合成データ");
  expect(html).toContain("ガブリアス");
  expect(html).toContain("テツノブジン");
  expect(html).toContain("相手の型（計算用）");
  expect(html).toContain("判明している相手の情報");
});

it("keeps implementation notes out of the workspace", () => {
  const html = renderToStaticMarkup(<MockWorkspace />);
  expect(html).not.toContain("推定の根拠");
  expect(html).not.toContain("Worker");
  expect(html).not.toContain("未接続");
  expect(html).not.toContain("未実装");
});
