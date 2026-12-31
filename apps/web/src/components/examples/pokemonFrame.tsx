import { type ComponentProps, useEffect, useRef } from "react";
import { PokemonFrame } from "../../BattlePresentation";
import type { ComponentExample } from "../ComponentCatalog";

type PokemonHp = NonNullable<ComponentProps<typeof PokemonFrame>["hp"]>;

function pokemonHp(currentHp: PokemonHp["state"]["currentHp"]): PokemonHp {
  return {
    pokemonId: "00000000-0000-4000-8000-000000000001" as PokemonHp["pokemonId"],
    maxHp: 200,
    state: {
      currentHp,
      ranks: {
        atk: null,
        def: null,
        spa: null,
        spd: null,
        spe: null,
        accuracy: null,
        evasion: null,
      },
      status: null,
      abilityId: null,
      itemId: null,
    },
  };
}

const fullHp = pokemonHp({
  kind: "exact",
  value: 200,
  full: true,
  fainted: false,
});
const oneHp = pokemonHp({
  kind: "exact",
  value: 1,
  full: false,
  fainted: false,
});
const faintedHp = pokemonHp({
  kind: "exact",
  value: 0,
  full: false,
  fainted: true,
});
const unknownHp = pokemonHp(null);
const longName =
  "とても長い名前のポケモンでカードの折り返しを確認するための見本";

function frame(name: string, hp: PokemonHp, form = "rotomwash") {
  return <PokemonFrame name={name} form={form} hp={hp} hpLabel="現在HP" />;
}

function ImageFailureFrame() {
  const container = useRef<HTMLDivElement>(null);
  useEffect(() => {
    container.current?.querySelector("img")?.dispatchEvent(new Event("error"));
  }, []);
  return <div ref={container}>{frame("ガブリアス", fullHp, "garchomp")}</div>;
}

export const pokemonFrameExample: ComponentExample = {
  name: "PokemonFrame",
  states: [
    { name: "満タン", render: () => frame("ウォッシュロトム", fullHp) },
    { name: "残り1", render: () => frame("ウォッシュロトム", oneHp) },
    { name: "瀕死", render: () => frame("ウォッシュロトム", faintedHp) },
    { name: "HP不明", render: () => frame("ウォッシュロトム", unknownHp) },
    { name: "長い名前", render: () => frame(longName, fullHp) },
    {
      name: "画像欠損",
      render: () => <ImageFailureFrame />,
    },
  ],
};
