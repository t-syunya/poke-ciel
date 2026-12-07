import { expect, it } from "vitest";
import {
  parseBattleLayout,
  readBattleLayout,
  saveBattleLayout,
} from "./battleLayout";

it("端末へ幅を保存し、再読込で復元する", () => {
  const data = new Map<string, string>();
  const storage = {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => data.set(key, value),
  };
  expect(readBattleLayout(storage)).toEqual({ own: 25, opponent: 25 });
  saveBattleLayout(storage, { own: 15, opponent: 35 });
  expect(readBattleLayout(storage)).toEqual({ own: 15, opponent: 35 });
  expect([...data.values()]).toEqual(['{"own":15,"opponent":35}']);
});

it("中央40%以上を確保し、破損・範囲外・非整数の保存幅を採用しない", () => {
  expect(parseBattleLayout({ own: 25, opponent: 35 })).toEqual({
    own: 25,
    opponent: 35,
  });
  for (const value of [
    null,
    {},
    { own: 14, opponent: 25 },
    { own: 25, opponent: 36 },
    { own: 35, opponent: 26 },
    { own: 25.5, opponent: 25 },
    { own: "25", opponent: 25 },
  ]) {
    expect(() => parseBattleLayout(value)).toThrow();
    expect(readBattleLayout({ getItem: () => JSON.stringify(value) })).toEqual({
      own: 25,
      opponent: 25,
    });
  }
  expect(readBattleLayout({ getItem: () => "{" })).toEqual({
    own: 25,
    opponent: 25,
  });
});

it("読取拒否は初期値へ戻し、保存失敗は呼出側へ伝える", () => {
  expect(
    readBattleLayout({
      getItem: () => {
        throw new Error("denied");
      },
    }),
  ).toEqual({ own: 25, opponent: 25 });
  expect(() =>
    saveBattleLayout(
      {
        setItem: () => {
          throw new Error("quota");
        },
      },
      { own: 25, opponent: 25 },
    ),
  ).toThrow("quota");
});
