// No production source is enabled here. Callers supply a reviewed ID catalog
// and an offline transport; raw upstream responses never become API responses.
export const categories = [
  "move",
  "held_item",
  "ability",
  "stat_alignment",
  "stat_points",
  "teammate",
] as const;
export type Category = (typeof categories)[number];
export type Catalog = Record<
  Exclude<Category, "stat_points"> | "species",
  Record<string, string>
>;
export type Entry = {
  rank: number;
  id: string | null;
  label: string;
  percentage: number | null;
  points: number[] | null;
};
export type Statistics = {
  speciesId: string;
  source: "synthetic";
  attribution: string;
  fetchedAt: number;
  sourceDate: string | null;
  groups: Record<Category, Entry[]>;
  missing: Category[];
};
export type MetaResult = {
  status: "fresh" | "stale" | "unavailable";
  version: string | null;
  data: Statistics | null;
};
export function speciesId(value: unknown): string {
  if (typeof value !== "string" || !/^[a-z0-9]{1,64}$/.test(value))
    throw new TypeError("invalid species ID");
  return value;
}
function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new TypeError("invalid object");
  return value as Record<string, unknown>;
}
function time(value: number) {
  if (!Number.isSafeInteger(value) || value < 0)
    throw new TypeError("invalid timestamp");
  return value;
}
const pointKeys = [
  "hp_points",
  "attack_points",
  "defense_points",
  "sp_atk_points",
  "sp_def_points",
  "speed_points",
];
export function normalizeSynthetic(
  raw: unknown,
  requested: string,
  catalog: Catalog,
  fetchedAt: number,
): Statistics {
  const input = record(raw);
  const id = speciesId(requested);
  if (
    !Object.hasOwn(catalog.species, id) ||
    input.showdownId !== id ||
    input.format !== "Singles" ||
    input.season !== "Current"
  )
    throw new TypeError("unknown species/form or changed format");
  const sourceDate = input.date;
  if (
    sourceDate !== null &&
    (typeof sourceDate !== "string" ||
      !/^\d{4}-\d{2}-\d{2}$/.test(sourceDate) ||
      !Number.isFinite(Date.parse(sourceDate)) ||
      new Date(sourceDate).toISOString().slice(0, 10) !== sourceDate)
  )
    throw new TypeError("invalid source date");
  if (!Array.isArray(input.rows) || input.rows.length > 1000)
    throw new TypeError("invalid rows");
  const groups = Object.fromEntries(
    categories.map((key) => [key, []]),
  ) as unknown as Record<Category, Entry[]>;
  for (const value of input.rows) {
    const row = record(value);
    if (!categories.includes(row.category as Category))
      throw new TypeError("unknown category");
    const category = row.category as Category;
    const rank = row.rank;
    const percentage = row.percentage_value;
    if (
      typeof rank !== "number" ||
      !Number.isSafeInteger(rank) ||
      rank < 1 ||
      groups[category].some((entry) => entry.rank === rank)
    )
      throw new TypeError("invalid/duplicate rank");
    if (
      percentage !== null &&
      (typeof percentage !== "number" ||
        !Number.isFinite(percentage) ||
        percentage < 0 ||
        percentage > 100)
    )
      throw new TypeError("invalid percentage");
    if (
      percentage === null
        ? row.percentage !== ""
        : typeof row.percentage !== "string" ||
          !/^\d+(\.\d+)?%$/.test(row.percentage) ||
          Number(row.percentage.slice(0, -1)) !== percentage
    )
      throw new TypeError("inconsistent percentage");
    let points: number[] | null = null;
    let entryId: string | null = null;
    let label = "";
    if (category === "stat_points") {
      points = pointKeys.map((key) => {
        const point = row[key];
        if (
          typeof point !== "number" ||
          !Number.isInteger(point) ||
          point < 0 ||
          point > 32
        )
          throw new TypeError("invalid stat points");
        return point;
      });
      // Champions allocation budget, separate from per-stat limits.
      if (points.reduce((sum, point) => sum + point, 0) > 66)
        throw new TypeError("stat budget exceeded");
      label = points.join("/");
    } else {
      if (
        typeof row.name !== "string" ||
        !Object.hasOwn(catalog[category], row.name)
      )
        throw new TypeError("unknown entry ID");
      entryId = speciesId(row.name);
      label = catalog[category][entryId] as string;
      if (!label || label.length > 128) throw new TypeError("invalid label");
    }
    if (
      groups[category].some(
        (entry) =>
          entry.id === entryId &&
          JSON.stringify(entry.points) === JSON.stringify(points),
      )
    )
      throw new TypeError("duplicate entry");
    groups[category].push({
      rank,
      id: entryId,
      label,
      percentage: percentage as number | null,
      points,
    });
  }
  for (const category of categories)
    groups[category].sort((a, b) => a.rank - b.rank);
  return {
    speciesId: id,
    source: "synthetic",
    attribution: "検証用の合成データ（実統計ではありません）",
    fetchedAt: time(fetchedAt),
    sourceDate: sourceDate as string | null,
    groups,
    missing: categories.filter(
      (key) =>
        !groups[key].length ||
        groups[key].some((entry) => entry.percentage === null),
    ),
  };
}

