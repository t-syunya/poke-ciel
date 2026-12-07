import { describe, expect, it, vi } from "vitest";
import { createApi } from "../apps/api/src/app.mjs";
import {
  acquireSynthetic,
  type Catalog,
  normalizeSynthetic,
  productionMeta,
} from "../packages/meta/src/index";

const catalog: Catalog = {
  species: { example: "合成種族", exampleform: "合成フォルム" },
  move: { testmove: "合成技", secondmove: "別の合成技" },
  held_item: { testitem: "合成持ち物" },
  ability: { testability: "合成特性" },
  stat_alignment: { testnature: "合成性格" },
  teammate: { exampleform: "合成フォルム" },
};
function fixture() {
  return {
    showdownId: "exampleform",
    format: "Singles",
    season: "Current",
    date: null,
    rows: [
      {
        category: "move",
        rank: 1,
        name: "testmove",
        percentage: "100%",
        percentage_value: 100,
      },
      {
        category: "held_item",
        rank: 1,
        name: "testitem",
        percentage: "0%",
        percentage_value: 0,
      },
      {
        category: "teammate",
        rank: 1,
        name: "exampleform",
        percentage: "",
        percentage_value: null,
      },
    ],
  };
}
describe("M06 synthetic normalization", () => {
  it("does not rescale multiple move marginals to a total of 100%", () => {
    const input = fixture();
    const first = input.rows[0];
    if (!first) throw new Error("fixture requires one move");
    input.rows.push({ ...first, rank: 2, name: "secondmove" });
    const result = normalizeSynthetic(input, "exampleform", catalog, 0);
    expect(result.groups.move.map((entry) => entry.percentage)).toEqual([
      100, 100,
    ]);
  });
  it("keeps forms, missing, zero, marginal rates and source date separate", () => {
    const result = normalizeSynthetic(fixture(), "exampleform", catalog, 123);
    expect(result.sourceDate).toBeNull();
    expect(result.fetchedAt).toBe(123);
    expect(result.speciesId).toBe("exampleform");
    expect(result.groups.move[0]?.percentage).toBe(100);
    expect(result.groups.held_item[0]?.percentage).toBe(0);
    expect(result.groups.teammate[0]?.percentage).toBeNull();
    expect(result.missing).toEqual([
      "ability",
      "stat_alignment",
      "stat_points",
      "teammate",
    ]);
    expect(result.attribution).toContain("実統計ではありません");
  });
  it("accepts empty groups without inventing percentages", () => {
    expect(
      normalizeSynthetic({ ...fixture(), rows: [] }, "exampleform", catalog, 0)
        .missing,
    ).toHaveLength(6);
  });
  it.each([
    -1,
    101,
    NaN,
    Infinity,
    undefined,
    "10",
  ])("rejects invalid percentage %s", (percentage_value) => {
    const input = fixture();
    Object.assign(input.rows[0] as object, { percentage_value });
    expect(() =>
      normalizeSynthetic(input, "exampleform", catalog, 0),
    ).toThrow();
  });
  it("rejects unknown IDs/categories, duplicate ranks and changed format", () => {
    for (const input of [
      { ...fixture(), showdownId: "example" },
      { ...fixture(), format: "Doubles" },
      { ...fixture(), date: "2026-02-30" },
      { ...fixture(), rows: [{ ...fixture().rows[0], name: "unknown" }] },
      {
        ...fixture(),
        rows: [{ ...fixture().rows[0], category: "new_category" }],
      },
      { ...fixture(), rows: [fixture().rows[0], fixture().rows[0]] },
    ])
      expect(() =>
        normalizeSynthetic(input, "exampleform", catalog, 0),
      ).toThrow();
    expect(() =>
      normalizeSynthetic(fixture(), "unknown", catalog, 0),
    ).toThrow();
  });
  it("validates all six stat points, the allocation budget and missing keys", () => {
    const row = {
      category: "stat_points",
      rank: 1,
      name: "",
      percentage: "20%",
      percentage_value: 20,
      hp_points: 32,
      attack_points: 32,
      defense_points: 2,
      sp_atk_points: 0,
      sp_def_points: 0,
      speed_points: 0,
    };
    const normalize = (value: object) =>
      normalizeSynthetic(
        { ...fixture(), rows: [value] },
        "exampleform",
        catalog,
        0,
      );
    expect(normalize(row).groups.stat_points[0]?.points).toEqual([
      32, 32, 2, 0, 0, 0,
    ]);
    for (const hp_points of [-1, 33, 0.5, NaN, undefined])
      expect(() => normalize({ ...row, hp_points })).toThrow();
    expect(() => normalize({ ...row, defense_points: 3 })).toThrow();
  });
});
describe("M06 offline acquisition", () => {
  it("does not touch disabled source and production never exposes fixtures", async () => {
    const load = vi.fn();
    await expect(
      acquireSynthetic(load, "example", false),
    ).rejects.toMatchObject({ code: "disabled" });
    expect(load).not.toHaveBeenCalled();
    expect(productionMeta("example")).toEqual({
      status: "unavailable",
      version: null,
      data: null,
    });
  });
  it("returns JSON and rejects malformed, oversized responses", async () => {
    await expect(
      acquireSynthetic(async () => Response.json(fixture()), "example", true),
    ).resolves.toEqual(fixture());
    await expect(
      acquireSynthetic(async () => new Response("{"), "example", true),
    ).rejects.toThrow();
    await expect(
      acquireSynthetic(
        async () => new Response("x".repeat(1024 * 1024 + 1)),
        "example",
        true,
      ),
    ).rejects.toMatchObject({ code: "oversize" });
  });
  it.each([
    403, 429, 500, 503,
  ])("reports HTTP %s without automatic retry", async (status) => {
    const load = vi.fn(
      async () =>
        new Response(null, { status, headers: { "Retry-After": "60" } }),
    );
    await expect(
      acquireSynthetic(load, "example", true, () => 100),
    ).rejects.toMatchObject({
      code: `http_${status}`,
      retryAt: status === 429 || status === 503 ? 60100 : null,
    });
    expect(load).toHaveBeenCalledTimes(1);
  });
  it("bounds even a transport that ignores abort", async () => {
    await expect(
      acquireSynthetic(
        () => new Promise(() => {}),
        "example",
        true,
        Date.now,
        1,
      ),
    ).rejects.toMatchObject({ code: "timeout" });
  });
});
describe("M06 approved API boundary", () => {
  const origin = "https://example.test";
  function api(signedIn: boolean, approved: boolean) {
    const db = {
      prepare: () => ({
        bind: () => ({
          first: async () => (approved ? { status: "approved" } : null),
        }),
      }),
    };
    const auth = {
      api: {
        getSession: async () => (signedIn ? { user: { id: "user" } } : null),
      },
    };
    return createApi(
      db,
      { origin },
      auth as unknown as Parameters<typeof createApi>[2],
    );
  }
  it("requires authentication and approval", async () => {
    expect(
      (await api(false, true).request(`${origin}/api/meta?speciesId=example`))
        .status,
    ).toBe(401);
    expect(
      (await api(true, false).request(`${origin}/api/meta?speciesId=example`))
        .status,
    ).toBe(403);
  });
  it("returns unavailable with no-store and no raw data", async () => {
    const response = await api(true, true).request(
      `${origin}/api/meta?speciesId=example`,
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(await response.json()).toEqual({
      status: "unavailable",
      version: null,
      data: null,
    });
  });
  it.each([
    "",
    "?speciesId=../secret",
    "?speciesId=example&speciesId=exampleform",
  ])("rejects invalid query %s", async (query) => {
    expect(
      (await api(true, true).request(`${origin}/api/meta${query}`)).status,
    ).toBe(400);
  });
});
