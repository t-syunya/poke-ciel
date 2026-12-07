import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  displayPercent,
  hpCandidates,
  netLossCandidates,
} from "./rounding.mjs";
import "./presentation.test.mjs";

const fixture = JSON.parse(
  readFileSync(
    new URL("../../tests/fixtures/hp-rounding.json", import.meta.url),
  ),
);

test("synthetic endpoints and either side of half boundaries", () => {
  for (const [hp, max, percent] of fixture.rows)
    assert.equal(displayPercent(hp, max), percent);
  assert.equal(displayPercent(1, 200, "floor"), 0);
  assert.equal(displayPercent(199, 200, "floor"), 99);
  assert.equal(displayPercent(1, 201, "ceil"), 1);
});

test("full/fainted flags are independent; unknown differs from false", () => {
  assert.deepEqual(hpCandidates(200, { percent: 100 }), [199, 200]);
  assert.deepEqual(hpCandidates(200, { percent: 100, full: true }), [200]);
  assert.deepEqual(hpCandidates(200, { percent: 100, full: false }), [199]);
  assert.deepEqual(hpCandidates(201, { percent: 0 }), [0, 1]);
  assert.deepEqual(hpCandidates(201, { percent: 0, fainted: false }), [1]);
  assert.deepEqual(hpCandidates(201, { percent: 0, fainted: true }), [0]);
  assert.deepEqual(hpCandidates(200, { percent: 50, full: true }), []);
  assert.deepEqual(
    hpCandidates(200, { percent: 100, full: true, fainted: true }),
    [],
  );
});

test("round endpoints separately, including recovery and fainting", () => {
  assert.deepEqual(
    netLossCandidates(200, { percent: 100 }, { percent: 50 }),
    [99, 100, 101],
  );
  assert.deepEqual(
    netLossCandidates(200, { percent: 50 }, { percent: 100, full: true }),
    [-101, -100],
  );
  assert.deepEqual(
    netLossCandidates(201, { percent: 1 }, { percent: 0, fainted: true }),
    [2, 3],
  );
});

test("each hypothesis preserves all original integer HP", () => {
  for (const policy of ["half-up", "floor", "ceil"])
    for (const max of [1, 199, 200, 201])
      for (let hp = 0; hp <= max; hp++)
        assert.ok(
          hpCandidates(
            max,
            { percent: displayPercent(hp, max, policy) },
            policy,
          ).includes(hp),
        );
});

test("reject invalid inputs without coercion or clamping", () => {
  for (const max of [0, -1, 1.5, NaN, Infinity, 10001])
    assert.throws(() => displayPercent(0, max), RangeError);
  for (const hp of [-1, 201, 0.5, NaN])
    assert.throws(() => displayPercent(hp, 200), RangeError);
  for (const percent of [-1, 101, 0.5, NaN, "50"])
    assert.throws(() => hpCandidates(200, { percent }), RangeError);
  assert.throws(
    () => hpCandidates(200, { percent: 50, full: "false" }),
    TypeError,
  );
  assert.throws(() => displayPercent(1, 200, "unknown"), RangeError);
});
