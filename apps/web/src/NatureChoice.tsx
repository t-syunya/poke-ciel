import { CatalogChoice } from "./CatalogChoice";

// Persist stable Showdown IDs; Japanese labels are presentation only.
export const natureChoices = (
  [
    ["hardy", "がんばりや"],
    ["lonely", "さみしがり"],
    ["brave", "ゆうかん"],
    ["adamant", "いじっぱり"],
    ["naughty", "やんちゃ"],
    ["bold", "ずぶとい"],
    ["docile", "すなお"],
    ["relaxed", "のんき"],
    ["impish", "わんぱく"],
    ["lax", "のうてんき"],
    ["timid", "おくびょう"],
    ["hasty", "せっかち"],
    ["serious", "まじめ"],
    ["jolly", "ようき"],
    ["naive", "むじゃき"],
    ["modest", "ひかえめ"],
    ["mild", "おっとり"],
    ["quiet", "れいせい"],
    ["bashful", "てれや"],
    ["rash", "うっかりや"],
    ["calm", "おだやか"],
    ["gentle", "おとなしい"],
    ["sassy", "なまいき"],
    ["careful", "しんちょう"],
    ["quirky", "きまぐれ"],
  ] as const
).map(([id, nameJa]) => ({ id, nameJa }));

export function NatureChoice({
  value,
  onChange,
  missingNameLabel,
  unknownValueLabel,
  describedBy,
  invalid,
}: {
  value: string | null;
  onChange: (value: string | null) => void;
  missingNameLabel?: string | undefined;
  unknownValueLabel?: string | undefined;
  describedBy?: string | undefined;
  invalid?: boolean | undefined;
}) {
  return (
    <CatalogChoice
      label="性格"
      entries={natureChoices}
      value={value ?? ""}
      empty="不明"
      onChange={(id) => onChange(id || null)}
      missingNameLabel={missingNameLabel}
      unknownValueLabel={unknownValueLabel}
      describedBy={describedBy}
      invalid={invalid}
    />
  );
}
