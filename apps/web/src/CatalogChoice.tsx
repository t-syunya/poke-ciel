import { useState } from "react";
import { search } from "../../../packages/master/src/catalog.mjs";

export type NamedEntry = {
  id: string;
  nameJa?: string;
  aliases?: string[];
};

export function catalogChoices(entries: NamedEntry[], query: string) {
  if (!query.trim()) return entries;
  // Use M01's kana/width normalization and dictionary aliases. Include IDs for
  // diagnostics and synthetic catalogs; filtering never changes the selection.
  return search(
    {
      species: entries.map((entry) => ({
        ...entry,
        nameJa: entry.nameJa ?? entry.id,
        aliases: [...(entry.aliases ?? []), entry.id],
      })),
    },
    query,
  ) as NamedEntry[];
}

export function CatalogChoice({
  label,
  entries,
  value,
  onChange,
  empty,
}: {
  label: string;
  entries: NamedEntry[];
  value: string;
  onChange: (value: string) => void;
  empty?: string;
}) {
  const [query, setQuery] = useState("");
  const filtered = catalogChoices(entries, query);
  const selected = entries.find((entry) => entry.id === value);
  const options =
    selected && !filtered.some((entry) => entry.id === value)
      ? [selected, ...filtered]
      : filtered;
  return (
    <div>
      <label>
        {label}を検索
        <input
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
      </label>
      <label>
        {label}
        <select
          value={value}
          onChange={(event) => onChange(event.target.value)}
        >
          {empty !== undefined && <option value="">{empty}</option>}
          {value && !selected && (
            <option value={value}>不明・選択対象外: {value}</option>
          )}
          {options.map((entry) => (
            <option key={entry.id} value={entry.id}>
              {entry.nameJa ?? entry.id}
            </option>
          ))}
        </select>
      </label>
      {query && !filtered.length && (
        <p>検索結果はありません。選択中の値は保持します。</p>
      )}
    </div>
  );
}
