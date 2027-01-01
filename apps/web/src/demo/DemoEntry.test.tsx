import type { ReactElement, ReactNode } from "react";
import { beforeEach, expect, it, vi } from "vitest";
import {
  inferenceResultSchema,
  type WorkerResponse,
} from "../../../../packages/domain/src/index";
import type { BattleCatalog } from "../BattleCalculation";
import type { OpponentInferenceState } from "../BattlePresentation";
import { BattleWorkspace } from "../BattleWorkspace";
import type { BattleWorkspaceInitialState } from "../battlePreparation";
import type { DemoBattleStore, DemoLocalBattle } from "./battles";
import { DemoEntry } from "./DemoEntry";
import { runDemoInference } from "./inference";

vi.mock("./inference", () => ({
  runDemoInference: vi.fn(),
}));

const hooks = vi.hoisted(() => ({
  values: [] as unknown[],
  cursor: 0,
  effects: [] as {
    deps: unknown[] | undefined;
    cleanup: (() => void) | undefined;
  }[],
  effectCursor: 0,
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
  useEffect: (effect: () => unknown, deps?: unknown[]) => {
    const index = hooks.effectCursor++;
    const previous = hooks.effects[index];
    const changed =
      !previous ||
      !deps ||
      deps.length !== previous.deps?.length ||
      deps.some(
        (value, position) => !Object.is(value, previous.deps?.[position]),
      );
    if (!changed) return;
    previous?.cleanup?.();
    const cleanup = effect();
    hooks.effects[index] = {
      deps,
      cleanup:
        typeof cleanup === "function" ? (cleanup as () => void) : undefined,
    };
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
  inference?: OpponentInferenceState;
  onInferenceRetry?: () => void;
  onNextBattle?: () => void;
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

function inferenceResult(weight = 0.75) {
  return inferenceResultSchema.parse({
    schemaVersion: 1,
    revision: 0,
    targetPokemonId: "00000000-0000-4000-8000-000000000201",
    candidates: [
      {
        build: {
          schemaVersion: 1,
          revision: 0,
          id: "00000000-0000-4000-8000-000000000101",
          speciesId: "garchomp",
          level: 50,
          stats: { hp: 215, atk: 182, def: 115, spa: 85, spd: 105, spe: 154 },
          natureId: "jolly",
          statPoints: { hp: 0, atk: 32, def: 0, spa: 0, spd: 0, spe: 32 },
          abilityId: "roughskin",
          itemId: "lifeorb",
          moves: ["earthquake"],
        },
        weight,
        listed: true,
      },
    ],
    weightMeaning: "approximate",
    contradictions: [],
    observationIds: [],
    observationHash: "hash",
    search: {
      explored: 1,
      unexplored: 0,
      cutoffReason: null,
      generation: {
        kind: "finite-profiles",
        visited: 1,
        candidates: 1,
        complete: true,
      },
    },
    versions: {
      rulesetId: "r",
      dataVersion: "v",
      engineVersion: "m02-v2",
      inferenceVersion: "m05",
      metaVersion: null,
    },
    calculatedAt: "2026-12-06T00:00:00.000Z",
    expiresAt: "2026-12-13T00:00:00.000Z",
  });
}

function resultResponse(result = inferenceResult()) {
  return { kind: "result", payload: result } as unknown as WorkerResponse;
}

function errorResponse() {
  return {
    kind: "error",
    payload: { code: "INFERENCE_FAILED", retryable: false },
  } as unknown as WorkerResponse;
}

function render(
  battleStore: DemoBattleStore,
  initialBattle: BattleWorkspaceInitialState,
  battleIds = ["a", "b", "c"],
) {
  hooks.cursor = 0;
  hooks.effectCursor = 0;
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

let inferenceRuns: {
  stop: ReturnType<typeof vi.fn>;
  receive: Parameters<typeof runDemoInference>[1];
  failed: Parameters<typeof runDemoInference>[2];
}[] = [];

function unmount() {
  for (const effect of hooks.effects) effect.cleanup?.();
  hooks.effects = [];
}

beforeEach(() => {
  hooks.values = [];
  hooks.cursor = 0;
  hooks.effects = [];
  hooks.effectCursor = 0;
  inferenceRuns = [];
  vi.mocked(runDemoInference).mockReset();
  vi.mocked(runDemoInference).mockImplementation((_store, receive, failed) => {
    const stop = vi.fn();
    inferenceRuns.push({ stop, receive, failed });
    return stop;
  });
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

it("保存対戦の表示通知で場面選択と推定を同期し、同じ場面では再起動せずワークスペースを再マウントしない", async () => {
  const { store: battleStore } = store({
    a: row("a", "active"),
    b: row("b", "preparing"),
  });
  const initialBattle = initial(row("a", "active"));
  const tree = render(battleStore, initialBattle);

  expect(runDemoInference).toHaveBeenCalledTimes(1);
  expect(workspace(tree).props.inference).toMatchObject({ battleId: "a" });
  const first = inferenceRuns[0];
  if (!first) throw new Error("Missing first inference run");
  workspace(tree).props.onBattleOpened?.("a");
  expect(first.stop).not.toHaveBeenCalled();
  expect(runDemoInference).toHaveBeenCalledTimes(1);

  workspace(tree).props.onBattleOpened?.("b");
  expect(first.stop).toHaveBeenCalledTimes(1);
  expect(runDemoInference).toHaveBeenCalledTimes(2);
  const second = inferenceRuns[1];
  if (!second) throw new Error("Missing second inference run");
  const synced = render(battleStore, initialBattle);
  expect(sceneButton(synced, "選出前").props["aria-pressed"]).toBe(true);
  expect(workspace(synced).key).toBe("0");
  expect(workspace(synced).props.inference).toMatchObject({
    status: "loading",
    result: null,
    battleId: "b",
  });
  workspace(synced).props.onBattleOpened?.("b");
  expect(second.stop).not.toHaveBeenCalled();
  expect(runDemoInference).toHaveBeenCalledTimes(2);

  sceneButton(synced, "対戦中").props.onClick?.();
  expect(second.stop).toHaveBeenCalledTimes(1);
  await settle();
  expect(runDemoInference).toHaveBeenCalledTimes(3);
  const switched = render(battleStore, initialBattle);
  expect(sceneButton(switched, "対戦中").props["aria-pressed"]).toBe(true);
  expect(workspace(switched).props.initialBattle?.saved.id).toBe("a");
  expect(workspace(switched).key).toBe("1");
  expect(workspace(switched).props.inference).toMatchObject({
    status: "loading",
    result: null,
    battleId: "a",
  });
});

it("保存対戦の表示通知後に推定失敗から再確認すると、切り替え先の対戦IDで再実行する", () => {
  const { store: battleStore } = store({
    a: row("a", "active"),
    b: row("b", "active"),
  });
  const initialBattle = initial(row("a", "active"));
  const tree = render(battleStore, initialBattle);

  workspace(tree).props.onBattleOpened?.("b");
  expect(runDemoInference).toHaveBeenCalledTimes(2);
  const second = inferenceRuns[1];
  if (!second) throw new Error("Missing second inference run");
  second.failed();
  const failed = render(battleStore, initialBattle);
  expect(workspace(failed).props.inference).toMatchObject({
    status: "unavailable",
    result: null,
    battleId: "b",
  });

  workspace(failed).props.onInferenceRetry?.();
  expect(second.stop).toHaveBeenCalledTimes(1);
  expect(runDemoInference).toHaveBeenCalledTimes(3);
  const retrying = render(battleStore, initialBattle);
  expect(workspace(retrying).props.inference).toMatchObject({
    status: "loading",
    result: null,
    battleId: "b",
  });

  const result = inferenceResult();
  const third = inferenceRuns[2];
  if (!third) throw new Error("Missing third inference run");
  third.receive(resultResponse(result));
  const ready = render(battleStore, initialBattle);
  expect(workspace(ready).props.inference).toMatchObject({
    status: "ready",
    result,
    battleId: "b",
  });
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

it("場面の表示中に合成観測の推定を開始し、リセット・場面変更・アンマウントで停止する", async () => {
  const active = row("a", "active");
  const preparing = row("b", "preparing");
  const { store: battleStore } = store({ a: active, b: preparing });
  const tree = render(battleStore, initial(active));

  expect(runDemoInference).toHaveBeenCalledTimes(1);
  const first = inferenceRuns[0];
  if (!first) throw new Error("Missing first inference run");

  resetButton(tree).props.onClick?.();
  expect(first.stop).toHaveBeenCalledTimes(1);
  await settle();
  expect(runDemoInference).toHaveBeenCalledTimes(2);
  const second = inferenceRuns[1];
  if (!second) throw new Error("Missing second inference run");

  const reset = render(battleStore, initial(active));
  sceneButton(reset, "選出前").props.onClick?.();
  expect(second.stop).toHaveBeenCalledTimes(1);
  await settle();
  expect(runDemoInference).toHaveBeenCalledTimes(3);
  const third = inferenceRuns[2];
  if (!third) throw new Error("Missing third inference run");

  unmount();
  expect(third.stop).toHaveBeenCalledTimes(1);
});

it("推定の開始・成功・失敗・再確認を状態へ反映する", () => {
  const active = row("a", "active");
  const { store: battleStore } = store({ a: active });
  const tree = render(battleStore, initial(active));

  expect(workspace(tree).props.inference).toMatchObject({
    status: "loading",
    result: null,
    battleId: "a",
  });
  const first = inferenceRuns[0];
  if (!first) throw new Error("Missing first inference run");
  const result = inferenceResult();
  first.receive(resultResponse(result));
  const ready = render(battleStore, initial(active));
  expect(workspace(ready).props.inference).toMatchObject({
    status: "ready",
    result,
    battleId: "a",
  });

  workspace(ready).props.onInferenceRetry?.();
  expect(first.stop).toHaveBeenCalledTimes(1);
  expect(runDemoInference).toHaveBeenCalledTimes(2);
  const retrying = render(battleStore, initial(active));
  expect(workspace(retrying).props.inference).toMatchObject({
    status: "loading",
    result: null,
    battleId: "a",
  });

  const second = inferenceRuns[1];
  if (!second) throw new Error("Missing second inference run");
  second.failed();
  const failed = render(battleStore, initial(active));
  expect(workspace(failed).props.inference).toMatchObject({
    status: "unavailable",
    result: null,
    battleId: "a",
  });

  workspace(failed).props.onInferenceRetry?.();
  expect(second.stop).toHaveBeenCalledTimes(1);
  expect(runDemoInference).toHaveBeenCalledTimes(3);
  const third = inferenceRuns[2];
  if (!third) throw new Error("Missing third inference run");
  third.receive(errorResponse());
  const errored = render(battleStore, initial(active));
  expect(workspace(errored).props.inference).toMatchObject({
    status: "unavailable",
    result: null,
    battleId: "a",
  });
});

it.each([
  "場面変更",
  "リセット",
] as const)("%sで停止した旧推定の遅延した成功・失敗応答を採用しない", async (operation) => {
  const active = row("a", "active");
  const preparing = row("b", "preparing");
  const resetBattle = row("a", "reset");
  const reset = vi.fn(async () => resetBattle);
  const { store: battleStore } = store({ a: active, b: preparing }, reset);
  const initialBattle = initial(active);
  const tree = render(battleStore, initialBattle);
  const first = inferenceRuns[0];
  if (!first) throw new Error("Missing first inference run");

  const firstResult = inferenceResult(0.75);
  first.receive(resultResponse(firstResult));
  const ready = render(battleStore, initialBattle);
  expect(workspace(ready).props.inference).toMatchObject({
    status: "ready",
    result: firstResult,
  });

  if (operation === "リセット") resetButton(tree).props.onClick?.();
  else sceneButton(tree, "選出前").props.onClick?.();
  expect(first.stop).toHaveBeenCalledTimes(1);
  await settle();
  const switched = render(battleStore, initialBattle);
  expect(runDemoInference).toHaveBeenCalledTimes(2);
  expect(workspace(switched).props.inference).toMatchObject({
    status: "loading",
    result: null,
  });
  if (operation === "リセット")
    expect(workspace(switched).props.initialBattle?.saved.editor).toEqual(
      resetBattle.editor,
    );

  first.receive(resultResponse(inferenceResult(0.25)));
  const afterLateSuccess = render(battleStore, initialBattle);
  expect(workspace(afterLateSuccess).props.inference).toMatchObject({
    status: "loading",
    result: null,
  });
  first.failed();
  const afterLateFailure = render(battleStore, initialBattle);
  expect(workspace(afterLateFailure).props.inference).toMatchObject({
    status: "loading",
    result: null,
  });
});

it("終了後は選出前の対戦を初期化し、次の対戦として読み込む", async () => {
  const finished = row("a", "finished");
  const preparing = row("b", "preparing");
  const reset = vi.fn(async () => preparing);
  const { store: battleStore, load } = store({ a: finished }, reset);
  const tree = render(battleStore, initial(finished));
  const inference = inferenceRuns[0];
  if (!inference) throw new Error("Missing inference run");

  workspace(tree).props.onNextBattle?.();
  expect(inference.stop).toHaveBeenCalledTimes(1);
  await settle();
  const next = render(battleStore, initial(finished));

  expect(reset).toHaveBeenCalledWith("b");
  expect(load).not.toHaveBeenCalled();
  expect(sceneButton(next, "選出前").props["aria-pressed"]).toBe(true);
  expect(workspace(next).props.initialBattle?.saved.editor).toEqual(
    preparing.editor,
  );
  expect(workspace(next).key).toBe("1");
  expect(runDemoInference).toHaveBeenCalledTimes(2);
});
