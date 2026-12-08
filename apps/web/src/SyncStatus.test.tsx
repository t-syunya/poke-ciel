import type { ReactElement } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { BattleWorkspace } from "./BattleWorkspace";
import { SyncStatus } from "./SyncStatus";
import { TemporaryInfo } from "./TemporaryInfo";
import { WorkspaceNavigation } from "./WorkspaceNavigation";

const harness = vi.hoisted(() => ({
  slots: [] as unknown[],
  cursor: 0,
  effect: null as (() => () => void) | null,
  notify: (_value: unknown) => {},
  timer: () => {},
  list: vi.fn().mockResolvedValue([]),
  session: {
    generation: 0,
    owner: "alice" as string | null,
    conflicts: vi.fn(),
    collectionOperationConflicts: vi.fn(),
    tick: vi.fn(),
    hide: vi.fn(),
  },
}));
vi.mock("./battleLocal", () => ({
  openBattleLocal: async () => ({ list: harness.list, close() {} }),
}));

vi.mock("react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react")>()),
  useState: (initial: unknown) => {
    const index = harness.cursor++;
    if (!(index in harness.slots)) harness.slots[index] = initial;
    return [
      harness.slots[index],
      (value: unknown) => {
        harness.slots[index] = value;
      },
    ];
  },
  useRef: (initial: unknown) => {
    const index = harness.cursor++;
    if (!(index in harness.slots)) harness.slots[index] = { current: initial };
    return harness.slots[index];
  },
  useCallback: (callback: unknown) => callback,
  useEffect: (effect: () => () => void) => {
    harness.effect = effect;
  },
}));
vi.mock("../../../packages/sync/src/session.mjs", () => ({
  // biome-ignore lint/complexity/useArrowFunction: The session mock is called with new.
  SyncSession: function ({ notify }: { notify: (value: unknown) => void }) {
    harness.notify = notify;
    return harness.session;
  },
}));

function render(
  onUpdateSafety = (_safe: boolean) => {},
  onBattleState = (_id: string, _active: boolean) => {},
) {
  harness.cursor = 0;
  return SyncStatus({ onUpdateSafety, onBattleState });
}
function descendants(node: unknown): ReactElement[] {
  if (Array.isArray(node)) return node.flatMap(descendants);
  if (node && typeof node === "object" && "props" in node) {
    const element = node as ReactElement<Record<string, unknown>>;
    return [element, ...Object.values(element.props).flatMap(descendants)];
  }
  return [];
}
function comparisonButton(
  node: unknown,
): ReactElement<{ onClick: () => Promise<void> }> | undefined {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = comparisonButton(child);
      if (found) return found;
    }
  } else if (node && typeof node === "object" && "props" in node) {
    const element = node as ReactElement<{
      children?: unknown;
      onClick: () => Promise<void>;
    }>;
    if (element.props.children === "最新版と比較") return element;
    return Object.values(element.props).map(comparisonButton).find(Boolean);
  }
}
afterEach(() => {
  vi.unstubAllGlobals();
});

it("競合・保存停止をデータ管理の非表示領域から分離して通知する", () => {
  vi.stubGlobal("window", {
    addEventListener() {},
    removeEventListener() {},
    setInterval() {},
    clearInterval() {},
  });
  vi.stubGlobal("BroadcastChannel", undefined);
  harness.slots = [];
  harness.session.owner = "alice";
  render();
  const cleanup = harness.effect?.();
  for (const [conflicts, blocked] of [
    [1, 0],
    [0, 1],
    [0, 0],
  ]) {
    harness.notify({ status: "ready", conflicts, blocked, pending: 0 });
    const navigation = descendants(render()).find(
      (element) => element.type === WorkspaceNavigation,
    ) as ReactElement<{ dataNotice: unknown; data: unknown }>;
    const alerts = descendants(navigation.props.dataNotice).filter(
      (element) => (element.props as { role?: string }).role === "alert",
    );
    expect(alerts).toHaveLength(conflicts || blocked ? 1 : 0);
    expect(descendants(navigation.props.data)).not.toContain(alerts[0]);
  }
  cleanup?.();
});

