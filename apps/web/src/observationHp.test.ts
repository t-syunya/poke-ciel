import { expect, it } from "vitest";
import { type Hp, hpDraft, parseHpDraft } from "./observationHp";

it("HPの4形式と満タン・瀕死の未確認状態を保持する", () => {
  const values: Hp[] = [
    { kind: "exact", value: 0, full: false, fainted: true },
    { kind: "rounded-percent", value: 100, full: true, fainted: false },
    { kind: "lower-bound", value: 1, full: null, fainted: null },
    { kind: "approximate", min: 0, max: 100, full: null, fainted: false },
    { kind: "approximate", min: 10, max: 10, full: false, fainted: null },
  ];
  for (const value of values)
    expect(parseHpDraft(hpDraft(value))).toEqual(value);
});

it("空欄・負数・小数・指数・割合超過・逆転範囲を拒否する", () => {
  const draft = hpDraft({
    kind: "exact",
    value: 50,
    full: null,
    fainted: null,
  });
  for (const value of ["", " ", "-1", "0.5", "1e2", "Infinity", "NaN"]) {
    expect(() => parseHpDraft({ ...draft, value })).toThrow();
  }
  expect(() =>
    parseHpDraft({ ...draft, kind: "rounded-percent", value: "101" }),
  ).toThrow();
  for (const max of ["", "49", "-1", "50.5"]) {
    expect(() =>
      parseHpDraft({ ...draft, kind: "approximate", max }),
    ).toThrow();
  }
  expect(parseHpDraft({ ...draft, value: "0" })).toMatchObject({ value: 0 });
});
