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
  keyboardSearch = false,
}: {
  label: string;
  entries: NamedEntry[];
  value: string;
  onChange: (value: string) => void;
  empty?: string;
  keyboardSearch?: boolean;
}) {
  const [query, setQuery] = useState("");
  const [highlight, setHighlight] = useState(0);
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
          onChange={(event) => {
            setQuery(event.target.value);
            setHighlight(0);
          }}
          onKeyDown={(event) => {
            if (!keyboardSearch || event.nativeEvent.isComposing) return;
            if (event.key === "ArrowDown" || event.key === "ArrowUp") {
              event.preventDefault();
              if (filtered.length)
                setHighlight(
                  (highlight +
                    (event.key === "ArrowDown" ? 1 : -1) +
                    filtered.length) %
                    filtered.length,
                );
            } else if (event.key === "Enter" && filtered[highlight]) {
              event.preventDefault();
              onChange(filtered[highlight].id);
            }
          }}
        />
      </label>
      {keyboardSearch && filtered[highlight] && (
        <output>
          登録候補: {filtered[highlight].nameJa ?? filtered[highlight].id}
          （上下キーで変更、Enterで登録）
        </output>
      )}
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
