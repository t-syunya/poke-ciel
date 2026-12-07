import { describe, expect, it } from "vitest";
import {
  createMetaCatalog,
  normalizeNamedSynthetic,
} from "../packages/meta/src/catalog";
import { normalizeSynthetic } from "../packages/meta/src/index";

function tables() {
  const named = (id: string, nameJa: string, aliases: string[]) => ({
    id,
    nameJa,
    aliases,
  });
  return {
    species: [
      named("example", "合成種族", ["Example"]),
      named("exampleform", "合成フォルム", ["Example-Form"]),
    ],
    move: [named("testmove", "合成技", ["Test Move"])],
    held_item: [named("testitem", "合成持ち物", ["Test Item"])],
    ability: [named("testability", "合成特性", ["Test Ability"])],
    stat_alignment: [named("testnature", "合成性格", ["Test Nature"])],
  };
}
describe("M06 reviewed master name bridge", () => {
  it("converts all named categories without mutating input and retains strict validation", () => {
    const bridge = createMetaCatalog(tables());
    const raw = {
      showdownId: "Example-Form",
      format: "Singles",
      season: "Current",
      date: null,
      rows: [
        ...(
          [
            "move",
            "held_item",
            "ability",
            "stat_alignment",
            "teammate",
          ] as const
        ).map((category) => ({
          category,
          rank: 1,
          name:
            category === "teammate"
              ? "Example"
              : tables()[category][0]?.aliases[0],
          percentage: "100%",
          percentage_value: 100,
        })),
        {
          category: "stat_points",
          rank: 1,
          name: "",
          percentage: "",
          percentage_value: null,
          hp_points: 32,
          attack_points: 32,
          defense_points: 2,
          sp_atk_points: 0,
          sp_def_points: 0,
          speed_points: 0,
        },
      ],
    };
    const original = structuredClone(raw);
    const normalize = (value: unknown, id = "exampleform") =>
      normalizeNamedSynthetic(value, id, bridge.catalog, 10, bridge.resolve);
    const result = normalize(raw);
    expect(raw).toEqual(original);
    expect(result.groups.teammate[0]?.id).toBe("example");
    expect(result.groups.stat_points[0]?.points).toEqual([32, 32, 2, 0, 0, 0]);
    expect(result.groups.stat_points[0]?.percentage).toBeNull();
    expect(result.missing).toEqual(["stat_points"]);
    expect(() => normalize(raw, "example")).toThrow();
    for (const invalid of [
      null,
      [],
      { ...raw, rows: [null] },
      { ...raw, rows: [{ ...raw.rows[0], name: "Unknown" }] },
      { ...raw, rows: [{ ...raw.rows[0], category: "unknown" }] },
      { ...raw, rows: [{ ...raw.rows[0], percentage_value: 101 }] },
      { ...raw, rows: Array(1001).fill(raw.rows[0]) },
    ])
      expect(() => normalize(invalid)).toThrow();
  });
  it("resolves exact source aliases and Japanese labels without losing forms", () => {
    const bridge = createMetaCatalog(tables());
    expect(bridge.resolve("species", "Example-Form")).toBe("exampleform");
    expect(bridge.resolve("teammate", "合成フォルム")).toBe("exampleform");
    for (const kind of [
      "move",
      "held_item",
      "ability",
      "stat_alignment",
    ] as const)
      expect(
        bridge.resolve(kind, tables()[kind][0]?.aliases[0] ?? "missing"),
      ).toBe(tables()[kind][0]?.id);
    const result = normalizeSynthetic(
      {
        showdownId: bridge.resolve("species", "Example-Form"),
        format: "Singles",
        season: "Current",
        date: null,
        rows: [
          {
            category: "move",
            rank: 1,
            name: bridge.resolve("move", "Test Move"),
            percentage: "0%",
            percentage_value: 0,
          },
        ],
      },
      "exampleform",
      bridge.catalog,
      0,
    );
    expect(result.groups.move[0]?.label).toBe("合成技");
    expect(result.groups.move[0]?.percentage).toBe(0);
    expect(() => bridge.resolve("species", "Example Form")).toThrow();
    expect(() => bridge.resolve("species", "toString")).toThrow();
  });
  it("rejects duplicate IDs, ambiguous aliases, empty names and unknown IDs", () => {
    for (const mutate of [
      (t: ReturnType<typeof tables>) =>
        t.species.push({ id: "example", nameJa: "重複", aliases: [] }),
      (t: ReturnType<typeof tables>) => t.species[1]?.aliases.push("Example"),
      (t: ReturnType<typeof tables>) => {
        t.move = [{ id: "testmove", nameJa: " ", aliases: [] }];
      },
      (t: ReturnType<typeof tables>) => {
        t.move = [{ id: "Bad ID", nameJa: "合成技", aliases: [] }];
      },
    ]) {
      const input = tables();
      mutate(input);
      expect(() => createMetaCatalog(input)).toThrow();
    }
  });
});
