import {
  type Catalog,
  categories,
  type MetaResult,
  normalizeSynthetic,
  speciesId,
} from "./index.ts";

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new TypeError("invalid meta response");
  return value as Record<string, unknown>;
}

function decimalPercentage(value: unknown) {
  if (value === null) return "";
  if (typeof value !== "number") throw new TypeError("invalid percentage");
  const [mantissa, exponent] = String(value).split("e-");
  if (!exponent || !mantissa || value < 0) return `${value}%`;
  return `0.${"0".repeat(Number(exponent) - 1)}${mantissa.replace(".", "")}%`;
}

// HTTP success cannot authorize a real source or a different species/form.
export function parseMetaResponse(
  value: unknown,
  requested: string,
): MetaResult {
  speciesId(requested);
  const result = object(value);
  if (result.status === "unavailable") {
    if (result.version !== null || result.data !== null)
      throw new TypeError("invalid unavailable response");
    return { status: "unavailable", version: null, data: null };
  }
  if (
    (result.status !== "fresh" && result.status !== "stale") ||
    typeof result.version !== "string" ||
    !/^[a-f0-9]{64}$/.test(result.version)
  )
    throw new TypeError("invalid version/status");
  const data = object(result.data);
  if (data.source !== "synthetic" || data.speciesId !== requested)
    throw new TypeError("unreviewed source or mismatched form");
  const groups = object(data.groups);
  if (Object.keys(groups).length !== categories.length)
    throw new TypeError("invalid categories");
  const catalog: Catalog = {
    species: { [requested]: requested },
    move: {},
    held_item: {},
    ability: {},
    stat_alignment: {},
    teammate: {},
  };
  const rows: Record<string, unknown>[] = [];
  const pointKeys = [
    "hp_points",
    "attack_points",
    "defense_points",
    "sp_atk_points",
    "sp_def_points",
    "speed_points",
  ];
  for (const category of categories) {
    const entries = groups[category];
    if (!Array.isArray(entries) || entries.length > 1000)
      throw new TypeError("invalid entries");
    for (const value of entries) {
      const entry = object(value);
      const row: Record<string, unknown> = {
        category,
        rank: entry.rank,
        percentage_value: entry.percentage,
        percentage: decimalPercentage(entry.percentage),
      };
      if (category === "stat_points") {
        if (
          entry.id !== null ||
          !Array.isArray(entry.points) ||
          entry.points.length !== 6 ||
          entry.label !== entry.points.join("/")
        )
          throw new TypeError("invalid points");
        for (const [index, key] of pointKeys.entries())
          row[key] = entry.points[index];
      } else {
        const id = speciesId(entry.id);
        if (
          entry.points !== null ||
          typeof entry.label !== "string" ||
          !entry.label ||
          entry.label.length > 128
        )
          throw new TypeError("invalid entry");
        catalog[category][id] = entry.label;
        row.name = id;
      }
      rows.push(row);
    }
  }
  if (typeof data.fetchedAt !== "number" || data.fetchedAt > 8.64e15)
    throw new TypeError("invalid timestamp");
  const normalized = normalizeSynthetic(
    {
      showdownId: requested,
      format: "Singles",
      season: "Current",
      date: data.sourceDate,
      rows,
    },
    requested,
    catalog,
    data.fetchedAt,
  );
  if (
    data.attribution !== normalized.attribution ||
    JSON.stringify(data.missing) !== JSON.stringify(normalized.missing)
  )
    throw new TypeError("invalid attribution/missing categories");
  return { status: result.status, version: result.version, data: normalized };
}
