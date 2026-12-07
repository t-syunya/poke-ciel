import assert from "node:assert/strict";
import { test } from "node:test";
import { hpPresentation } from "../../apps/web/src/battleHpPresentation.ts";

test("HP unknown, exact zero/full and rounded percent remain explicit", () => {
  assert.deepEqual(hpPresentation(), {
    label: "不明",
    value: null,
    maximum: null,
  });
  for (const value of [0, 200]) {
    assert.deepEqual(
      hpPresentation({
        maxHp: 200,
        state: { currentHp: { kind: "exact", value } },
      }),
      {
        label: `${value} / 200`,
        value,
        maximum: 200,
      },
    );
  }
  assert.deepEqual(
    hpPresentation({
      maxHp: null,
      state: { currentHp: { kind: "rounded-percent", value: 50 } },
    }),
    {
      label: "50 / 100%（概算）",
      value: 50,
      maximum: 100,
    },
  );
  assert.equal(
    hpPresentation({
      maxHp: null,
      state: { currentHp: { kind: "exact", value: 10 } },
    }).label,
    "10 / 不明",
  );
});

test("HP range and lower bound are shown without a point estimate", () => {
  for (const [currentHp, label] of [
    [{ kind: "approximate", min: 10, max: 20 }, "10〜20 / 100"],
    [{ kind: "lower-bound", value: 10 }, "10以上 / 100"],
  ]) {
    assert.deepEqual(hpPresentation({ maxHp: 100, state: { currentHp } }), {
      label,
      value: null,
      maximum: 100,
    });
  }
});
