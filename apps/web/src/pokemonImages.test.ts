import { expect, it, vi } from "vitest";
import { pokemonImage } from "./pokemonImages";

it("固定版の手持ちアイコンと対面イラストをフォルム別に返す", () => {
  const root =
    "https://raw.githubusercontent.com/PokeAPI/sprites/d7b009d97244ac1454f6ef44ed808ad5b9f8edab/sprites/pokemon";
  for (const [form, id] of Object.entries({
    garchomp: 445,
    garchompmega: 10058,
    rotomwash: 10009,
    raichualola: 10100,
  })) {
    expect(pokemonImage(form, "icon")).toBe(
      `${root}/versions/generation-ix/champions/icons/${id}.png`,
    );
    expect(pokemonImage(form, "artwork")).toBe(
      `${root}/other/official-artwork/${id}.png`,
    );
  }
  expect(pokemonImage("maushold", "artwork")).toContain("/10257.png");
  expect(pokemonImage("mausholdfour", "artwork")).toContain("/925.png");
  expect(pokemonImage("bulbasaur", "icon")).toBeUndefined();
  for (const form of [undefined, "unknown-form", "constructor", "__proto__"]) {
    expect(pokemonImage(form, "artwork")).toBeUndefined();
  }
});

it("本人試用の配信設定では画像の参照先を返さない", () => {
  vi.stubEnv("VITE_DISABLE_POKEMON_IMAGES", "1");
  try {
    expect(pokemonImage("garchomp", "icon")).toBeUndefined();
    expect(pokemonImage("garchomp", "artwork")).toBeUndefined();
  } finally {
    vi.unstubAllEnvs();
  }
});
