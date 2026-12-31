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
  value?: number;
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
function text(input: unknown): string {
  if (Array.isArray(input)) return input.map(text).join("");
  return typeof input === "string" || typeof input === "number"
    ? String(input)
    : "";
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

it("保存幅を表示し、左スライダーで1列目を変更して端末だけへ保存する", () => {
  let saved = '{"own":20,"opponent":30}';
  const getItem = vi.fn((_key: string) => saved);
  const setItem = vi.fn((_key: string, value: string) => {
    saved = value;
  });
  vi.stubGlobal("window", {
    localStorage: { getItem, setItem },
  });
  render();
  hooks.effects[0]?.();
  expect(render().find((e) => e.type === "div")?.props.style).toEqual({
    display: "grid",
    gridTemplateColumns: "minmax(0, 20fr) minmax(0, 50fr) minmax(0, 30fr)",
    gap: "1rem",
  });
  const labels = render().filter((e) => e.type === "label");
  expect(labels.map((e) => text(e.props.children))).toEqual([
    "手持ち（20%）",
    "推定（30%）",
  ]);
  const sliders = render().filter((e) => e.type === "input");
  expect(sliders.map((e) => e.props["aria-label"])).toEqual([
    "手持ちのカラム幅",
    "推定のカラム幅",
  ]);
  expect(sliders.map((e) => e.props.value)).toEqual([20, 30]);
  sliders[0]?.props.onChange?.({ target: { value: "30" } });
  expect(JSON.parse(saved)).toEqual({ own: 30, opponent: 30 });
  expect(getItem).toHaveBeenCalledWith("poke-ciel:battle-columns:v1");
  expect(setItem).toHaveBeenCalledExactlyOnceWith(
    "poke-ciel:battle-columns:v1",
    '{"own":30,"opponent":30}',
  );
  expect(
    render().find((e) => e.type === "div")?.props.style?.gridTemplateColumns,
  ).toBe("minmax(0, 30fr) minmax(0, 40fr) minmax(0, 30fr)");
  const before = saved;
  sliders[0]?.props.onChange?.({ target: { value: "35" } });
  expect(saved).toBe(before);
  expect(setItem).toHaveBeenCalledTimes(1);
});

it("右スライダーで3列目を変更し、保存拒否でも幅変更を維持する", () => {
  vi.stubGlobal("window", {
    localStorage: {
      getItem: () => null,
      setItem: () => {
        throw new Error("quota");
      },
    },
  });
  const sliders = render().filter((e) => e.type === "input");
  expect(sliders.map((e) => e.props["aria-label"])).toEqual([
    "手持ちのカラム幅",
    "推定のカラム幅",
  ]);
  sliders[1]?.props.onChange?.({ target: { value: "15" } });
  expect(
    render().find((e) => e.type === "div")?.props.style?.gridTemplateColumns,
  ).toBe("minmax(0, 25fr) minmax(0, 60fr) minmax(0, 15fr)");
  expect(render().find((e) => e.type === "output")?.props.children).toBe(
    "幅は変更しましたが、端末への設定保存に失敗しました。",
  );
});

it("端末設定の永続化を無効にすると読み書きせず、幅だけを保持する", () => {
  const getItem = vi.fn();
  const setItem = vi.fn();
  vi.stubGlobal("window", { localStorage: { getItem, setItem } });
  const props = { children: "対戦内容", persistLayout: false };
  const render = () => {
    hooks.cursor = 0;
    return elements(BattleColumns(props));
  };
  render();
  hooks.effects[0]?.();
  const sliders = render().filter((e) => e.type === "input");
  sliders[0]?.props.onChange?.({ target: { value: "30" } });
  expect(render().find((e) => e.type === "div")?.props.style).toEqual({
    display: "grid",
    gridTemplateColumns: "minmax(0, 30fr) minmax(0, 45fr) minmax(0, 25fr)",
    gap: "1rem",
  });
  expect(getItem).not.toHaveBeenCalled();
  expect(setItem).not.toHaveBeenCalled();
});

it("永続化無効ではデモの幅変更と再初期化後も保存済み設定を変えない", () => {
  const storage = new Map([
    ["poke-ciel:battle-columns:v1", '{"own":15,"opponent":35}'],
  ]);
  const getItem = vi.fn((key: string) => storage.get(key) ?? null);
  const setItem = vi.fn((key: string, value: string) => {
    storage.set(key, value);
  });
  vi.stubGlobal("window", { localStorage: { getItem, setItem } });
  const props = { children: "対戦内容", persistLayout: false };
  const render = () => {
    hooks.cursor = 0;
    return elements(BattleColumns(props));
  };

  hooks.effects = [];
  expect(render().find((e) => e.type === "div")?.props.style).toEqual({
    display: "grid",
    gridTemplateColumns: "minmax(0, 25fr) minmax(0, 50fr) minmax(0, 25fr)",
    gap: "1rem",
  });
  hooks.effects[0]?.();
  expect(
    render().find((e) => e.type === "div")?.props.style?.gridTemplateColumns,
  ).toBe("minmax(0, 25fr) minmax(0, 50fr) minmax(0, 25fr)");
  expect(storage.get("poke-ciel:battle-columns:v1")).toBe(
    '{"own":15,"opponent":35}',
  );
  expect(getItem).not.toHaveBeenCalled();
  expect(setItem).not.toHaveBeenCalled();

  const sliders = render().filter((e) => e.type === "input");
  expect(sliders.map((e) => e.props.value)).toEqual([25, 25]);
  sliders[0]?.props.onChange?.({ target: { value: "30" } });
  expect(
    render().find((e) => e.type === "div")?.props.style?.gridTemplateColumns,
  ).toBe("minmax(0, 30fr) minmax(0, 45fr) minmax(0, 25fr)");
  expect(storage.get("poke-ciel:battle-columns:v1")).toBe(
    '{"own":15,"opponent":35}',
  );
  expect(getItem).not.toHaveBeenCalled();
  expect(setItem).not.toHaveBeenCalled();

  hooks.values = [];
  hooks.effects = [];
  hooks.cursor = 0;
  expect(render().find((e) => e.type === "div")?.props.style).toEqual({
    display: "grid",
    gridTemplateColumns: "minmax(0, 25fr) minmax(0, 50fr) minmax(0, 25fr)",
    gap: "1rem",
  });
  hooks.effects[0]?.();
  expect(
    render().find((e) => e.type === "div")?.props.style?.gridTemplateColumns,
  ).toBe("minmax(0, 25fr) minmax(0, 50fr) minmax(0, 25fr)");
  expect(storage.get("poke-ciel:battle-columns:v1")).toBe(
    '{"own":15,"opponent":35}',
  );
  expect(getItem).not.toHaveBeenCalled();
  expect(setItem).not.toHaveBeenCalled();
});
