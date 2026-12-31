import type { ReactElement, ReactNode } from "react";
import { beforeEach, expect, it, vi } from "vitest";
import type { BattleCatalog } from "../BattleCalculation";
import { BattleWorkspace } from "../BattleWorkspace";
import type { BattleWorkspaceInitialState } from "../battlePreparation";
import type { DemoBattleStore, DemoLocalBattle } from "./battles";
import { DemoEntry } from "./DemoEntry";

const hooks = vi.hoisted(() => ({
  values: [] as unknown[],
  cursor: 0,
}));

vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useState: (initial: unknown) => {
    const index = hooks.cursor++;
    if (!(index in hooks.values))
      hooks.values[index] =
        typeof initial === "function" ? (initial as () => unknown)() : initial;
    return [
      hooks.values[index],
      (value: unknown) => {
        hooks.values[index] =
          typeof value === "function"
            ? (value as (current: unknown) => unknown)(hooks.values[index])
            : value;
      },
    ];
  },
  useRef: (initial: unknown) => {
    const index = hooks.cursor++;
    if (!(index in hooks.values)) hooks.values[index] = { current: initial };
    return hooks.values[index];
  },
  useCallback: (callback: unknown) => callback,
  useEffect: (effect: () => void) => {
    effect();
  },
}));

type Element = ReactElement<{
  children?: ReactNode;
  disabled?: boolean;
  role?: string;
  "aria-pressed"?: boolean;
  onClick?: () => void;
  initialBattle?: BattleWorkspaceInitialState;
  onBattleState: (id: string, active: boolean) => void;
  onBattleOpened?: (id: string) => void;
  onEditing: (editing: boolean) => void;
}>;

const catalog = { dataVersion: "test" } as BattleCatalog;

function row(id: string, status: string): DemoLocalBattle {
  return {
    id,
    sequence: 0,
    editor: { battle: { id, status } },
  } as unknown as DemoLocalBattle;
}

function store(rows: Record<string, DemoLocalBattle>) {
  const load = vi.fn(async (id: string) => rows[id] ?? null);
  return {
    store: { load } as unknown as DemoBattleStore,
    load,
  };
}

function initial(value: DemoLocalBattle): BattleWorkspaceInitialState {
  return {
    saved: { id: value.id, sequence: value.sequence, editor: value.editor },
    catalog,
  };
}

function render(
  battleStore: DemoBattleStore,
  initialBattle: BattleWorkspaceInitialState,
  battleIds = ["a", "b", "c"],
) {
  hooks.cursor = 0;
  return DemoEntry({
    store: battleStore,
    battleIds,
    initialBattle,
    catalog,
  }) as Element;
}

function elements(input: ReactNode): Element[] {
  if (Array.isArray(input)) return input.flatMap(elements);
  if (
    input &&
    typeof input === "object" &&
    "props" in input &&
    "type" in input
  ) {
    const element = input as Element;
    return [element, ...elements(element.props.children)];
  }
  return [];
}

function sceneButton(tree: Element, label: string) {
  const button = elements(tree).find(
    (element) => element.type === "button" && element.props.children === label,
  );
  if (!button) throw new Error(`Missing scene button: ${label}`);
  return button;
}

function workspace(tree: Element) {
  const child = elements(tree).find(
    (element) => element.type === BattleWorkspace,
  );
  if (!child) throw new Error("Missing battle workspace");
  return child;
}

async function settle() {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

beforeEach(() => {
  hooks.values = [];
  hooks.cursor = 0;
});

it("選出開始後の保存済み対戦を場面再訪で読み込む", async () => {
  const active = row("b", "active");
  const { store: battleStore } = store({ b: active });
  const tree = render(battleStore, initial(row("a", "active")));

  sceneButton(tree, "選出前").props.onClick?.();
  await settle();
  const next = render(battleStore, initial(row("a", "active")));

  expect(elements(next).some((element) => element.props.role === "alert")).toBe(
    false,
  );
  expect(workspace(next).props.initialBattle?.saved.editor).toEqual(
    active.editor,
  );
});

it("終了状態を含む保存対戦の表示通知で場面選択を同期し、ワークスペースを再マウントしない", async () => {
  const { store: battleStore } = store({
    a: row("a", "active"),
    b: row("b", "preparing"),
  });
  const initialBattle = initial(row("a", "active"));
  const tree = render(battleStore, initialBattle);

  workspace(tree).props.onBattleOpened?.("b");
  const synced = render(battleStore, initialBattle);
  expect(sceneButton(synced, "選出前").props["aria-pressed"]).toBe(true);
  expect(workspace(synced).key).toBe("0");

  sceneButton(synced, "対戦中").props.onClick?.();
  await settle();
  const switched = render(battleStore, initialBattle);
  expect(sceneButton(switched, "対戦中").props["aria-pressed"]).toBe(true);
  expect(workspace(switched).props.initialBattle?.saved.id).toBe("a");
  expect(workspace(switched).key).toBe("1");
});

it("未保存の編集候補がある間は別場面への切替を止める", async () => {
  const { store: battleStore, load } = store({ b: row("b", "preparing") });
  const initialBattle = initial(row("a", "active"));
  const tree = render(battleStore, initialBattle);

  workspace(tree).props.onEditing(true);
  const editing = render(battleStore, initialBattle);
  expect(sceneButton(editing, "選出前").props.disabled).toBe(true);
  expect(sceneButton(editing, "終盤").props.disabled).toBe(true);
  sceneButton(editing, "選出前").props.onClick?.();
  await settle();
  expect(load).not.toHaveBeenCalled();

  workspace(editing).props.onEditing(false);
  const unlocked = render(battleStore, initialBattle);
  expect(sceneButton(unlocked, "選出前").props.disabled).toBe(false);
  sceneButton(unlocked, "選出前").props.onClick?.();
  await settle();
  expect(load).toHaveBeenCalledWith("b");
});
