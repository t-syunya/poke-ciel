import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import {
  AcquisitionError,
  acquireSynthetic,
  acquireWithBackoff,
  type Catalog,
  normalizeSynthetic,
} from "../packages/meta/src/index";
import {
  dailyUpdate,
  type Head,
  type MetaStorage,
  readMeta,
} from "../packages/meta/src/update";

const DAY = 86_400_000;

it("claims each UTC day despite differing cron delays and rejects rollback", async () => {
  const store = new MemoryStorage();
  expect(await dailyUpdate(job(store, 1000))).toEqual({ status: "updated" });
  for (const now of [999, 1001, DAY - 1]) {
    expect(await dailyUpdate(job(store, now))).toEqual({ status: "not-due" });
  }
  for (const now of [DAY + 999, 2 * DAY + 500, 3 * DAY + 2000]) {
    expect(await dailyUpdate(job(store, now))).toEqual({ status: "unchanged" });
  }
});
const catalog: Catalog = {
  species: { example: "合成" },
  move: {},
  held_item: {},
  ability: {},
  stat_alignment: {},
  teammate: {},
};
function data(now: number, date: string | null = null) {
  return [
    normalizeSynthetic(
      {
        showdownId: "example",
        format: "Singles",
        season: "Current",
        date,
        rows: [],
      },
      "example",
      catalog,
      now,
    ),
  ];
}
// Test adapter only; exercises the immutable/CAS contract without D1/R2/UDS.
class MemoryStorage implements MetaStorage {
  pointer: Head | null = null;
  objects = new Map<string, string>();
  async head() {
    return structuredClone(this.pointer);
  }
  async read(version: string) {
    return this.objects.get(version) ?? null;
  }
  async create(version: string, bytes: string) {
    if (this.objects.has(version) && this.objects.get(version) !== bytes)
      throw new Error("immutable collision");
    this.objects.set(version, bytes);
  }
  async swap(expected: Head | null, next: Head) {
    if (JSON.stringify(expected) !== JSON.stringify(this.pointer)) return false;
    this.pointer = structuredClone(next);
    return true;
  }
}
function job(store: MetaStorage, now = 0, date: string | null = null) {
  return {
    enabled: true,
    now,
    store,
    acquire: async () => data(now, date),
    quality: async () => true,
  };
}
describe("M06 bounded backoff", () => {
  it("retries timeout and 5xx at most three times", async () => {
    const acquire = vi.fn().mockRejectedValue(new AcquisitionError("timeout"));
    const wait = vi.fn().mockResolvedValue(undefined);
    await expect(acquireWithBackoff(acquire, wait)).rejects.toMatchObject({
      code: "timeout",
    });
    expect(acquire).toHaveBeenCalledTimes(3);
    expect(wait.mock.calls).toEqual([[1000], [2000]]);
    acquire.mockReset().mockRejectedValueOnce(new AcquisitionError("http_503"));
    acquire.mockResolvedValueOnce({ ok: true });
    await expect(acquireWithBackoff(acquire, wait)).resolves.toEqual({
      ok: true,
    });
  });
  it("honors Retry-After and defers delays beyond the budget", async () => {
    const wait = vi.fn().mockResolvedValue(undefined);
    const acquire = vi
      .fn()
      .mockRejectedValueOnce(new AcquisitionError("http_429", 5100))
      .mockResolvedValueOnce(null);
    await acquireWithBackoff(acquire, wait, () => 100);
    expect(wait).toHaveBeenCalledWith(5000);
    wait.mockClear();
    acquire.mockRejectedValue(new AcquisitionError("http_429", 30101));
    await expect(
      acquireWithBackoff(acquire, wait, () => 100),
    ).rejects.toMatchObject({ retryAt: 30101 });
    expect(wait).not.toHaveBeenCalled();
  });
  it.each([
    "http_403",
    "disabled",
    "oversize",
  ])("never retries %s or schema errors", async (code) => {
    const acquire = vi.fn().mockRejectedValue(new AcquisitionError(code));
    const wait = vi.fn();
    await expect(acquireWithBackoff(acquire, wait)).rejects.toThrow();
    expect(acquire).toHaveBeenCalledTimes(1);
    expect(wait).not.toHaveBeenCalled();
    await expect(
      acquireWithBackoff(async () => JSON.parse("{"), wait),
    ).rejects.toThrow();
    expect(wait).not.toHaveBeenCalled();
  });
});
describe("M06 private daily update port", () => {
  it("withholds future snapshots after clock rollback until their attempt time", async () => {
    const store = new MemoryStorage();
    await dailyUpdate(job(store, DAY));
    expect(await readMeta(store, "example", DAY - 1, true)).toEqual({
      status: "unavailable",
      version: null,
      data: null,
    });
    expect(await readMeta(store, "example", DAY, true)).toMatchObject({
      status: "fresh",
      data: { fetchedAt: DAY },
    });
    // Hash integrity alone cannot make a future acquisition safe to display.
    if (!store.pointer) throw new Error("missing test head");
    store.pointer.attemptedAt = 0;
    store.pointer.succeededAt = 0;
    expect(await readMeta(store, "example", DAY - 1, true)).toMatchObject({
      status: "unavailable",
    });
    store.pointer.succeededAt = DAY + 1;
    expect(await readMeta(store, "example", DAY, true)).toMatchObject({
      status: "unavailable",
    });
  });
  it.each([
    { source: "unreviewed" },
    { attribution: "実統計" },
    { groups: {} },
    { missing: [] },
    { speciesId: "../example" },
    { sourceDate: "2026-02-30" },
  ])("rejects malformed normalized snapshots despite quality approval: %j", async (patch) => {
    const store = new MemoryStorage();
    await dailyUpdate(job(store));
    const previous = store.pointer?.current;
    const invalid = data(DAY);
    Object.assign(invalid[0] as object, patch);
    expect(
      await dailyUpdate({ ...job(store, DAY), acquire: async () => invalid }),
    ).toEqual({ status: "failed" });
    expect(store.objects.size).toBe(1);
    expect(store.pointer?.current).toBe(previous);
    expect(await readMeta(store, "example", DAY, true)).toMatchObject({
      status: "stale",
      version: previous,
    });

    // Even hash-consistent stored bytes must satisfy the normalized contract.
    const bytes = JSON.stringify(invalid);
    const version = createHash("sha256").update(bytes).digest("hex");
    store.objects.set(version, bytes);
    if (!store.pointer) throw new Error("missing test head");
    store.pointer.current = version;
    expect(await readMeta(store, "example", DAY, true)).toEqual({
      status: "unavailable",
      version: null,
      data: null,
    });
  });
  it("publishes a validated copy without sorting the acquisition result", async () => {
    const store = new MemoryStorage();
    const first = data(0)[0];
    if (!first) throw new Error("missing test entry");
    const acquired = [
      { ...first, speciesId: "zexample" },
      { ...first, speciesId: "aexample" },
    ];
    const before = structuredClone(acquired);
    Object.freeze(acquired);
    expect(
      await dailyUpdate({ ...job(store), acquire: async () => acquired }),
    ).toEqual({ status: "updated" });
    expect(acquired).toEqual(before);
    const version = store.pointer?.current;
    if (!version) throw new Error("missing test version");
    expect(
      JSON.parse((await store.read(version)) as string).map(
        (entry: { speciesId: string }) => entry.speciesId,
      ),
    ).toEqual(["aexample", "zexample"]);
  });
  it("does not acquire or touch storage when disabled", async () => {
    const store = new MemoryStorage();
    const head = vi.spyOn(store, "head");
    const acquire = vi.fn();
    expect(
      await dailyUpdate({ ...job(store), enabled: false, acquire }),
    ).toEqual({ status: "disabled" });
    expect(head).not.toHaveBeenCalled();
    expect(acquire).not.toHaveBeenCalled();
    expect(await readMeta(store, "example", 0, false)).toMatchObject({
      status: "unavailable",
    });
    expect(head).not.toHaveBeenCalled();
  });
  it("switches only verified snapshots, deduplicates and keeps previous normal", async () => {
    const store = new MemoryStorage();
    expect(await dailyUpdate(job(store))).toEqual({ status: "updated" });
    const first = store.pointer?.current;
    expect(await readMeta(store, "example", 0, true)).toMatchObject({
      status: "fresh",
      version: first,
    });
    expect(await dailyUpdate(job(store, DAY - 1))).toEqual({
      status: "not-due",
    });
    expect(await dailyUpdate(job(store, DAY))).toEqual({ status: "unchanged" });
    expect(store.objects.size).toBe(1);
    expect(store.pointer?.current).toBe(first);
    expect(await dailyUpdate(job(store, 2 * DAY, "2026-12-01"))).toEqual({
      status: "updated",
    });
    expect(store.pointer?.previous).toBe(first);
    expect(store.pointer?.current).not.toBe(first);
    expect(await readMeta(store, "unknown", 2 * DAY, true)).toMatchObject({
      status: "unavailable",
    });
  });
  it.each([
    "acquire",
    "quality",
    "create",
    "readback",
    "cas",
  ])("%s failure preserves the previous normal pointer and fetchedAt", async (failure) => {
    const store = new MemoryStorage();
    await dailyUpdate(job(store));
    const first = store.pointer?.current;
    const options = job(store, DAY, "2026-12-01");
    if (failure === "acquire")
      options.acquire = async () => {
        throw new Error("timeout");
      };
    if (failure === "quality") options.quality = async () => false;
    if (failure === "create")
      vi.spyOn(store, "create").mockRejectedValue(new Error("disk"));
    if (failure === "readback") {
      const create = store.create.bind(store);
      vi.spyOn(store, "create").mockImplementation(async (version) => {
        await create(version, "corrupt");
      });
    }
    if (failure === "cas") {
      const swap = store.swap.bind(store);
      vi.spyOn(store, "swap").mockImplementation((expected, next) =>
        expected?.attemptedAt === DAY
          ? Promise.resolve(false)
          : swap(expected, next),
      );
    }
    expect((await dailyUpdate(options)).status).toBe(
      failure === "cas" ? "conflict" : "failed",
    );
    expect(store.pointer?.current).toBe(first);
    expect(await readMeta(store, "example", DAY, true)).toMatchObject({
      status: "stale",
      version: first,
      data: { fetchedAt: 0 },
    });
  });
  it("allows only one concurrent claimant and rejects corrupted reads", async () => {
    const store = new MemoryStorage();
    const results = await Promise.all([
      dailyUpdate(job(store)),
      dailyUpdate(job(store)),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([
      "conflict",
      "updated",
    ]);
    expect(await readMeta(store, "example", DAY, true)).toMatchObject({
      status: "stale",
    });
    store.objects.set(store.pointer?.current as string, "corrupt");
    expect(await readMeta(store, "example", DAY, true)).toEqual({
      status: "unavailable",
      version: null,
      data: null,
    });
  });
  it("returns unavailable on initial failure and refuses duplicate species", async () => {
    const store = new MemoryStorage();
    expect(
      await dailyUpdate({
        ...job(store),
        acquire: async () => [...data(0), ...data(0)],
      }),
    ).toEqual({ status: "failed" });
    expect(await readMeta(store, "example", 0, true)).toMatchObject({
      status: "unavailable",
    });
  });
});

it.each([
  "missing",
  "corrupt",
])("recovers from a %s current snapshot", async (failure) => {
  const store = new MemoryStorage();
  await dailyUpdate(job(store));
  const first = store.pointer?.current;
  if (!first) throw new Error("missing version");
  await dailyUpdate(job(store, DAY, "2026-12-01"));
  const broken = store.pointer?.current;
  if (!broken) throw new Error("missing version");
  if (failure === "missing") store.objects.delete(broken);
  else store.objects.set(broken, "corrupt");
  expect(await dailyUpdate(job(store, 2 * DAY))).toEqual({ status: "updated" });
  expect(store.pointer?.previous).toBe(first);
  expect(await readMeta(store, "example", 2 * DAY, true)).toMatchObject({
    status: "fresh",
  });
  expect(await dailyUpdate(job(store, 3 * DAY))).toEqual({
    status: "unchanged",
  });
});
it.each([
  429, 503,
])("persists HTTP %s deferral across daily attempts", async (status) => {
  const store = new MemoryStorage();
  const acquire = vi.fn(() =>
    acquireWithBackoff(
      () =>
        acquireSynthetic(
          async () =>
            new Response(null, {
              status,
              headers: { "Retry-After": String((3 * DAY) / 1000) },
            }),
          "example",
          true,
          () => 0,
        ),
      vi.fn(() => {
        throw new Error("must not wait");
      }),
      () => 0,
    ),
  ) as unknown as () => Promise<ReturnType<typeof data>>;
  expect(await dailyUpdate({ ...job(store), acquire })).toEqual({
    status: "failed",
  });
  expect(store.pointer?.retryAt).toBe(3 * DAY);
  expect(await dailyUpdate(job(store, DAY))).toEqual({ status: "not-due" });
  expect(await dailyUpdate(job(store, 3 * DAY - 1))).toEqual({
    status: "not-due",
  });
  expect(await dailyUpdate(job(store, 3 * DAY))).toEqual({ status: "updated" });
});
