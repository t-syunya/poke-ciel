import type { ReactElement } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { SyncStatus } from "./SyncStatus";

const harness = vi.hoisted(() => ({
  slots: [] as unknown[],
  cursor: 0,
  effect: null as (() => () => void) | null,
  notify: (_value: unknown) => {},
  session: {
    generation: 0,
    owner: "alice" as string | null,
    conflicts: vi.fn(),
    collectionOperationConflicts: vi.fn(),
    tick: vi.fn(),
    hide: vi.fn(),
  },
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

function render(onUpdateSafety = (_safe: boolean) => {}) {
  harness.cursor = 0;
  return SyncStatus({ onUpdateSafety, onBattleState: () => {} });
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
    return comparisonButton(element.props.children);
  }
}
afterEach(() => {
  vi.unstubAllGlobals();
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

it("所有者切替で自由計算の未保存状態を解除する", () => {
  vi.stubGlobal("window", {
    addEventListener() {},
    removeEventListener() {},
    setInterval() {},
    clearInterval() {},
  });
  vi.stubGlobal("BroadcastChannel", undefined);
  harness.slots = [];
  const safety = vi.fn();
  render(safety);
  const cleanup = harness.effect?.();
  harness.notify({ status: "ready", pending: 0, conflicts: 0, blocked: 0 });
  const view = render(safety);
  const children = view.props.children as ReactElement<{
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
  expect(safety).toHaveBeenLastCalledWith(true);
  cleanup?.();
});
