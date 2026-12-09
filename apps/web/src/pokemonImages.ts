export type ImageUse = "artwork" | "icon";

type Asset = {
  file: string;
  origin: string;
  rightsHolder: string;
  terms: string;
  approval: string;
};

export type ImageProvider = {
  enabled: boolean;
  source: string;
  forms: ReadonlyMap<string, Partial<Record<ImageUse, Asset>>>;
};

// Only human-reviewed entries belong here. Battle and master data cannot supply URLs.
const providers: ImageProvider[] = [];

export function pokemonImage(
  form: string | undefined,
  use: ImageUse,
  catalog: readonly ImageProvider[] = providers,
) {
  if (!form) return;
  for (const provider of catalog) {
    const asset = provider.enabled && provider.forms.get(form)?.[use];
    if (asset && /^[a-zA-Z0-9_-]+\.(png|webp)$/.test(asset.file)) {
      return `/pokemon-images/${asset.file}`;
    }
  }
}
