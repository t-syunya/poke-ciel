import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { MockPokemonImage, mockImageSources } from "./MockPokemonImage";

it("uses the champions icon when available", () => {
  const sources = mockImageSources("garchomp");
  expect(sources.icon).toContain("/icons/");
  expect(sources.artwork).toContain("/official-artwork/");
  const html = renderToStaticMarkup(
    <MockPokemonImage form="garchomp" name="ガブリアス" />,
  );
  expect(html).toContain("/icons/");
});

it("falls back to official artwork when there is no icon", () => {
  const sources = mockImageSources("urshifurapidstrike");
  expect(sources.icon).toBeUndefined();
  expect(sources.artwork).toContain("/official-artwork/");
  const html = renderToStaticMarkup(
    <MockPokemonImage form="urshifurapidstrike" name="ウーラオス" />,
  );
  expect(html).toContain("/official-artwork/");
  expect(html).not.toContain("/icons/");
});

it("falls back to artwork for ironvaliant", () => {
  const html = renderToStaticMarkup(
    <MockPokemonImage form="ironvaliant" name="テツノブジン" />,
  );
  expect(html).toContain("/official-artwork/");
  expect(html).not.toContain("/icons/");
});

it("shows a diamond and the name for unknown forms", () => {
  const html = renderToStaticMarkup(
    <MockPokemonImage form="not-a-species" name="なぞのポケモン" />,
  );
  expect(html).toContain("◇");
  expect(html).toContain("なぞのポケモン");
  expect(html).not.toContain("<img");
});