it("一時情報の終了通知は対戦ワークスペースの活動状態を解除しない", () => {
  vi.stubGlobal("window", {
    addEventListener() {},
    removeEventListener() {},
    setInterval() {},
    clearInterval() {},
  });
  vi.stubGlobal("BroadcastChannel", undefined);
  harness.slots = [];
  harness.session.owner = "alice";
  render();
  const cleanup = harness.effect?.();
  harness.notify({ status: "ready", pending: 0, conflicts: 0, blocked: 0 });
  const active = new Set<string>();
  const view = render(undefined, (id, value) => {
    if (value) active.add(id);
    else active.delete(id);
  });
  const children = descendants(view) as ReactElement<{
    onBattleState: (id: string, value: boolean) => void;
  }>[];
  const workspace = children.find((child) => child?.type === BattleWorkspace);
  const temporary = children.find((child) => child?.type === TemporaryInfo);
  expect(workspace).toBeDefined();
  expect(temporary).toBeDefined();
  workspace?.props.onBattleState("battle", true);
  temporary?.props.onBattleState("battle", true);
  temporary?.props.onBattleState("battle", false);
  expect(active.size).toBe(1);
  workspace?.props.onBattleState("battle", false);
  expect(active.size).toBe(0);
  cleanup?.();
});

it("並列比較の一方が認証を失った場合、別所有者の画面に旧比較を戻さない", async () => {
  vi.stubGlobal("window", {
    addEventListener() {},
    removeEventListener() {},
    setInterval() {},
    clearInterval() {},
  });
  vi.stubGlobal("BroadcastChannel", undefined);
  for (const failure of [401, 403]) {
    harness.slots = [];
    harness.session.generation = 0;
    harness.session.owner = "alice";
    render();
    const cleanup = harness.effect?.();
    harness.notify({ status: "ready", conflicts: 1 });
    let reject: (error: Error) => void = () => {};
    harness.session.conflicts.mockResolvedValue([
      { mutationId: "old-owner", local: "private" },
    ]);
    harness.session.collectionOperationConflicts.mockImplementation(
      () =>
        new Promise((_, fail) => {
          reject = fail;
        }),
    );
    const button = comparisonButton(render());
    expect(button).toBeDefined();
    const pending = button?.props.onClick();
    await Promise.resolve();
    harness.session.generation++;
    harness.session.owner = null;
    harness.notify({ status: "signed_out" });
    // The same session object may already belong to another owner on completion.
    harness.session.owner = "bob";
    harness.notify({ status: "ready", conflicts: 0 });
    reject(new Error(String(failure)));
    await pending;
    expect(harness.slots[2]).toEqual([]);
    expect(harness.slots[3]).toEqual([]);
    expect(harness.slots[4]).toBe("");
    cleanup?.();
  }
});

it("保存停止だけでも比較から修正・取り下げへ進める", async () => {
  vi.stubGlobal("window", {
    addEventListener() {},
    removeEventListener() {},
    setInterval() {},
    clearInterval() {},
  });
  vi.stubGlobal("BroadcastChannel", undefined);
  harness.slots = [];
  harness.session.owner = "alice";
  render();
  const cleanup = harness.effect?.();
  harness.notify({ status: "ready", conflicts: 0, blocked: 1, pending: 0 });
  harness.session.conflicts.mockResolvedValue([]);
  harness.session.collectionOperationConflicts.mockResolvedValue([]);
  const button = comparisonButton(render());
  expect(button).toBeDefined();
  await button?.props.onClick();
  expect(harness.session.collectionOperationConflicts).toHaveBeenCalled();
  cleanup?.();
});

