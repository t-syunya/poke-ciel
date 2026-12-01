// Offline verification. Raw source files remain outside Git.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

export const sources = {
  "api-guide.html":
    "b1d88e71f0814846fb8bd71a37c49753a5525d8bc3dffc4821a5a36b23af7fcf",
  "singles-garchomp.json":
    "0af0c32d34240cc70f786280f0b2ca085231f2a005ddbcd1dc6905a9503b748b",
  "usage-rules.html":
    "fb7af05e40d26457b30355969f13f5502876e4899ad13ff137c82ad7a11f4d63",
};
export function inspect(data) {
  assert.equal(data.format, "Singles");
  assert.equal(data.showdownId, "garchomp");
  assert.equal(data.season, "Current");
  assert.equal(data.date, null);
  const categories = [
    "move",
    "held_item",
    "teammate",
    "stat_alignment",
    "stat_points",
    "ability",
  ];
  assert(Array.isArray(data.rows) && data.rows.length > 0);
  for (const row of data.rows) {
    assert(categories.includes(row.category));
    assert(Number.isInteger(row.rank) && row.rank > 0);
    const p = row.percentage_value;
    assert(
      p === null ||
        (typeof p === "number" && Number.isFinite(p) && p >= 0 && p <= 100),
    );
    if (p === null) assert.equal(row.percentage, "");
    else {
      assert(/^\d+(\.\d+)?%$/.test(row.percentage));
      assert.equal(Number(row.percentage.slice(0, -1)), p);
    }
    if (row.category === "stat_points") {
      for (const key of [
        "hp_points",
        "attack_points",
        "defense_points",
        "sp_atk_points",
        "sp_def_points",
        "speed_points",
      ]) {
        assert(Number.isInteger(row[key]) && row[key] >= 0 && row[key] <= 32);
      }
    }
  }
  return Object.fromEntries(
    categories.map((category) => {
      const rows = data.rows.filter((row) => row.category === category);
      assert(rows.length > 0);
      assert(rows.every((row, index) => row.rank === index + 1));
      return [
        category,
        {
          count: rows.length,
          missingPercentage: rows.filter((row) => row.percentage_value === null)
            .length,
          percentageSum:
            Math.round(
              rows.reduce((sum, row) => sum + (row.percentage_value ?? 0), 0) *
                10,
            ) / 10,
        },
      ];
    }),
  );
}

// Prototype only: failure must preserve the previous good result by identity.
export async function refresh(previous, load) {
  try {
    return { status: "updated", current: inspect(await load()), previous };
  } catch {
    return {
      status: previous === null ? "unavailable" : "stale",
      current: previous,
    };
  }
}
export function runSpike(root = "data/phase00-sources/battle-data") {
  for (const [file, hash] of Object.entries(sources)) {
    assert.equal(
      createHash("sha256")
        .update(readFileSync(`${root}/${file}`))
        .digest("hex"),
      hash,
    );
  }
  return {
    sources,
    statistics: inspect(
      JSON.parse(readFileSync(`${root}/singles-garchomp.json`, "utf8")),
    ),
  };
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const result = runSpike();
  if (process.argv.includes("--check")) {
    assert.deepEqual(
      result,
      JSON.parse(readFileSync("tests/fixtures/battle-data-spike.json", "utf8")),
    );
    console.log("PASS: pinned sources and aggregate evidence");
  } else console.log(JSON.stringify(result, null, 2));
}
