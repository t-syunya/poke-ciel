import { expect, it } from "vitest";
import { type ImageProvider, pokemonImage } from "./pokemonImages";

it("有効な提供元からフォルムと用途の一致するローカル素材だけを選ぶ", () => {
  const icon = {
    file: "wash.png",
    origin: "fixture",
    rightsHolder: "fixture",
    terms: "fixture",
    approval: "fixture",
  };
  const provider: ImageProvider = {
    enabled: true,
    source: "fixture",
    forms: new Map([["rotomwash", { icon }]]),
  };
  const resolve = (form: string) => pokemonImage(form, "icon", [provider]);
  expect(resolve("rotomwash")).toBe("/pokemon-images/wash.png");
  expect(resolve("rotom")).toBeUndefined();
  expect(pokemonImage("rotomwash", "artwork", [provider])).toBeUndefined();
  provider.enabled = false;
  expect(resolve("rotomwash")).toBeUndefined();
  provider.enabled = true;
  icon.file = "../external.png";
  expect(resolve("rotomwash")).toBeUndefined();
});
