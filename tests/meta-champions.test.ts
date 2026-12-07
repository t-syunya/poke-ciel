import { expect, it } from "vitest";
import { normalizeChampionsFixture } from "../packages/meta/src/champions";

it("rejects changed columns, rank gaps and malformed upstream rows", () => {
  const catalog = {
    species: { example: "合成種族" },
    move: { sample: "合成技" },
    held_item: {},
    ability: {},
    stat_alignment: {},
    teammate: {},
  };
  const row = {
    column_position: 1,
    category: "move",
    rank: 1,
    name: "sample",
    percentage: "0%",
    percentage_value: 0,
  };
  const input = {
    showdownId: "example",
    format: "Singles",
    season: "Current",
    date: null,
    rows: [row],
  };
  const normalize = (raw: unknown) =>
    normalizeChampionsFixture(
      raw,
      "example",
      catalog,
      0,
      (_kind, name) => name,
    );
  const original = structuredClone(input);
  expect(normalize(input).source).toBe("synthetic");
  expect(input).toEqual(original);
  for (const rows of [
    [null],
    [{ ...row, column_position: undefined }],
    [{ ...row, column_position: 2 }],
    [{ ...row, rank: 2 }],
    [row, row],
    [{ ...row, category: "unknown" }],
    [{ ...row, percentage_value: 101 }],
    Array(1001).fill(row),
  ])
    expect(() => normalize({ ...input, rows })).toThrow();
  for (const raw of [null, [], { ...input, rows: null }])
    expect(() => normalize(raw)).toThrow();
});
