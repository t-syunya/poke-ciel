import { describe, expect, it } from "vitest";
import { categories, normalizeSynthetic } from "../packages/meta/src/index";
import { parseMetaResponse } from "../packages/meta/src/response";

function fixture() {
  return {
    status: "fresh",
    version: "a".repeat(64),
    data: normalizeSynthetic(
      {
        showdownId: "exampleform",
        format: "Singles",
        season: "Current",
        date: null,
        rows: [
          {
            category: "move",
            name: "sample",
            rank: 1,
            percentage: "0%",
            percentage_value: 0,
          },
        ],
      },
      "exampleform",
      {
        species: { exampleform: "合成フォルム" },
        move: { sample: "合成技" },
        held_item: {},
        ability: {},
        stat_alignment: {},
        teammate: {},
      },
      0,
    ),
  };
}

describe("synthetic statistics response boundary", () => {
  it("admits fresh/stale synthetic forms with zero, missing groups and unknown date", () => {
    for (const status of ["fresh", "stale"]) {
      const input = { ...fixture(), status };
      expect(parseMetaResponse(input, "exampleform")).toEqual(input);
    }
    const unavailable = { status: "unavailable", version: null, data: null };
    expect(parseMetaResponse(unavailable, "exampleform")).toEqual(unavailable);
  });

  it("round-trips decimal percentages that stringify in scientific notation", () => {
    const input = fixture();
    const entry = input.data.groups.move[0];
    if (!entry) throw new Error("missing fixture percentage");
    for (const percentage of [
      null,
      0,
      100,
      0.000001,
      1.23e-7,
      Number.MIN_VALUE,
    ]) {
      entry.percentage = percentage;
      input.data.missing = categories.filter(
        (category) => category !== "move" || percentage === null,
      );
      expect(parseMetaResponse(input, "exampleform")).toEqual(input);
    }
  });

  it("rejects wrong forms, unreviewed provenance and malformed payloads", () => {
    const valid = fixture();
    expect(() => parseMetaResponse(valid, "example")).toThrow();
    for (const value of [
      null,
      [],
      { ...valid, status: "unknown" },
      { ...valid, version: "not-a-hash" },
      { ...valid, status: "unavailable" },
      { ...valid, data: { ...valid.data, source: "real" } },
      { ...valid, data: { ...valid.data, attribution: "実統計" } },
      { ...valid, data: { ...valid.data, fetchedAt: -1 } },
      { ...valid, data: { ...valid.data, fetchedAt: 8.64e15 + 1 } },
      { ...valid, data: { ...valid.data, missing: [] } },
      { ...valid, data: { ...valid.data, groups: {} } },
    ])
      expect(() => parseMetaResponse(value, "exampleform")).toThrow();
  });

  it("reuses normalization checks for rates, duplicate ranks and point budgets", () => {
    const valid = fixture();
    const entry = valid.data.groups.move[0];
    for (const move of [
      [{ ...entry, percentage: 101 }],
      [{ ...entry, percentage: Number.NaN }],
      [{ ...entry, percentage: Number.POSITIVE_INFINITY }],
      [{ ...entry, percentage: -Number.MIN_VALUE }],
      [{ ...entry, percentage: "0%" }],
      [entry, entry],
      [{ ...entry, points: [] }],
    ]) {
      expect(() =>
        parseMetaResponse(
          {
            ...valid,
            data: { ...valid.data, groups: { ...valid.data.groups, move } },
          },
          "exampleform",
        ),
      ).toThrow();
    }
    for (const points of [
      [32, 32, 3, 0, 0, 0],
      [33, 0, 0, 0, 0, 0],
    ]) {
      const input = fixture();
      input.data.groups.stat_points = [
        { rank: 1, id: null, label: points.join("/"), percentage: 100, points },
      ];
      expect(() => parseMetaResponse(input, "exampleform")).toThrow();
    }
  });
});
