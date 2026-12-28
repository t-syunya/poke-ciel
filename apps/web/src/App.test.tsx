import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { App } from "./App";

describe("準備画面", () => {
  it("名称と利用できる範囲を表示する", () => {
    const html = renderToStaticMarkup(createElement(App));
    expect(html).toContain("<h1>PokéCiel</h1>");
    expect(html).toContain(
      "承認済みアカウントでログインすると自由計算を利用できます。",
    );
    expect(html).toContain('<main class="app-main">');
    expect(html).toContain('aria-label="機能切り替え"');
    expect(html.match(/aria-current="page"/g)).toHaveLength(1);
  });
});
