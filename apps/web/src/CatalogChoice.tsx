import { useId, useState } from "react";
import { search } from "../../../packages/master/src/catalog.mjs";

export type NamedEntry = {
  id: string;
  nameJa?: string;
  aliases?: string[];
};

export function catalogChoices(
  entries: NamedEntry[],
  query: string,
  keepOrder = false,
) {
  if (!query.trim()) return entries;
  // Use M01's kana/width normalization and dictionary aliases. Include IDs for
  // diagnostics and synthetic catalogs; filtering never changes the selection.
  const matches = search(
    {
      species: entries.map((entry) => ({
        id: entry.id,
        nameJa: entry.nameJa ?? "",
        aliases: [...(entry.aliases ?? []), entry.id],
      })),
    },
    query,
  ) as NamedEntry[];
  if (keepOrder) {
    const ids = new Set(matches.map(({ id }) => id));
    return entries.filter(({ id }) => ids.has(id));
  }
  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  return matches.flatMap((entry) => {
    const original = byId.get(entry.id);
    return original ? [original] : [];
  });
}

export function CatalogChoice({
  label,
  entries,
  value,
  onChange,
  empty,
  keyboardSearch = true,
  missingNameLabel,
  unknownValueLabel,
  searchOnly = false,
  keepOrder = false,
  describedBy,
  invalid,
}: {
  label: string;
  entries: NamedEntry[];
  value: string;
  onChange: (value: string) => void;
  empty?: string;
  keyboardSearch?: boolean;
  missingNameLabel?: string | undefined;
  unknownValueLabel?: string | undefined;
  searchOnly?: boolean;
  keepOrder?: boolean;
  describedBy?: string | undefined;
  invalid?: boolean | undefined;
}) {
  const [query, setQuery] = useState("");
  const [highlight, setHighlight] = useState(0);
  const [open, setOpen] = useState(false);
  const [composing, setComposing] = useState(false);
  const listId = useId();
  const filtered = catalogChoices(entries, query, keepOrder);
  const activeIndex = Math.min(highlight, Math.max(0, filtered.length - 1));
  const choose = (id: string) => {
    onChange(id);
    setOpen(false);
  };
  const selected = entries.find((entry) => entry.id === value);
  const labelFor = (entry: NamedEntry) =>
    entry.nameJa?.trim() || missingNameLabel || entry.id;
  const options =
    selected && !filtered.some((entry) => entry.id === value)
      ? [selected, ...filtered]
      : filtered;
  return (
    <div>
      <label>
        {label}を検索
        <input
          role="combobox"
          aria-autocomplete="list"
          aria-expanded={open}
          aria-controls={listId}
          aria-describedby={describedBy}
          aria-invalid={invalid}
          aria-activedescendant={
            open && filtered[activeIndex]
              ? `${listId}-${activeIndex}`
              : undefined
          }
          value={query}
          onFocus={() => setOpen(true)}
          onBlur={() => setOpen(false)}
          onCompositionStart={() => setComposing(true)}
          onCompositionEnd={() => setComposing(false)}
          onChange={(event) => {
            setQuery(event.target.value);
            setHighlight(0);
            setOpen(true);
          }}
          onKeyDown={(event) => {
            if (
              !keyboardSearch ||
              composing ||
              event.nativeEvent.isComposing ||
              event.keyCode === 229
            )
              return;
            if (event.key === "Escape") {
              setOpen(false);
              return;
            }
            if (event.key === "ArrowDown" || event.key === "ArrowUp") {
              event.preventDefault();
              setOpen(true);
              if (filtered.length)
                setHighlight(
                  (activeIndex +
                    (event.key === "ArrowDown" ? 1 : -1) +
                    filtered.length) %
                    filtered.length,
                );
            } else if (event.key === "Enter" && open && filtered[activeIndex]) {
              event.preventDefault();
              choose(filtered[activeIndex].id);
            }
          }}
        />
      </label>
      <div
        id={listId}
        role="listbox"
        aria-label={`${label}の候補`}
        hidden={!open}
      >
        {filtered.map((entry, index) => (
          <button
            key={entry.id}
            id={`${listId}-${index}`}
            type="button"
            role="option"
            aria-selected={index === activeIndex}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => {
              if (!composing) choose(entry.id);
            }}
          >
            {labelFor(entry)}
          </button>
        ))}
      </div>
      {!searchOnly && (
        <label>
          {label}
          <select
            aria-label={label}
            aria-describedby={describedBy}
            aria-invalid={invalid}
            value={value}
            onChange={(event) => onChange(event.target.value)}
          >
            {empty !== undefined && <option value="">{empty}</option>}
            {value && !selected && (
              <option value={value}>
                {unknownValueLabel ?? `不明・選択対象外: ${value}`}
              </option>
            )}
            {options.map((entry) => (
              <option key={entry.id} value={entry.id}>
                {labelFor(entry)}
              </option>
            ))}
          </select>
        </label>
      )}
      {query && !filtered.length && (
        <p>検索結果はありません。選択中の値は保持します。</p>
      )}
    </div>
  );
}