export class AcquisitionError extends Error {
  public code: string;
  public retryAt: number | null;
  constructor(code: string, retryAt: number | null = null) {
    super(code);
    this.code = code;
    this.retryAt = retryAt;
  }
}
// A retry budget bounds both attempts and each delay. Retry-After beyond that
// budget is surfaced to the scheduler, never shortened into an early request.
export async function acquireWithBackoff(
  acquire: () => Promise<unknown>,
  wait: (milliseconds: number) => Promise<void>,
  now = Date.now,
): Promise<unknown> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await acquire();
    } catch (error) {
      if (
        !(error instanceof AcquisitionError) ||
        attempt >= 2 ||
        !/^(timeout|http_429|http_5\d\d)$/.test(error.code)
      )
        throw error;
      const delay = Math.max(
        1000 * 2 ** attempt,
        error.retryAt === null ? 0 : error.retryAt - now(),
      );
      if (delay > 30_000) throw error;
      await wait(delay);
    }
  }
}
// Source-specific transport, not global fetch. Disabled rights must not even
// invoke the transport. Timeout cancels and rejects even an uncooperative client.
export async function acquireSynthetic(
  transport: (id: string, signal: AbortSignal) => Promise<Response>,
  id: string,
  enabled: boolean,
  now = Date.now,
  timeoutMs = 5000,
): Promise<unknown> {
  speciesId(id);
  if (!enabled) throw new AcquisitionError("disabled");
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0)
    throw new TypeError("invalid timeout");
  const controller = new AbortController();
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      (async () => {
        const response = await transport(id, controller.signal);
        if (controller.signal.aborted) {
          void response.body?.cancel().catch(() => {});
          throw new AcquisitionError("timeout");
        }
        if (!response.ok) {
          void response.body?.cancel().catch(() => {});
          const retry = response.headers.get("Retry-After");
          const at =
            retry === null
              ? NaN
              : /^\d+$/.test(retry)
                ? now() + Number(retry) * 1000
                : Date.parse(retry);
          throw new AcquisitionError(
            `http_${response.status}`,
            (response.status === 429 || response.status === 503) &&
              Number.isSafeInteger(at)
              ? Math.max(now(), at)
              : null,
          );
        }
        reader = response.body?.getReader();
        if (!reader) throw new AcquisitionError("empty");
        const chunks: Uint8Array[] = [];
        let length = 0;
        try {
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            length += value.byteLength;
            if (length > 1024 * 1024) throw new AcquisitionError("oversize");
            chunks.push(value);
          }
        } finally {
          await reader.cancel();
        }
        const bytes = new Uint8Array(length);
        let offset = 0;
        for (const chunk of chunks) {
          bytes.set(chunk, offset);
          offset += chunk.length;
        }
        return JSON.parse(
          new TextDecoder("utf-8", { fatal: true }).decode(bytes),
        );
      })(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          controller.abort();
          void reader?.cancel().catch(() => {});
          reject(new AcquisitionError("timeout"));
        }, timeoutMs);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export const unavailable = (): MetaResult => ({
  status: "unavailable",
  version: null,
  data: null,
});
// Until P01-09 is resolved, production reads are disabled independently of
// bindings/env flags. A synthetic fixture cannot silently become real statistics.
export function productionMeta(id: unknown): MetaResult {
  speciesId(id);
  return unavailable();
}
