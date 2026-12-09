import forms from "./pokeApiSprites.json";

export type ImageUse = keyof typeof forms;

const enabled = true;
const revision = "d7b009d97244ac1454f6ef44ed808ad5b9f8edab";
const root = `https://raw.githubusercontent.com/PokeAPI/sprites/${revision}/sprites/pokemon`;
const directories = {
  icon: "versions/generation-ix/champions/icons",
  artwork: "other/official-artwork",
};

export function pokemonImage(form: string | undefined, use: ImageUse) {
  const ids: Readonly<Record<string, number>> = forms[use];
  if (enabled && form && Object.hasOwn(ids, form)) {
    return `${root}/${directories[use]}/${ids[form]}.png`;
  }
}
