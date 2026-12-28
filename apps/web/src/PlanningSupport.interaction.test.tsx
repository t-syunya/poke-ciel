import type { ReactElement } from "react";
import { beforeEach, expect, it, vi } from "vitest";
import { buildSchema } from "../../../packages/domain/src/index";
import type { FreeDraft } from "./freeCalculationModel";
import { PlanningSupport } from "./PlanningSupport";

const hooks = vi.hoisted(() => ({
  values: [] as unknown[],
  cursor: 0,
}));
const worker = vi.hoisted(() => ({ messages: [] as { input?: unknown }[] }));

vi.mock("react", async (original) => {
  const actual = await original<typeof import("react")>();
  return {
    ...actual,
    useEffect: () => {},
    useMemo: <T,>(factory: () => T) => factory(),
    useState: (initial: unknown) => {
      const index = hooks.cursor++;
      if (!(index in hooks.values))
        hooks.values[index] =
          typeof initial === "function" ? initial() : initial;
      const set = (next: unknown) => {
        hooks.values[index] =
          typeof next === "function"
            ? (next as (prior: unknown) => unknown)(hooks.values[index])
            : next;
      };
      return [hooks.values[index], set];
    },
  };
});

vi.mock("./planning.worker?worker", () => ({
  default: class {
    onmessage = null;
    onerror = null;
    terminate() {}
    postMessage(message: { input?: unknown }) {
      worker.messages.push(message);
    }
  },
}));

type Element = ReactElement<{
  children?: unknown;
  value?: unknown;
  onClick?: () => void;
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
  if (typeof input === "string" || typeof input === "number") return `${input}`;
  if (Array.isArray(input)) return input.map(text).join("");
  if (input && typeof input === "object" && "props" in input)
    return text((input as Element).props.children);
  return "";
}

const stat = { hp: 50, atk: 50, def: 50, spa: 50, spd: 50, spe: 50 };
const build = buildSchema.parse({
  schemaVersion: 1,
  revision: 0,
  id: "00000000-0000-4000-8000-000000000001",
  speciesId: "base",
  level: 50,
  stats: { hp: 0, atk: 0, def: 0, spa: 0, spd: 0, spe: 0 },
  natureId: "hardy",
  statPoints: { hp: 0, atk: 0, def: 0, spa: 0, spd: 0, spe: 0 },
  abilityId: "pressure",
  itemId: "pressure",
  moves: ["first"],
});
const master = {
  dataVersion: "synthetic-1",
  species: [
    {
      id: "base",
      nameJa: "テスト",
      types: ["normal"],
      baseStats: stat,
      abilities: ["pressure"],
      learnset: ["first"],
    },
  ],
  moves: [
    {
      id: "first",
      nameJa: "技一",
      type: "normal",
      category: "physical",
      basePower: 50,
      accuracy: 100,
    },
  ],
  abilities: [{ id: "pressure", nameJa: "試験特性" }],
  items: [{ id: "choiceband", nameJa: "試験道具" }],
  types: [{ id: "normal", nameJa: "ノーマル", effectiveness: { normal: 1 } }],
  rulesets: [
    {
      id: "synthetic",
      nameJa: "試験ルール",
      verified: true,
      unsupported: [],
      species: ["base"],
      items: ["choiceband"],
      minTeam: 1,
      maxTeam: 6,
      minLevel: 50,
      maxLevel: 50,
      maxMoves: 4,
      maxPoints: 66,
      speciesClause: true,
      itemClause: true,
      bannedCombinations: [],
    },
  ],
};
const side: FreeDraft["attacker"] = {
  build,
  state: {
    currentHp: null,
    ranks: {
      atk: 0,
      def: 0,
      spa: 0,
      spd: 0,
      spe: 0,
      accuracy: 0,
      evasion: 0,
    },
    status: "healthy",
    abilityId: build.abilityId,
    itemId: build.itemId,
  },
  screens: { reflect: false, lightScreen: false, auroraVeil: false },
  moveId: "first",
};
const draft: FreeDraft = {
  versions: {
    rulesetId: "synthetic",
    dataVersion: "synthetic-1",
    engineVersion: "m02-v2",
  },
  attacker: side,
  defender: structuredClone(side),
  weather: null,
  terrain: null,
};

