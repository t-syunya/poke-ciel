import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import type { BattleState } from "../../../packages/domain/src/battle";
import { OpponentMock, PokemonFrame, pokemonName } from "./BattlePresentation";

vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useState: () => [undefined, () => {}],
}));

const imageRoot =
  "https://raw.githubusercontent.com/PokeAPI/sprites/d7b009d97244ac1454f6ef44ed808ad5b9f8edab/sprites/pokemon";

it("既知の種族名はカタログ名、名称欠損・未登録は名称不明、ID未指定は未知として解決する", () => {
  const species = [
    { id: "rotomwash", nameJa: "ウォッシュロトム" },
    { id: "nameless" },
    { id: "blank", nameJa: "  " },
  ];
  expect(pokemonName(species, "rotomwash")).toBe("ウォッシュロトム");
  expect(pokemonName(species, "missing")).toBe("名称不明");
  expect(pokemonName(species, "nameless")).toBe("名称不明");
  expect(pokemonName(species, "blank")).toBe("名称不明");
  expect(pokemonName(species, undefined)).toBe("未知のポケモン");
});

it("画像URLを用途別に返し、画像欠損時は名前と記号を表示する", () => {
  const icon = renderToStaticMarkup(
    <PokemonFrame name="ウォッシュロトム" form="rotomwash" />,
  );
  expect(icon).toContain(
    `src="${imageRoot}/versions/generation-ix/champions/icons/10009.png"`,
  );
  const artwork = renderToStaticMarkup(
    <PokemonFrame name="ウォッシュロトム" form="rotomwash" use="artwork" />,
  );
  expect(artwork).toContain(
    `src="${imageRoot}/other/official-artwork/10009.png"`,
  );
  const missing = renderToStaticMarkup(
    <PokemonFrame name="フシギダネ" form="bulbasaur" />,
  );
  expect(missing).toContain("フシギダネ");
  expect(missing).toContain("◇");
  expect(missing).toContain("画像未提供");
  expect(missing).not.toContain("<img");
});

it("画像URLが変わると画像要素を差し替える", () => {
  const frame = PokemonFrame({ name: "ウォッシュロトム", form: "rotomwash" });
  const image = (frame.props.children as ReactElement[]).find(
    (child) => child.type === "img",
  ) as ReactElement<{ src: string }>;
  const changed = PokemonFrame({ name: "ガブリアス", form: "garchomp" });
  const changedImage = (changed.props.children as ReactElement[]).find(
    (child) => child.type === "img",
  ) as ReactElement<{ src: string }>;
  expect(image.key).toBe(
    `${imageRoot}/versions/generation-ix/champions/icons/10009.png`,
  );
  expect(changedImage.key).not.toBe(image.key);
});

it("個体カードは満タン・瀕死・不明のHPを表示し、画像欠損時も名前を残す", () => {
  const row = (
    currentHp: BattleState["pokemon"][number]["state"]["currentHp"],
    maxHp = 200,
  ) =>
    ({
      pokemonId: "00000000-0000-4000-8000-000000000001",
      maxHp,
      state: { currentHp },
    }) as BattleState["pokemon"][number];
  const exact = (value: number, full: boolean, fainted: boolean) =>
    row({ kind: "exact", value, full, fainted });
  const full = renderToStaticMarkup(
    <PokemonFrame
      name="フシギダネ"
      hp={exact(200, true, false)}
      hpLabel="自分の枠1の現在HP"
    />,
  );
  expect(full).toContain("フシギダネ");
  expect(full).toContain("HP: 200 / 200");
  expect(full).toContain('aria-label="自分の枠1の現在HP"');
  expect(full).toContain('value="200"');
  expect(full).toContain("画像未提供");

  const fainted = renderToStaticMarkup(
    <PokemonFrame name="フシギダネ" hp={exact(0, false, true)} hpLabel="枠" />,
  );
  expect(fainted).toContain("HP: 0 / 200");
  expect(fainted).toContain('value="0"');

  const unknown = renderToStaticMarkup(
    <PokemonFrame name="フシギダネ" hp={row(null)} hpLabel="枠" />,
  );
  expect(unknown).toContain("HP: 不明");
  expect(unknown).toContain("HPゲージ未確認");
});

it("フォルム未指定で外部画像を生成しない", () => {
  for (const name of [
    "",
    "未知のポケモン",
    "ウォッシュロトム",
    "メガガブリアス",
  ]) {
    const html = renderToStaticMarkup(<PokemonFrame name={name} />);
    expect(html).toContain(name || "未知のポケモン");
    expect(html).toContain("画像未提供");
    expect(html).not.toMatch(/<img|https?:|src=/);
  }
});

it("右欄は合成候補・未接続と明示して実統計に見せない", () => {
  const html = renderToStaticMarkup(<OpponentMock />);
  expect(html).toContain("モック・未接続");
  expect(html).toContain("配置確認用の仮データ");
  expect(html).toContain("実際の候補・確率ではありません");
  expect(html).not.toContain("fixture");
  expect(html).not.toContain("M06/M07");
  expect(html).toContain("使用率・母数・出典は未取得");
});