it("対戦の作成・削除・復元競合を個体管理の編集・再送へ渡さず、内容を保持して案内する", async () => {
  vi.stubGlobal("window", {
    addEventListener() {},
    removeEventListener() {},
    setInterval() {},
    clearInterval() {},
  });
  vi.stubGlobal("BroadcastChannel", undefined);
  harness.slots = [];
  harness.session.owner = "alice";
  render();
  const cleanup = harness.effect?.();
  harness.notify({ status: "ready", conflicts: 3, blocked: 0, pending: 0 });
  const operations = ["create", "trash", "restore"].map((operation) => ({
    mutationId: operation,
    operation,
    local: { kind: "battle", id: "retained-battle", memo: "保持する入力" },
    server: {
      revision: 3,
      payload: { kind: "battle", id: "retained-battle" },
    },
    deleted: operation === "restore",
    httpStatus: 200,
  }));
  const before = structuredClone(operations);
  harness.session.conflicts.mockResolvedValue([]);
  harness.session.collectionOperationConflicts.mockResolvedValue(operations);
  await comparisonButton(render())?.props.onClick();
  const components: string[] = [];
  const buttons: unknown[] = [];
  const visit = (node: unknown) => {
    if (Array.isArray(node)) {
      for (const child of node) visit(child);
    } else if (node && typeof node === "object" && "props" in node) {
      const element = node as ReactElement<{ children?: unknown }>;
      if (typeof element.type === "function")
        components.push(element.type.name);
      if (element.type === "button") buttons.push(element.props.children);
      for (const value of Object.values(element.props)) visit(value);
    }
  };
  visit(render());
  expect(
    components.filter((name) => name === "BattleConflictNotice"),
  ).toHaveLength(3);
  expect(components).not.toContain("CreateConflict");
  expect(components).not.toContain("ConflictResolution");
  expect(buttons).not.toContain("比較したクラウドの版をゴミ箱へ移動する");
  expect(buttons).not.toContain("確認した削除状態の版で復元を再試行する");
  expect(operations).toEqual(before);
  cleanup?.();
});

it("所有者切替で自由計算の未保存状態を解除し、対戦の回収確認までは更新を許可しない", async () => {
  vi.stubGlobal("window", {
    addEventListener() {},
    removeEventListener() {},
    setInterval(callback: () => void) {
      harness.timer = callback;
    },
    clearInterval() {},
  });
  vi.stubGlobal("BroadcastChannel", undefined);
  harness.slots = [];
  harness.session.owner = "alice";
  const ticks = harness.session.tick.mock.calls.length;
  const safety = vi.fn();
  render(safety);
  const cleanup = harness.effect?.();
  await vi.waitFor(() =>
    expect(harness.session.tick.mock.calls.length).toBeGreaterThanOrEqual(
      ticks + 2,
    ),
  );
  harness.notify({ status: "ready", pending: 0, conflicts: 0, blocked: 0 });
  const view = render(safety);
  const children = descendants(view) as ReactElement<{
    onUnsaved?: (value: boolean) => void;
  }>[];
  const calculation = children.find(
    (child) => child && typeof child === "object" && "onUnsaved" in child.props,
  ) as ReactElement<{ onUnsaved: (value: boolean) => void }>;
  calculation.props.onUnsaved(true);
  expect(safety).toHaveBeenLastCalledWith(false);
  harness.notify({ status: "signed_out" });
  harness.session.owner = "bob";
  harness.notify({ status: "ready", pending: 0, conflicts: 0, blocked: 0 });
  expect(safety).toHaveBeenLastCalledWith(false);
  const nextTicks = harness.session.tick.mock.calls.length;
  harness.timer();
  await vi.waitFor(() =>
    expect(harness.session.tick.mock.calls.length).toBeGreaterThanOrEqual(
      nextTicks + 2,
    ),
  );
  harness.notify({ status: "ready", pending: 0, conflicts: 0, blocked: 0 });
  expect(safety).toHaveBeenLastCalledWith(true);
  cleanup?.();
});