function render() {
  hooks.cursor = 0;
  return PlanningSupport({ master, draft });
}

function environmentComparison(tree: unknown) {
  return elements(tree).find(
    (element) =>
      typeof element.type === "function" &&
      (element.type as { name?: string }).name === "EnvironmentComparison",
  ) as ReactElement<{ speciesId?: string; speciesName?: string }> | undefined;
}

function axisSelect(tree: unknown) {
  const label = elements(tree).find(
    (element) =>
      element.type === "label" &&
      Array.isArray(element.props.children) &&
      element.props.children[0] === "調整する能力",
  );
  const select = elements(label?.props.children).find(
    (element) => element.type === "select",
  );
  if (!select) throw new Error("Missing axis select");
  return select;
}

beforeEach(() => {
  hooks.values = [];
  hooks.cursor = 0;
  worker.messages = [];
});

it("配分軸は日本語を表示し、選択した内部値をWorkerへ渡す", () => {
  const axis = axisSelect(render());
  expect(axis.props.value).toBe("spe");
  expect(
    elements(axis.props.children)
      .filter((element) => element.type === "option")
      .map((option) => [option.props.value, option.props.children]),
  ).toEqual([
    ["hp", "HP"],
    ["atk", "攻撃"],
    ["def", "防御"],
    ["spa", "特攻"],
    ["spd", "特防"],
    ["spe", "素早さ"],
  ]);

  axis.props.onChange?.({ target: { value: "atk" } });
  const updated = render();
  expect(axisSelect(updated).props.value).toBe("atk");
  expect(text(updated)).toContain(
    "仮定した技・特性・持ち物・配分: 技一 / 試験特性 / 名称不明 /",
  );
  expect(text(updated)).not.toContain("技一 / 試験特性 / 試験特性");
  const compare = elements(updated).find(
    (element) =>
      element.type === "button" &&
      element.props.children === "配分・対面を一括比較",
  );
  compare?.props.onClick?.();
  expect(worker.messages.at(-1)?.input).toMatchObject({ axis: "atk" });
});

it("環境比較へ解決済みの種族名を渡し、名称欠損は名称不明にする", () => {
  expect(environmentComparison(render())?.props).toMatchObject({
    speciesId: "base",
    speciesName: "テスト",
  });
  const unnamed = {
    ...master,
    species: master.species.map((species) => ({ ...species, nameJa: "" })),
  };
  hooks.cursor = 0;
  expect(
    environmentComparison(PlanningSupport({ master: unnamed, draft }))?.props,
  ).toMatchObject({
    speciesId: "base",
    speciesName: "名称不明",
  });
});

it("比較枠の使用技は空を未指定、未知IDを名称不明にする", () => {
  const render = (value: FreeDraft) => {
    hooks.cursor = 0;
    return PlanningSupport({ master, draft: value });
  };
  const add = (tree: unknown) =>
    elements(tree).find(
      (element) =>
        element.type === "button" && text(element) === "現在の攻撃側を追加",
    );
  const withMove = (moveId: string) => ({
    ...draft,
    attacker: { ...draft.attacker, moveId },
  });
  const empty = withMove("");
  add(render(empty))?.props.onClick?.();
  const unknown = withMove("missingmove");
  add(render(unknown))?.props.onClick?.();
  const tree = render(unknown);
  const rows = elements(tree)
    .filter((element) => element.type === "li")
    .map(text);
  expect(rows.some((row) => row.includes("使用技 未指定"))).toBe(true);
  expect(rows.some((row) => row.includes("使用技 名称不明"))).toBe(true);
  expect(text(tree)).not.toContain("missingmove");
});
