import type { ReactElement } from "react";
import { beforeEach, expect, it, vi } from "vitest";
import { BattleColumns } from "./BattleColumns";

const hooks = vi.hoisted(() => ({
  values: [] as unknown[],
  cursor: 0,
  effects: [] as (() => void)[],
}));
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useEffect: (effect: () => void) => hooks.effects.push(effect),
  useState: (initial: unknown) => {
    const index = hooks.cursor++;
    if (!(index in hooks.values)) hooks.values[index] = initial;
    return [
      hooks.values[index],
      (value: unknown) => {
        hooks.values[index] = value;
      },
    ];
  },
}));
type Element = ReactElement<{
  children?: unknown;
  style?: { gridTemplateColumns: string };
  "aria-label"?: string;
  onChange?: (event: { target: { value: string } }) => void;
}>;
function elements(input: unknown): Element[] {
  if (Array.isArray(input)) return input.flatMap(elements);
  if (input && typeof input === "object" && "props" in input) {
    const element = input as Element;
    return [element, ...elements(element.props.children)];
  }
  return [];
}
function render() {
  hooks.cursor = 0;
  return elements(BattleColumns({ children: "対戦内容" }));
}
beforeEach(() => {
  hooks.values = [];
  hooks.effects = [];
  hooks.cursor = 0;
  vi.unstubAllGlobals();
});

it("保存幅を表示し、変更後の幅を端末だけへ保存する", () => {
  let saved = '{"own":20,"opponent":30}';
  const setItem = vi.fn((_key: string, value: string) => {
    saved = value;
  });
  vi.stubGlobal("window", {
    localStorage: { getItem: () => saved, setItem },
  });
  render();
  hooks.effects[0]?.();
  expect(render().find((e) => e.type === "div")?.props.style).toEqual({
    display: "grid",
    gridTemplateColumns: "minmax(0, 20fr) minmax(0, 50fr) minmax(0, 30fr)",
    gap: "1rem",
  });
  render()
    .find((e) => e.props["aria-label"] === "自分のカラム幅")
    ?.props.onChange?.({ target: { value: "30" } });
  expect(JSON.parse(saved)).toEqual({ own: 30, opponent: 30 });
  expect(
    render().find((e) => e.type === "div")?.props.style?.gridTemplateColumns,
  ).toBe("minmax(0, 30fr) minmax(0, 40fr) minmax(0, 30fr)");
  const before = saved;
  render()
    .find((e) => e.props["aria-label"] === "自分のカラム幅")
    ?.props.onChange?.({ target: { value: "35" } });
  expect(saved).toBe(before);
  expect(setItem).toHaveBeenCalledTimes(1);
});

it("保存拒否でも幅変更を維持し、未保存を明示する", () => {
  vi.stubGlobal("window", {
    localStorage: {
      getItem: () => null,
      setItem: () => {
        throw new Error("quota");
      },
    },
  });
  render()
    .find((e) => e.props["aria-label"] === "相手のカラム幅")
    ?.props.onChange?.({ target: { value: "15" } });
  expect(
    render().find((e) => e.type === "div")?.props.style?.gridTemplateColumns,
  ).toBe("minmax(0, 25fr) minmax(0, 60fr) minmax(0, 15fr)");
  expect(render().find((e) => e.type === "output")?.props.children).toBe(
    "幅は変更しましたが、端末への設定保存に失敗しました。",
  );
});
