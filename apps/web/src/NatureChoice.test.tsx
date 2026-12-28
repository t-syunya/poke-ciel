import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { catalogChoices } from "./CatalogChoice";
import { NatureChoice, natureChoices } from "./NatureChoice";

it("25性格を日本語と保存用IDで検索し、同名や欠落を生じない", () => {
  expect(natureChoices).toHaveLength(25);
  expect(new Set(natureChoices.map((entry) => entry.id)).size).toBe(25);
  expect(new Set(natureChoices.map((entry) => entry.nameJa)).size).toBe(25);
  for (const entry of natureChoices) {
    expect(catalogChoices(natureChoices, entry.nameJa)).toContainEqual(
      expect.objectContaining(entry),
    );
    expect(catalogChoices(natureChoices, entry.id)).toContainEqual(
      expect.objectContaining(entry),
    );
  }
  expect(catalogChoices(natureChoices, "ｲｼﾞｯﾊﾟﾘ")).toEqual([
    expect.objectContaining({ id: "adamant", nameJa: "いじっぱり" }),
  ]);
  expect(catalogChoices(natureChoices, "存在しない性格")).toEqual([]);
});

it("既知・不明・未知の性格を勝手に置き換えず、nullの選択肢を表示する", () => {
  for (const value of ["adamant", null, "future-nature"]) {
    const html = renderToStaticMarkup(
      createElement(NatureChoice, {
        value,
        onChange: () => {
          throw new Error("Rendering must preserve input");
        },
      }),
    );
    expect(html).toContain("性格を検索");
    expect(html).toContain("いじっぱり");
    expect(html).toContain(
      value === "future-nature"
        ? 'value="future-nature" selected=""'
        : value === null
          ? 'value="" selected=""'
          : 'value="adamant" selected=""',
    );
  }
  const unknown = renderToStaticMarkup(
    createElement(NatureChoice, {
      value: "future-nature",
      onChange: () => {},
      unknownValueLabel: "名称不明",
    }),
  );
  expect(unknown).toContain(">名称不明</option>");
  expect(unknown).not.toContain("不明・選択対象外");
});
