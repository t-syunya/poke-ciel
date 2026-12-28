import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { CatalogChoice, catalogChoices } from "./CatalogChoice";

const entries = [
  { id: "testone", nameJa: "テスト一", aliases: ["ためし"] },
  { id: "testtwo", nameJa: "テスト二", aliases: [] },
];

describe("M01日本語辞書からの選択", () => {
  it("候補順を指定した検索では一致した項目の優先順を保つ", () => {
    const preferred = [...entries]
      .reverse()
      .concat([{ id: "other", nameJa: "対象外", aliases: [] }]);
    expect(catalogChoices(preferred, "てすと", true)).toEqual([
      entries[1],
      entries[0],
    ]);
    expect(catalogChoices(preferred, "てすと")).toEqual(entries);
  });

  it("かな・半角・別名・IDを検索し、不一致と空検索を扱う", () => {
    expect(catalogChoices(entries, "てすと")).toHaveLength(2);
    expect(catalogChoices(entries, "ﾃｽﾄ二").map((row) => row.id)).toEqual([
      "testtwo",
    ]);
    expect(catalogChoices(entries, "ためし").map((row) => row.id)).toEqual([
      "testone",
    ]);
    expect(catalogChoices(entries, "testtwo").map((row) => row.id)).toEqual([
      "testtwo",
    ]);
    expect(catalogChoices(entries, "未知")).toEqual([]);
    expect(catalogChoices(entries, " ")).toEqual(entries);
    expect(catalogChoices([{ id: "synthetic" }], "synthetic")).toHaveLength(1);
  });
  it("日本語表示と保存IDを分離し、入力原本を変更しない", () => {
    const original = structuredClone(entries);
    const markup = renderToStaticMarkup(
      <CatalogChoice
        label="種族"
        entries={entries}
        value="testtwo"
        onChange={() => {}}
      />,
    );
    expect(markup).toContain('value="testtwo" selected=""');
    expect(markup).toContain("テスト二");
    expect(markup).toContain("種族を検索");
    expect(markup).toContain("<select");
    expect(entries).toEqual(original);
    const unavailable = renderToStaticMarkup(
      <CatalogChoice
        label="持ち物"
        entries={entries}
        value="unknown"
        onChange={() => {}}
      />,
    );
    expect(unavailable).toContain('value="unknown" selected=""');
    expect(unavailable).toContain("不明・選択対象外: unknown");
  });
  it("名称欠損項目をID・別名で検索しても補完名を表示用データへ持ち込まない", () => {
    const unnamed = { id: "unnamed", aliases: ["別名"] };
    for (const query of ["unnamed", "別名"])
      expect(catalogChoices([unnamed], query)).toEqual([unnamed]);
    expect(catalogChoices([unnamed], "unnamed")[0]).not.toHaveProperty(
      "nameJa",
    );
  });

  it("searchOnlyでは候補の検索だけを表示し、選択欄を表示しない", () => {
    const markup = renderToStaticMarkup(
      <CatalogChoice
        label="種族"
        entries={entries}
        value="testone"
        empty="未選択"
        onChange={() => {}}
        searchOnly
      />,
    );
    expect(markup).toContain("種族を検索");
    expect(markup).toContain('role="combobox"');
    expect(markup).toContain("テスト一");
    expect(markup).not.toContain("<select");
    expect(markup).not.toContain("未選択");
  });
});

it("ガブリアスを部分一致・かな・半角入力で検索する", () => {
  const species = [{ id: "garchomp", nameJa: "ガブリアス" }];
  for (const query of ["ガブ", "がぶり", "ｶﾞﾌﾞﾘｱｽ", "ガブリアス"])
    expect(catalogChoices(species, query)).toMatchObject(species);
});
