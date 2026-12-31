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

function store(
  rows: Record<string, DemoLocalBattle>,
  reset: DemoBattleStore["reset"] = vi.fn(async (id: string) => {
    const row = rows[id];
    if (!row) throw new Error("Demo battle required");
    return row;
  }),
) {
  const load = vi.fn(async (id: string) => rows[id] ?? null);
  return {
    store: { load, reset } as unknown as DemoBattleStore,
    load,
    reset,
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

function resetButton(tree: Element) {
  const button = elements(tree).find(
    (element) =>
      element.type === "button" && element.props.children === "リセット",
  );
  if (!button) throw new Error("Missing reset button");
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

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((onResolve) => {
    resolve = onResolve;
  });
  return { promise, resolve };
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

it("編集中でも選択中の場面をリセットし、別keyで同じ場面の初期値へ戻す", async () => {
  const active = row("a", "active");
  const preparing = row("b", "preparing");
  const resetBattle = row("b", "reset");
  const reset = vi.fn(async () => resetBattle);
  const { store: battleStore } = store({ a: active, b: preparing }, reset);
  const initialBattle = initial(active);
  const tree = render(battleStore, initialBattle);

  workspace(tree).props.onBattleOpened?.("b");
  const selected = render(battleStore, initialBattle);
  expect(sceneButton(selected, "選出前").props["aria-pressed"]).toBe(true);
  expect(workspace(selected).key).toBe("0");

  workspace(selected).props.onEditing(true);
  const editing = render(battleStore, initialBattle);
  expect(resetButton(editing).props.disabled).not.toBe(true);
  resetButton(editing).props.onClick?.();
  await settle();
  const resetTree = render(battleStore, initialBattle);

  expect(reset).toHaveBeenCalledWith("b");
  expect(sceneButton(resetTree, "選出前").props["aria-pressed"]).toBe(true);
  expect(workspace(resetTree).props.initialBattle?.saved).toEqual({
    id: resetBattle.id,
    sequence: resetBattle.sequence,
    editor: resetBattle.editor,
  });
  expect(workspace(resetTree).key).toBe("1");
});

it("連続リセットでは最後の結果だけを表示する", async () => {
  const active = row("a", "active");
  const staleRequest = deferred<DemoLocalBattle>();
  const latestRequest = deferred<DemoLocalBattle>();
  const pending = [staleRequest.promise, latestRequest.promise];
  const reset = vi.fn((_id: string) => {
    const request = pending.shift();
    if (!request) throw new Error("Missing reset request");
    return request;
  });
  const { store: battleStore } = store({ a: active }, reset);
  const tree = render(battleStore, initial(active));

  resetButton(tree).props.onClick?.();
  resetButton(tree).props.onClick?.();
  const last = row("a", "last");
  latestRequest.resolve(last);
  await settle();
  const afterLast = render(battleStore, initial(active));
  expect(workspace(afterLast).props.initialBattle?.saved.editor).toEqual(
    last.editor,
  );
  const key = workspace(afterLast).key;

  staleRequest.resolve(row("a", "stale"));
  await settle();
  const afterStale = render(battleStore, initial(active));
  expect(workspace(afterStale).props.initialBattle?.saved.editor).toEqual(
    last.editor,
  );
  expect(workspace(afterStale).key).toBe(key);
});

it("リセット失敗時はアラートを表示し、実データへ切り替えない", async () => {
  const active = row("a", "active");
  const reset = vi.fn(async () => {
    throw new Error("reset failed");
  });
  const { store: battleStore, load } = store({ a: active }, reset);
  const tree = render(battleStore, initial(active));

  resetButton(tree).props.onClick?.();
  await settle();
  const failed = render(battleStore, initial(active));

  expect(
    elements(failed).some((element) => element.props.role === "alert"),
  ).toBe(true);
  expect(
    elements(failed).some((element) => element.type === BattleWorkspace),
  ).toBe(false);
  expect(load).not.toHaveBeenCalled();
});
