import {
  type Catalog,
  type Category,
  categories,
  normalizeSynthetic,
  speciesId,
} from "./index";

export type SourceNameResolver = (kind: keyof Catalog, name: string) => string;

// Offline named fixtures only. Keep the original input intact, and let the
// canonical validator check ranks, percentages, dates and allocation budgets.
export function normalizeNamedSynthetic(
  raw: unknown,
  requested: string,
  catalog: Catalog,
  fetchedAt: number,
  resolve: SourceNameResolver,
) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw))
    throw new TypeError("invalid object");
  const input = raw as Record<string, unknown>;
  if (typeof input.showdownId !== "string" || !Array.isArray(input.rows))
    throw new TypeError("invalid named response");
  if (input.rows.length > 1000) throw new TypeError("invalid rows");
  return normalizeSynthetic(
    {
      ...input,
      showdownId: resolve("species", input.showdownId),
      rows: input.rows.map((value: unknown) => {
        if (!value || typeof value !== "object" || Array.isArray(value))
          throw new TypeError("invalid row");
        const row = value as Record<string, unknown>;
        if (row.category === "stat_points") return { ...row };
        if (
          !categories.includes(row.category as Category) ||
          typeof row.name !== "string"
        )
          throw new TypeError("invalid named entry");
        return {
          ...row,
          name: resolve(row.category as keyof Catalog, row.name),
        };
      }),
    },
    requested,
    catalog,
    fetchedAt,
  );
}

type NamedEntry = { id: string; nameJa: string; aliases: string[] };
type NamedKind = Exclude<keyof Catalog, "teammate">;
// Feed the audited master tables and a reviewed nature table here. No fuzzy
// matching: a form must never silently resolve to its base species.
export function createMetaCatalog(tables: Record<NamedKind, NamedEntry[]>) {
  const catalog = Object.create(null) as Catalog;
  const names = Object.create(null) as Record<
    keyof Catalog,
    Map<string, string>
  >;
  const kinds: (keyof Catalog)[] = [
    "species",
    ...categories.filter((c) => c !== "stat_points"),
  ];
  for (const kind of kinds) {
    const source = kind === "teammate" ? "species" : kind;
    const entries = tables[source];
    const labels: Record<string, string> = Object.create(null);
    const mapping = new Map<string, string>();
    for (const entry of entries) {
      const id = speciesId(entry.id);
      if (Object.hasOwn(labels, id)) throw new TypeError("duplicate master ID");
      if (!entry.nameJa.trim() || entry.nameJa.length > 128)
        throw new TypeError("invalid master label");
      labels[id] = entry.nameJa;
      for (const name of [id, entry.nameJa, ...entry.aliases]) {
        if (typeof name !== "string" || !name.trim())
          throw new TypeError("invalid source name");
        const previous = mapping.get(name);
        if (previous !== undefined && previous !== id)
          throw new TypeError("ambiguous source name");
        mapping.set(name, id);
      }
    }
    catalog[kind] = labels;
    names[kind] = mapping;
  }
  return {
    catalog,
    resolve(kind: keyof Catalog, name: string): string {
      const id = names[kind]?.get(name);
      if (id === undefined) throw new TypeError("unknown source name");
      return id;
    },
  };
}
