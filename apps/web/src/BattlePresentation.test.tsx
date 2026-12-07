import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { OpponentMock, PokemonFrame } from "./BattlePresentation";

it("未知・欠損・許諾未確認で外部画像を生成しない", () => {
  for (const name of [
    "",
    "未知のポケモン",
    "ウォッシュロトム",
    "メガガブリアス",
  ]) {
    const html = renderToStaticMarkup(<PokemonFrame name={name} />);
    expect(html).toContain(name || "未知のポケモン");
    expect(html).toContain("画像未提供（許諾未確認）");
    expect(html).not.toMatch(/<img|https?:|src=/);
  }
});

it("右欄は合成候補・未接続と明示して実統計に見せない", () => {
  const html = renderToStaticMarkup(<OpponentMock />);
  expect(html).toContain("モック・未接続");
  expect(html).toContain("合成fixture");
  expect(html).toContain("使用率・母数・出典は未取得");
});
