import { normalizeNamedSynthetic, type SourceNameResolver } from "./catalog";
import { type Catalog, categories } from "./index";

// P00-06 Current/root response shape, exercised only with invented fixtures.
// This adapter neither fetches data nor grants permission to enable real data.
export function normalizeChampionsFixture(
  raw: unknown,
  requested: string,
  catalog: Catalog,
  fetchedAt: number,
  resolve: SourceNameResolver,
) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw))
    throw new TypeError("invalid Champions response");
  const input = raw as Record<string, unknown>;
  if (!Array.isArray(input.rows) || input.rows.length > 1000)
    throw new TypeError("invalid Champions rows");
  const ranks = new Map<string, number[]>();
  for (const value of input.rows) {
    if (!value || typeof value !== "object" || Array.isArray(value))
      throw new TypeError("invalid Champions row");
    const row = value as Record<string, unknown>;
    // column_position describes a CSV column, never species usage rank.
    if (row.column_position !== 1)
      throw new TypeError("unsupported Champions column");
    const category = String(row.category);
    const group = ranks.get(category) ?? [];
    group.push(row.rank as number);
    ranks.set(category, group);
  }
  for (const category of categories) {
    const group = ranks.get(category) ?? [];
    if (group.sort((a, b) => a - b).some((rank, index) => rank !== index + 1))
      throw new TypeError("noncontiguous Champions ranks");
  }
  // Drop upstream source paths, columns, and other opaque metadata explicitly.
  return normalizeNamedSynthetic(
    {
      showdownId: input.showdownId,
      format: input.format,
      season: input.season,
      date: input.date,
      rows: input.rows,
    },
    requested,
    catalog,
    fetchedAt,
    resolve,
  );
}
