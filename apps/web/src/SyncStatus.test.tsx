import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import {
  buildSchema,
  showdownIdSchema,
} from "../../../packages/domain/src/index";
import { exportHistoryCsv } from "../../../packages/history/src/export-csv.ts";
import { exportHistoryJson } from "../../../packages/history/src/export-json.ts";
import {
  HISTORY_JSON_MAX_BYTES,
  parseHistoryJson,
} from "../../../packages/history/src/import-json.ts";
import type { SyncSession } from "../../../packages/sync/src/session.mjs";
import { historyAnalysisBattles } from "../../../tests/fixtures/history-analysis.mjs";
import catalogFixture from "../../../tests/fixtures/m04-catalog.json";
import {
  BattleHistory,
  emptyHistoryImportState,
  type HistoryImportState,
  type PendingTrashRestore,
  validPeriod,
} from "./BattleHistory";
import { BattleWorkspace } from "./BattleWorkspace";
import { CatalogChoice } from "./CatalogChoice";
import { CollectionCatalogEditor } from "./CollectionManager";
import { type CatalogMaster, FreeCalculation } from "./FreeCalculation";
import {
  type CalculationSide,
  calculationSide,
  type FreeDraft,
} from "./freeCalculationModel";
import { HistoryAnalysis } from "./HistoryAnalysis";
import { HistoryCalculation } from "./HistoryCalculation";
import { MetaLookup } from "./MetaStatistics";
import { DataManagementStatus, SyncStatus } from "./SyncStatus";
import { TemporaryInfo } from "./TemporaryInfo";
import { WorkspaceNavigation } from "./WorkspaceNavigation";

const harness = vi.hoisted(() => ({
  slots: [] as unknown[],
  cursor: 0,
  effect: null as (() => () => void) | null,
  effects: [] as (() => () => void)[],
  notify: (_value: unknown) => {},
  unsafe: () => {},
  timer: () => {},
  list: vi.fn().mockResolvedValue([]),
  load: vi.fn(),
  save: vi.fn(),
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
  openBattleLocal: async () => ({
    list: harness.list,
    load: harness.load,
    save: harness.save,
    close() {},
  }),
}));

vi.mock("react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react")>()),
  useState: (initial: unknown) => {
    const index = harness.cursor++;
    if (!(index in harness.slots))
      harness.slots[index] =
        typeof initial === "function" ? (initial as () => unknown)() : initial;
    return [
      harness.slots[index],
      (value: unknown) => {
        harness.slots[index] =
          typeof value === "function"
            ? (value as (current: unknown) => unknown)(harness.slots[index])
            : value;
      },
    ];
  },
  useRef: (initial: unknown) => {
    const index = harness.cursor++;
    if (!(index in harness.slots)) harness.slots[index] = { current: initial };
    return harness.slots[index];
  },
  useMemo: (factory: () => unknown) => factory(),
  useCallback: (callback: unknown) => callback,
  useEffect: (effect: () => () => void) => {
    harness.effect = effect;
    harness.effects.push(effect);
  },
}));
vi.mock("../../../packages/sync/src/session.mjs", () => ({
  // biome-ignore lint/complexity/useArrowFunction: The session mock is called with new.
  SyncSession: function ({
    notify,
    onUnsafe,
  }: {
    notify: (value: unknown) => void;
    onUnsafe: () => void;
  }) {
    harness.notify = notify;
    harness.unsafe = onUnsafe;
    return harness.session;
  },
}));

function render(
  onUpdateSafety = (_safe: boolean) => {},
  onBattleState = (_id: string, _active: boolean) => {},
) {
  harness.cursor = 0;
  return SyncStatus({
    workspacePage: "battle",
    onNavigate: () => {},
    onUpdateSafety,
    onBattleState,
  });
}
function descendants(node: unknown): ReactElement[] {
  if (Array.isArray(node)) return node.flatMap(descendants);
  if (node && typeof node === "object" && "props" in node) {
    const element = node as ReactElement<Record<string, unknown>>;
    return [element, ...Object.values(element.props).flatMap(descendants)];
  }
  return [];
}

function classTokens(node: unknown) {
  const className = (node as ReactElement<{ className?: unknown }>).props
    .className;
  return typeof className === "string" ? className.split(/\s+/) : [];
}

function textContent(node: unknown): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(textContent).join("");
  if (node && typeof node === "object" && "props" in node)
    return textContent(
      (node as ReactElement<{ children?: unknown }>).props.children,
    );
  return "";
}

function elementWithClass(tree: unknown, className: string) {
  return descendants(tree).find((element) =>
    classTokens(element).includes(className),
  );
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

function fixedBuild(speciesId: "alpha" | "beta", hp = 0) {
  return buildSchema.parse({
    schemaVersion: 1,
    revision: 0,
    id: crypto.randomUUID(),
    speciesId,
    level: 50,
    stats: { hp: 0, atk: 0, def: 0, spa: 0, spd: 0, spe: 0 },
    statPoints: { hp, atk: 0, def: 0, spa: 0, spd: 0, spe: 0 },
    natureId: "hardy",
    abilityId: "pressure",
    itemId: null,
    moves: ["tackle"],
  });
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const nextTask = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

function sideEditor(tree: unknown, label: string) {
  return descendants(tree).find(
    (child) =>
      typeof child.type === "function" &&
      (child.props as { label?: string }).label === label,
  ) as ReactElement<{
    value: CalculationSide;
    change: (side: CalculationSide) => void;
  }>;
}

function sideValue(tree: unknown, label: string): CalculationSide {
  return sideEditor(tree, label).props.value;
}

function currentItemEmpty(tree: unknown, label: string) {
  return (sideEditor(tree, label).props as { itemEmpty?: string }).itemEmpty;
}

function buttonByText(tree: unknown, text: string) {
  return descendants(tree).find(
    (child) =>
      child.type === "button" &&
      (child.props as { children?: unknown }).children === text,
  ) as ReactElement<{ disabled?: boolean; onClick?: () => void }> | undefined;
}

function lastHistoryImportState(mock: ReturnType<typeof vi.fn>) {
  return mock.mock.lastCall?.[0] as HistoryImportState | undefined;
}

function hasHistoryCandidate(mock: ReturnType<typeof vi.fn>) {
  const preview = lastHistoryImportState(mock)?.preview;
  return typeof preview === "object" && preview !== null;
}

function importControls(tree: unknown) {
  const fieldset = descendants(tree).find(
    (child) =>
      child.type === "fieldset" &&
      descendants(child).some(
        (nested) =>
          nested.type === "legend" &&
          (nested.props as { children?: unknown }).children ===
            "登録個体から読み込む",
      ),
  ) as ReactElement<{ disabled?: boolean }>;
  const input = descendants(fieldset).find(
    (child) => child.type === "input",
  ) as ReactElement<{
    onChange?: (event: { target: { value: string } }) => void;
  }>;
  const select = descendants(fieldset).find(
    (child) => child.type === "select",
  ) as ReactElement<{
    onChange?: (event: { target: { value: string } }) => void;
  }>;
  const button = descendants(fieldset).find(
    (child) => child.type === "button",
  ) as ReactElement<{ onClick?: () => void }>;
  return { disabled: fieldset.props.disabled, input, select, button };
}

async function setupFixedCalculation({
  fixed = true,
  engineVersion = "m02-v2",
  loadCollection = vi.fn(),
  saveCalculationDraft = vi.fn(),
  master: suppliedMaster,
  draft: suppliedDraft,
}: {
  fixed?: boolean;
  engineVersion?: "m02-v1" | "m02-v2";
  loadCollection?: ReturnType<typeof vi.fn>;
  saveCalculationDraft?: ReturnType<typeof vi.fn>;
  master?: CatalogMaster;
  draft?: FreeDraft;
} = {}) {
  harness.slots = [];
  harness.cursor = 0;
  harness.effects = [];
  const master = {
    ...structuredClone(suppliedMaster ?? catalogFixture.master),
    dataVersion: "old",
  } as unknown as CatalogMaster;
  const initialDraft: FreeDraft = suppliedDraft ?? {
    versions: { rulesetId: "synthetic", dataVersion: "old", engineVersion },
    attacker: calculationSide(fixedBuild("alpha")),
    defender: calculationSide(fixedBuild("beta")),
    weather: "none",
    terrain: "none",
  };
  const loadCatalog = vi.fn(async () => ({
    status: "fresh" as const,
    schemaVersion: 1 as const,
    dataVersion: "old",
    sha256: "0".repeat(64),
    master,
  }));
  const session = {
    loadCatalog,
    loadCollection,
    saveCalculationDraft,
    listCalculationDraftVersions: vi.fn(() => ["old"]),
    loadCalculationDraft: vi.fn(),
  } as unknown as SyncSession;
  const element = () => {
    harness.cursor = 0;
    return FreeCalculation({
      session,
      embedded: true,
      ...(fixed
        ? {
            heading: "当時版（old）",
            version: "old",
            initialDraft: () => structuredClone(initialDraft),
            opponentUnknownItem: true,
          }
        : { heading: "自由計算" }),
    });
  };
  element();
  const cleanupCatalog = harness.effect?.();
  await vi.waitFor(() =>
    expect(renderToStaticMarkup(element())).toContain(
      fixed ? "履歴から複製した仮想下書き" : "未保存の下書き",
    ),
  );
  const tree = element();
  const calculator = descendants(tree).find(
    (child) =>
      typeof child.type === "function" &&
      "persist" in (child.props as Record<string, unknown>),
  );
  if (!calculator) throw new Error("Calculator not rendered");
  const calculatorCursor = harness.cursor;
  const renderCalculator = (
    props = calculator.props as Record<string, unknown>,
  ) => {
    harness.cursor = calculatorCursor;
    harness.effects = [];
    return (calculator.type as (value: Record<string, unknown>) => unknown)(
      props,
    );
  };
  const loaded = (speciesId: "alpha" | "beta", hp = 0) => {
    const build = fixedBuild(speciesId, hp);
    return {
      payload: {
        schemaVersion: 1,
        revision: build.revision,
        id: build.id,
        kind: "individual",
        build,
        memo: "",
        boxId: null,
      },
    };
  };
  return { cleanupCatalog, element, loaded, loadCollection, renderCalculator };
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it("データ管理の状態文を全状態で統一し、再試行の二重送信を防ぐ", () => {
  const cases: [Parameters<typeof DataManagementStatus>[0], string, string][] =
    [
      [
        {
          state: "signed_out",
          attempt: "syncing",
          pending: 2,
          conflicts: 1,
          blocked: 1,
        },
        "ログインが必要です",
        "neutral",
      ],
      [
        { state: "ready", attempt: "syncing", conflicts: 1, blocked: 1 },
        "同期中",
        "neutral",
      ],
      [{ state: "offline", attempt: "idle" }, "同期失敗", "missing"],
      [{ state: "ready", attempt: "failed" }, "同期失敗", "missing"],
      [
        { state: "ready", attempt: "idle", pending: 2, conflicts: 1 },
        "要確認",
        "warning",
      ],
      [{ state: "ready", attempt: "idle", blocked: 1 }, "要確認", "warning"],
      [
        {
          state: "ready",
          attempt: "idle",
          notice: "対戦の回収が未完了です。",
        },
        "要確認",
        "warning",
      ],
      [{ state: "ready", attempt: "idle", pending: 2 }, "同期待ち", "warning"],
      [{ state: "ready", attempt: "idle" }, "同期済み", "success"],
    ];
  for (const [props, expected, tone] of cases) {
    const tree = DataManagementStatus(props);
    const statuses = descendants(tree).filter(
      (element) =>
        element.type === "p" && classTokens(element).includes("ui-status"),
    );
    expect(statuses).toHaveLength(1);
    const [status] = statuses;
    const attributes = status?.props as {
      className?: string;
      "data-tone"?: string;
    };
    expect(attributes.className?.split(/\s+/)).toContain("ui-status");
    expect(attributes["data-tone"]).toBe(tone);
    expect(textContent(status).trim()).toBe(expected);
  }

  const ready = DataManagementStatus({
    state: "ready",
    pending: 7,
    attempt: "failed",
    notice: "端末の編集を保持しています。",
  });
  const readyHtml = renderToStaticMarkup(ready);
  expect(readyHtml).toContain('aria-label="同期状態"');
  expect(readyHtml).toContain("未同期 7 件");
  expect(readyHtml).toContain("端末の編集を保持しています。");

  const onRetry = vi.fn();
  const recovered = DataManagementStatus({
    state: "ready",
    pending: 0,
    attempt: "idle",
    notice: "対戦の回収が未完了です。",
    onRetry,
  });
  expect(renderToStaticMarkup(recovered)).toContain("要確認");
  expect(renderToStaticMarkup(recovered)).toContain('data-tone="warning"');
  const recoveryButton = descendants(recovered).find(
    (element) => element.type === "button",
  ) as ReactElement<{ onClick?: () => void }>;
  recoveryButton.props.onClick?.();
  expect(onRetry).toHaveBeenCalledTimes(1);

  const failed = DataManagementStatus({
    state: "offline",
    attempt: "idle",
    onRetry,
  });
  const failedButton = descendants(failed).find(
    (element) => element.type === "button",
  ) as ReactElement<{
    children?: unknown;
    disabled?: boolean;
    "aria-busy"?: boolean;
    onClick?: () => void;
  }>;
  const click = (button: typeof failedButton) => {
    if (!button.props.disabled) button.props.onClick?.();
  };
  expect(textContent(failedButton)).toBe("同期を再試行");
  expect(failedButton.props.disabled).toBe(false);
  expect(failedButton.props["aria-busy"]).toBe(false);
  click(failedButton);
  expect(onRetry).toHaveBeenCalledTimes(2);

  const syncing = DataManagementStatus({
    state: "offline",
    attempt: "syncing",
    onRetry,
  });
  const syncingButton = descendants(syncing).find(
    (element) => element.type === "button",
  ) as typeof failedButton;
  expect(textContent(syncingButton)).toBe("同期中…");
  expect(syncingButton.props.disabled).toBe(true);
  expect(syncingButton.props["aria-busy"]).toBe(true);
  click(syncingButton);
  expect(onRetry).toHaveBeenCalledTimes(2);

  const waiting = DataManagementStatus({
    state: "ready",
    pending: 2,
    attempt: "idle",
    onRetry,
  });
  const waitingButton = descendants(waiting).find(
    (element) => element.type === "button",
  ) as typeof failedButton;
  expect(textContent(waitingButton)).toBe("同期を再試行");
  expect(waitingButton.props.disabled).toBe(false);
  click(waitingButton);
  expect(onRetry).toHaveBeenCalledTimes(3);

  expect(
    descendants(
      DataManagementStatus({ state: "ready", attempt: "idle", onRetry }),
    ).find((element) => element.type === "button"),
  ).toBeUndefined();
});

it("データ管理を共通カードで表示し、競合一覧と構築編集を配置する", async () => {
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
  harness.notify({ status: "ready", pending: 2, conflicts: 2, blocked: 0 });
  harness.session.conflicts.mockResolvedValue([
    { mutationId: "first", local: { kind: "individual", id: "one" } },
    { mutationId: "second", local: { kind: "individual", id: "two" } },
  ]);
  harness.session.collectionOperationConflicts.mockResolvedValue([]);
  await comparisonButton(render())?.props.onClick();

  const navigation = descendants(render()).find(
    (element) => element.type === WorkspaceNavigation,
  ) as ReactElement<{ data: unknown }>;
  const management = elementWithClass(navigation.props.data, "data-management");
  expect(management).toBeDefined();
  const status = descendants(navigation.props.data).find(
    (element) => element.type === DataManagementStatus,
  ) as ReactElement<{ pending?: number; conflicts?: number }>;
  expect(status.props).toMatchObject({ pending: 2, conflicts: 2 });
  expect(renderToStaticMarkup(status)).toContain(
    "ui-card data-management-status",
  );
  expect(
    elementWithClass(navigation.props.data, "data-management-conflicts"),
  ).toBeDefined();
  expect(
    descendants(navigation.props.data).filter((element) =>
      classTokens(element).includes("data-management-conflict"),
    ),
  ).toHaveLength(2);
  const build = elementWithClass(
    navigation.props.data,
    "data-management-build",
  );
  expect(build?.type).toBe("fieldset");
  cleanup?.();
});

it("同期失敗後も一時情報の部品を保持し、再試行完了後に未同期件数を更新する", async () => {
  vi.stubGlobal("window", {
    addEventListener() {},
    removeEventListener() {},
    setInterval() {},
    clearInterval() {},
  });
  vi.stubGlobal("BroadcastChannel", undefined);
  harness.slots = [];
  harness.session.owner = "alice";
  const originalTick = harness.session.tick.getMockImplementation();
  harness.session.tick.mockImplementation(async () => {});
  render();
  const cleanup = harness.effect?.();
  const data = () => {
    const navigation = descendants(render()).find(
      (element) => element.type === WorkspaceNavigation,
    ) as ReactElement<{ data: unknown }>;
    return navigation.props.data;
  };
  const temporary = () =>
    descendants(data()).find((element) => element.type === TemporaryInfo);
  const status = () =>
    descendants(data()).find(
      (element) => element.type === DataManagementStatus,
    ) as ReactElement<Parameters<typeof DataManagementStatus>[0]>;
  await vi.waitFor(() => expect(status().props.attempt).toBe("idle"));
  harness.notify({ status: "ready", pending: 2, conflicts: 0, blocked: 0 });
  expect(status().props).toMatchObject({
    state: "ready",
    pending: 2,
    attempt: "idle",
  });
  expect(temporary()?.props).toMatchObject({ available: true });

  harness.notify({ status: "offline", pending: 0, conflicts: 0, blocked: 0 });
  expect(status().props.state).toBe("offline");
  expect(status().props.onRetry).toEqual(expect.any(Function));
  expect(temporary()?.props).toMatchObject({ available: false });

  const releaseRetry = deferred<void>();
  harness.session.tick.mockImplementationOnce(async () => {
    await releaseRetry.promise;
    harness.notify({ status: "ready", pending: 0, conflicts: 0, blocked: 0 });
  });
  status().props.onRetry?.();
  await Promise.resolve();
  const syncingStatus = status();
  expect(syncingStatus.props.attempt).toBe("syncing");
  const syncingButton = descendants(
    DataManagementStatus(syncingStatus.props),
  ).find((element) => element.type === "button") as ReactElement<{
    disabled?: boolean;
    "aria-busy"?: boolean;
  }>;
  expect(syncingButton.props.disabled).toBe(true);
  expect(syncingButton.props["aria-busy"]).toBe(true);

  releaseRetry.resolve();
  await vi.waitFor(() =>
    expect(status().props).toMatchObject({
      state: "ready",
      pending: 0,
      attempt: "idle",
    }),
  );
  expect(renderToStaticMarkup(DataManagementStatus(status().props))).toContain(
    "未同期 0 件",
  );
  expect(temporary()?.props).toMatchObject({ available: true });
  harness.session.tick.mockImplementation(originalTick ?? (async () => {}));
  cleanup?.();
});

it("対戦回収が未完了なら要確認と再試行を表示し、回収成功後だけ同期済みにする", async () => {
  vi.stubGlobal("window", {
    addEventListener() {},
    removeEventListener() {},
    setInterval() {},
    clearInterval() {},
  });
  vi.stubGlobal("BroadcastChannel", undefined);
  harness.slots = [];
  harness.session.owner = "alice";
  const originalTick = harness.session.tick.getMockImplementation();
  harness.session.tick.mockImplementation(async () => {
    harness.notify({ status: "ready", pending: 0, conflicts: 0, blocked: 0 });
  });
  harness.list.mockResolvedValueOnce([{ id: "battle-1" }]);
  render();
  const cleanup = harness.effect?.();
  const status = () => {
    const navigation = descendants(render()).find(
      (element) => element.type === WorkspaceNavigation,
    ) as ReactElement<{ data: unknown }>;
    return descendants(navigation.props.data).find(
      (element) => element.type === DataManagementStatus,
    ) as ReactElement<Parameters<typeof DataManagementStatus>[0]>;
  };
  await vi.waitFor(() =>
    expect(status().props).toMatchObject({
      state: "ready",
      pending: 0,
      attempt: "idle",
      notice: expect.stringContaining("送信待ち"),
    }),
  );
  const pendingRetry = renderToStaticMarkup(
    DataManagementStatus(status().props),
  );
  expect(pendingRetry).toContain("要確認");
  expect(pendingRetry).toContain('data-tone="warning"');
  expect(pendingRetry).toContain("同期を再試行");
  expect(pendingRetry).not.toContain(">同期済み<");

  status().props.onRetry?.();
  await vi.waitFor(() =>
    expect(status().props).toMatchObject({
      state: "ready",
      pending: 0,
      attempt: "idle",
      notice: "",
    }),
  );
  const recovered = renderToStaticMarkup(DataManagementStatus(status().props));
  expect(recovered).toContain(">同期済み<");
  expect(recovered).toContain('data-tone="success"');
  expect(recovered).not.toContain("同期を再試行");
  harness.session.tick.mockImplementation(originalTick ?? (async () => {}));
  cleanup?.();
});

it("一時情報の新規保存本文を入力すると更新保護を解除しない", async () => {
  vi.stubGlobal("window", {
    addEventListener() {},
    removeEventListener() {},
    setInterval() {},
    clearInterval() {},
  });
  vi.stubGlobal("BroadcastChannel", undefined);
  harness.slots = [];
  harness.session.owner = "alice";
  const safety = vi.fn();
  const originalTick = harness.session.tick.getMockImplementation();
  harness.session.tick.mockImplementation(async () => {
    harness.notify({ status: "ready", pending: 0, conflicts: 0, blocked: 0 });
  });
  render(safety);
  const cleanupEffect = harness.effect?.();
  await vi.waitFor(() => expect(safety).toHaveBeenLastCalledWith(true));
  const temporary = descendants(render(safety)).find(
    (element) => element.type === TemporaryInfo,
  ) as ReactElement<Parameters<typeof TemporaryInfo>[0]>;
  expect(temporary).toBeDefined();
  const parentSlots = harness.slots.slice();
  harness.slots = [];
  harness.cursor = 0;
  const tree = TemporaryInfo(temporary.props);
  const draft = descendants(tree).find(
    (element) => element.type === "textarea",
  ) as ReactElement<{
    onChange: (event: { target: { value: string } }) => void;
  }>;
  safety.mockClear();
  draft.props.onChange({ target: { value: '{"kind":"observation"}' } });
  expect(safety).toHaveBeenCalledWith(false);
  harness.slots = parentSlots;
  safety.mockClear();
  harness.notify({ status: "ready", pending: 0, conflicts: 0, blocked: 0 });
  expect(safety).toHaveBeenLastCalledWith(false);
  harness.session.tick.mockImplementation(originalTick ?? (async () => {}));
  cleanupEffect?.();
});

it("絞り込み外の既知名称を表示し、真の名称欠損は名称不明にする", async () => {
  const extended = structuredClone(
    catalogFixture.master,
  ) as unknown as CatalogMaster;
  const ability = extended.abilities[0];
  const item = extended.items[0];
  const move = extended.moves[0];
  if (!ability || !item || !move) throw new Error("Missing fixture entries");
  extended.abilities.push({
    ...ability,
    id: "outsideability",
    nameJa: "対象外特性",
  });
  extended.items.push({ ...item, id: "outsideitem", nameJa: "対象外持ち物" });
  extended.moves.push({ ...move, id: "outsidemove", nameJa: "対象外技" });
  const outside = buildSchema.parse({
    ...fixedBuild("alpha"),
    abilityId: "outsideability",
    itemId: "outsideitem",
    moves: ["outsidemove"],
  });
  const missing = buildSchema.parse({
    ...fixedBuild("beta"),
    abilityId: "missingability",
    itemId: "missingitem",
    moves: ["missingmove"],
  });
  const draft: FreeDraft = {
    versions: {
      rulesetId: "synthetic",
      dataVersion: "old",
      engineVersion: "m02-v2",
    },
    attacker: calculationSide(outside),
    defender: calculationSide(missing),
    weather: "none",
    terrain: "none",
  };
  const { cleanupCatalog, renderCalculator } = await setupFixedCalculation({
    master: extended,
    draft,
  });
  const tree = renderCalculator();
  const choice = (sideLabel: string, label: string) => {
    const editor = sideEditor(tree, sideLabel);
    const sideTree = (editor.type as (props: unknown) => unknown)(editor.props);
    return descendants(sideTree).find(
      (child) =>
        child.type === CatalogChoice &&
        (child.props as { label?: string }).label === label,
    ) as ReactElement<{ unknownValueLabel?: string; value?: string }>;
  };
  for (const [label, value, expected] of [
    ["特性", "outsideability", "対象外特性"],
    ["持ち物", "outsideitem", "対象外持ち物"],
    ["技1", "outsidemove", "対象外技"],
  ] as const)
    expect(choice("攻撃側", label).props).toMatchObject({
      value,
      unknownValueLabel: expected,
    });
  for (const [label, value] of [
    ["特性", "missingability"],
    ["持ち物", "missingitem"],
    ["技1", "missingmove"],
  ] as const)
    expect(choice("防御側", label).props).toMatchObject({
      value,
      unknownValueLabel: "名称不明",
    });
  cleanupCatalog?.();
});

it("別タブ通知なしでも定期確認の失敗で履歴を外し、復帰・本人変更で作り直す", async () => {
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
  harness.session.owner = "poke-ciel-private-trial";
  const history = () =>
    descendants(render()).find((element) => element.type === BattleHistory);
  expect(history()).toBeUndefined();
  const cleanup = harness.effect?.();
  const ticks = harness.session.tick.mock.calls.length;
  await vi.waitFor(() =>
    expect(harness.session.tick).toHaveBeenCalledTimes(ticks + 1),
  );
  harness.notify({ status: "ready" });
  expect(history()).toBeUndefined();
  vi.stubEnv("MODE", "private-trial");
  const first = history()?.key;
  expect(first).toBeTruthy();
  harness.session.tick.mockImplementationOnce(() =>
    harness.notify({ status: "offline" }),
  );
  harness.timer();
  expect(history()).toBeUndefined();
  harness.notify({ status: "ready" });
  const restored = history()?.key;
  expect(restored).toBeTruthy();
  expect(restored).not.toBe(first);
  harness.notify({ status: "signed_out" });
  expect(history()).toBeUndefined();
  harness.session.owner = "bob";
  harness.notify({ status: "ready" });
  expect(history()).toBeUndefined();
  cleanup?.();
});

it("履歴JSONの読込み中だけを一時offlineで解除し、候補と結果不明は復元し、ログアウトで破棄する", async () => {
  vi.stubGlobal("window", {
    addEventListener() {},
    removeEventListener() {},
    setInterval(callback: () => void) {
      harness.timer = callback;
    },
    clearInterval() {},
  });
  vi.stubGlobal("BroadcastChannel", undefined);
  vi.stubEnv("MODE", "private-trial");
  harness.slots = [];
  harness.session.generation = 0;
  harness.session.owner = "poke-ciel-private-trial";
  const safety = vi.fn();
  render(safety);
  const cleanup = harness.effect?.();
  await new Promise(setImmediate);
  harness.notify({ status: "ready", pending: 0, conflicts: 0, blocked: 0 });
  const history = () =>
    descendants(render(safety)).find(
      (element) => element.type === BattleHistory,
    ) as
      | ReactElement<{
          importState: HistoryImportState;
          onImportState: (
            state: HistoryImportState,
            generation: number,
            owner: string | null,
          ) => void;
        }>
      | undefined;
  const candidate: HistoryImportState = {
    preview: { count: 2, rawText: "{}" },
    failure: "unknown",
    importing: false,
  };
  const active = history();
  if (!active) throw new Error("Missing BattleHistory");
  active.props.onImportState(
    candidate,
    harness.session.generation,
    "poke-ciel-private-trial",
  );
  expect(safety).toHaveBeenLastCalledWith(false);
  harness.notify({ status: "offline", pending: 0, conflicts: 0, blocked: 0 });
  expect(history()).toBeUndefined();
  harness.notify({ status: "ready", pending: 0, conflicts: 0, blocked: 0 });
  expect(history()?.props.importState).toEqual(candidate);
  expect(safety).toHaveBeenLastCalledWith(false);
  active.props.onImportState(
    { ...emptyHistoryImportState, preview: "reading" },
    harness.session.generation,
    "poke-ciel-private-trial",
  );
  expect(safety).toHaveBeenLastCalledWith(false);
  harness.notify({ status: "offline", pending: 0, conflicts: 0, blocked: 0 });
  harness.notify({ status: "ready", pending: 0, conflicts: 0, blocked: 0 });
  expect(history()?.props.importState).toEqual(emptyHistoryImportState);
  expect(safety).toHaveBeenLastCalledWith(true);
  const restored = history();
  if (!restored) throw new Error("Missing BattleHistory");
  restored.props.onImportState(
    candidate,
    harness.session.generation,
    "poke-ciel-private-trial",
  );
  expect(history()?.props.importState).toEqual(candidate);
  harness.notify({
    status: "signed_out",
    pending: 0,
    conflicts: 0,
    blocked: 0,
  });
  harness.notify({ status: "ready", pending: 0, conflicts: 0, blocked: 0 });
  expect(history()?.props.importState).toEqual(emptyHistoryImportState);
  cleanup?.();
});

it("復元の送信待ちを一時offlineでも保持し、同じセッションへ復帰したら再開し、ログアウト時に破棄する", () => {
  vi.stubGlobal("window", {
    addEventListener() {},
    removeEventListener() {},
    setInterval(callback: () => void) {
      harness.timer = callback;
    },
    clearInterval() {},
  });
  vi.stubGlobal("BroadcastChannel", undefined);
  vi.stubEnv("MODE", "private-trial");
  harness.slots = [];
  harness.session.owner = "poke-ciel-private-trial";
  render();
  const cleanup = harness.effect?.();
  harness.notify({ status: "ready", pending: 0, conflicts: 0, blocked: 0 });
  const history = () =>
    descendants(render()).find((element) => element.type === BattleHistory) as
      | ReactElement<{
          pendingRestore: { current: PendingTrashRestore | null };
        }>
      | undefined;
  const pending: PendingTrashRestore = {
    owner: "poke-ciel-private-trial",
    generation: harness.session.generation,
    id: historyRow().id,
  };
  const active = history();
  if (!active) throw new Error("Missing BattleHistory");
  active.props.pendingRestore.current = pending;

  harness.notify({ status: "offline", pending: 0, conflicts: 0, blocked: 0 });
  expect(history()).toBeUndefined();
  harness.notify({ status: "ready", pending: 0, conflicts: 0, blocked: 0 });
  expect(history()?.props.pendingRestore.current).toEqual(pending);

  harness.notify({
    status: "signed_out",
    pending: 0,
    conflicts: 0,
    blocked: 0,
  });
  harness.notify({ status: "ready", pending: 0, conflicts: 0, blocked: 0 });
  expect(history()?.props.pendingRestore.current).toBeNull();
  cleanup?.();
});

it("開始日時は時差込みで比較し、不正な暦・時差・範囲を拒む", () => {
  const from = "2026-12-06T09:00:00+09:00";
  expect(validPeriod({ from, to: "2026-12-05T19:00:00.000-05:00" })).toBe(true);
  expect(validPeriod({ from, to: "2026-12-05T23:59:59.999Z" })).toBe(false);
  expect(validPeriod({ from, to: "" })).toBe(true);
  const min = "-271821-04-19T19:00:00-05:00";
  const max = "+275760-09-13T09:00:00+09:00";
  expect(validPeriod({ from: min, to: "-271821-04-20T00:00:00Z" })).toBe(true);
  expect(validPeriod({ from: "+275760-09-13T00:00:00Z", to: max })).toBe(true);
  for (const to of [
    "-271821-04-19T18:59:59.999-05:00",
    "+275760-09-13T09:00:00.001+09:00",
    "2026-12-06",
    "2026-12-06T09:00:00",
    "2026-02-29T09:00:00Z",
    "2026-12-06T24:00:00Z",
    "2026-12-06T09:00:00+14:01",
    "2026-12-06T09:00:00-05:60",
    "+275760-09-13T00:00:00.001Z",
    "+275760-09-13T00:00:00-01:00",
  ]) {
    expect(validPeriod({ to })).toBe(false);
    expect(validPeriod({ from: to })).toBe(false);
  }
});

it("固定版の履歴計算は下書きを読まず、仮想編集を端末へ保存しない", async () => {
  harness.slots = [];
  harness.cursor = 0;
  const master = {
    ...structuredClone(catalogFixture.master),
    dataVersion: "old",
  } as unknown as CatalogMaster;
  const build = buildSchema.parse({
    schemaVersion: 1,
    revision: 0,
    id: crypto.randomUUID(),
    speciesId: "alpha",
    level: 50,
    stats: { hp: 0, atk: 0, def: 0, spa: 0, spd: 0, spe: 0 },
    statPoints: { hp: 0, atk: 0, def: 0, spa: 0, spd: 0, spe: 0 },
    natureId: "hardy",
    abilityId: "pressure",
    itemId: null,
    moves: ["tackle"],
  });
  const draft: FreeDraft = {
    versions: {
      rulesetId: "synthetic",
      dataVersion: "old",
      engineVersion: "m02-v2",
    },
    attacker: calculationSide(build),
    defender: calculationSide(build),
    weather: "none",
    terrain: "none",
  };
  const loadCatalog = vi.fn(async () => ({
    status: "fresh" as const,
    schemaVersion: 1 as const,
    dataVersion: "old",
    sha256: "0".repeat(64),
    master,
  }));
  const saveCalculationDraft = vi.fn();
  const listCalculationDraftVersions = vi.fn(() => ["old"]);
  const loadCalculationDraft = vi.fn();
  const onUnsaved = vi.fn();
  const session = {
    loadCatalog,
    saveCalculationDraft,
    listCalculationDraftVersions,
    loadCalculationDraft,
  } as unknown as SyncSession;
  const element = () => {
    harness.cursor = 0;
    return FreeCalculation({
      session,
      embedded: true,
      heading: "当時版（old）",
      version: "old",
      initialDraft: () => structuredClone(draft),
      opponentUnknownItem: true,
      onUnsaved,
    });
  };
  element();
  const cleanup = harness.effect?.();
  expect(renderToStaticMarkup(element())).toContain("マスター検証中");
  await vi.waitFor(() => expect(loadCatalog).toHaveBeenCalledWith("old"));
  await vi.waitFor(() =>
    expect(renderToStaticMarkup(element())).toContain(
      "履歴から複製した仮想下書き",
    ),
  );
  expect(renderToStaticMarkup(element())).not.toContain("保存済み下書き");
  const tree = element();
  const calculatorCursor = harness.cursor;
  const calculator = descendants(tree).find(
    (child) =>
      typeof child.type === "function" &&
      "initialDraft" in (child.props as Record<string, unknown>),
  );
  expect(calculator).toBeDefined();
  const rendered = (
    calculator?.type as (props: Record<string, unknown>) => unknown
  )(calculator?.props as Record<string, unknown>);
  const attacker = descendants(rendered).find(
    (child) =>
      typeof child.type === "function" &&
      (child.props as { label?: string }).label === "攻撃側",
  );
  expect(attacker).toBeDefined();
  const defender = descendants(rendered).find(
    (child) =>
      typeof child.type === "function" &&
      (child.props as { label?: string }).label === "防御側",
  );
  expect((attacker?.props as { itemEmpty?: string }).itemEmpty).toBe("なし");
  expect((defender?.props as { itemEmpty?: string }).itemEmpty).toBe(
    "未判明（計算用になし）",
  );
  const swapButton = descendants(rendered).find(
    (child) =>
      child.type === "button" &&
      (child.props as { children?: unknown }).children === "攻守を入れ替え",
  ) as ReactElement<{ onClick?: () => void }> | undefined;
  expect(swapButton).toBeDefined();
  swapButton?.props.onClick?.();
  harness.cursor = calculatorCursor;
  const swapped = (
    calculator?.type as (props: Record<string, unknown>) => unknown
  )(calculator?.props as Record<string, unknown>);
  const itemEmpty = (renderedTree: unknown, label: string) =>
    (
      descendants(renderedTree).find(
        (child) =>
          typeof child.type === "function" &&
          (child.props as { label?: string }).label === label,
      )?.props as { itemEmpty?: string } | undefined
    )?.itemEmpty;
  expect(itemEmpty(swapped, "攻撃側")).toBe("未判明（計算用になし）");
  expect(itemEmpty(swapped, "防御側")).toBe("なし");
  const swapBack = descendants(swapped).find(
    (child) =>
      child.type === "button" &&
      (child.props as { children?: unknown }).children === "攻守を入れ替え",
  ) as ReactElement<{ onClick?: () => void }> | undefined;
  swapBack?.props.onClick?.();
  harness.cursor = calculatorCursor;
  const restored = (
    calculator?.type as (props: Record<string, unknown>) => unknown
  )(calculator?.props as Record<string, unknown>);
  expect(itemEmpty(restored, "攻撃側")).toBe("なし");
  expect(itemEmpty(restored, "防御側")).toBe("未判明（計算用になし）");
  const swapAgain = descendants(restored).find(
    (child) =>
      child.type === "button" &&
      (child.props as { children?: unknown }).children === "攻守を入れ替え",
  ) as ReactElement<{ onClick?: () => void }> | undefined;
  swapAgain?.props.onClick?.();
  harness.cursor = calculatorCursor;
  const beforeRestore = (
    calculator?.type as (props: Record<string, unknown>) => unknown
  )(calculator?.props as Record<string, unknown>);
  expect(itemEmpty(beforeRestore, "攻撃側")).toBe("未判明（計算用になし）");
  expect(itemEmpty(beforeRestore, "防御側")).toBe("なし");
  const restoreButton = descendants(beforeRestore).find(
    (child) =>
      child.type === "button" &&
      (child.props as { children?: unknown }).children ===
        "仮想編集を複製時点へ戻す",
  ) as ReactElement<{ onClick?: () => void }> | undefined;
  expect(restoreButton).toBeDefined();
  restoreButton?.props.onClick?.();
  harness.cursor = calculatorCursor;
  const restoredFromVirtualDraft = (
    calculator?.type as (props: Record<string, unknown>) => unknown
  )(calculator?.props as Record<string, unknown>);
  expect(itemEmpty(restoredFromVirtualDraft, "攻撃側")).toBe("なし");
  expect(itemEmpty(restoredFromVirtualDraft, "防御側")).toBe(
    "未判明（計算用になし）",
  );
  const editor = (
    attacker?.type as (props: Record<string, unknown>) => unknown
  )(attacker?.props as Record<string, unknown>);
  const input = descendants(editor).find(
    (child) =>
      child.type === "input" &&
      (child.props as { max?: unknown }).max === 32 &&
      typeof (child.props as { onChange?: unknown }).onChange === "function",
  ) as ReactElement<{
    onChange?: (event: { target: { value: string } }) => void;
  }>;
  expect(input).toBeDefined();
  input.props.onChange?.({ target: { value: "1" } });
  const edited = element();
  expect(renderToStaticMarkup(edited)).toContain("仮想下書きを編集しています");
  expect(onUnsaved).toHaveBeenLastCalledWith(true);
  harness.cursor = calculatorCursor;
  const editedCalculator = (
    calculator?.type as (props: Record<string, unknown>) => unknown
  )(calculator?.props as Record<string, unknown>);
  buttonByText(editedCalculator, "仮想編集を複製時点へ戻す")?.props.onClick?.();
  expect(onUnsaved).toHaveBeenLastCalledWith(false);
  expect(saveCalculationDraft).not.toHaveBeenCalled();
  expect(listCalculationDraftVersions).not.toHaveBeenCalled();
  expect(loadCalculationDraft).not.toHaveBeenCalled();
  expect(draft.attacker.build.statPoints?.hp).toBe(0);
  cleanup?.();
});

it("登録個体の読込み中に仮想編集・攻守入替しても再取得せず応答を破棄する", async () => {
  const first = deferred<unknown>();
  const second = deferred<unknown>();
  const loadCollection = vi
    .fn()
    .mockReturnValueOnce(first.promise)
    .mockReturnValueOnce(second.promise);
  const { cleanupCatalog, loaded, renderCalculator } =
    await setupFixedCalculation({ loadCollection });
  let tree = renderCalculator();
  let controls = importControls(tree);
  controls.input.props.onChange?.({ target: { value: "registered" } });
  tree = renderCalculator();
  controls = importControls(tree);
  controls.button.props.onClick?.();
  tree = renderCalculator();
  expect(importControls(tree).disabled).toBe(true);
  harness.effects[0]?.();
  expect(loadCollection).toHaveBeenCalledTimes(1);

  const defender = sideEditor(tree, "防御側");
  const defenderUi = (
    defender.type as (props: Record<string, unknown>) => unknown
  )(defender.props as Record<string, unknown>);
  const hpInput = descendants(defenderUi).find(
    (child) =>
      child.type === "input" &&
      (child.props as { max?: unknown }).max === 32 &&
      typeof (child.props as { onChange?: unknown }).onChange === "function",
  ) as ReactElement<{
    onChange: (event: { target: { value: string } }) => void;
  }>;
  hpInput.props.onChange({ target: { value: "1" } });
  tree = renderCalculator();
  harness.effects[0]?.();
  expect(loadCollection).toHaveBeenCalledTimes(1);
  first.resolve(loaded("alpha"));
  await nextTask();
  tree = renderCalculator();
  expect(sideValue(tree, "防御側").build.statPoints?.hp).toBe(1);

  buttonByText(tree, "仮想編集を複製時点へ戻す")?.props.onClick?.();
  tree = renderCalculator();
  controls = importControls(tree);
  controls.button.props.onClick?.();
  tree = renderCalculator();
  harness.effects[0]?.();
  expect(loadCollection).toHaveBeenCalledTimes(2);
  buttonByText(tree, "攻守を入れ替え")?.props.onClick?.();
  tree = renderCalculator();
  harness.effects[0]?.();
  expect(loadCollection).toHaveBeenCalledTimes(2);
  second.resolve(loaded("alpha"));
  await nextTask();
  tree = renderCalculator();
  expect(sideValue(tree, "攻撃側").build.speciesId).toBe("beta");
  expect(sideValue(tree, "防御側").build.speciesId).toBe("alpha");
  expect(currentItemEmpty(tree, "攻撃側")).toBe("未判明（計算用になし）");
  expect(currentItemEmpty(tree, "防御側")).toBe("なし");
  cleanupCatalog?.();
});

it("読込み中の未保存変更破棄でも再取得せず破棄後の下書きを保持する", async () => {
  vi.stubGlobal("window", { confirm: () => true });
  const pending = deferred<unknown>();
  const loadCollection = vi.fn().mockReturnValueOnce(pending.promise);
  const saveCalculationDraft = vi.fn(() => {
    throw new Error("quota");
  });
  const { cleanupCatalog, loaded, renderCalculator } =
    await setupFixedCalculation({
      fixed: false,
      loadCollection,
      saveCalculationDraft,
    });
  let tree = renderCalculator();
  const attacker = sideEditor(tree, "攻撃側");
  const attackerUi = (
    attacker.type as (props: Record<string, unknown>) => unknown
  )(attacker.props as Record<string, unknown>);
  const hpInput = descendants(attackerUi).find(
    (child) =>
      child.type === "input" &&
      (child.props as { max?: unknown }).max === 32 &&
      typeof (child.props as { onChange?: unknown }).onChange === "function",
  ) as ReactElement<{
    onChange: (event: { target: { value: string } }) => void;
  }>;
  hpInput.props.onChange({ target: { value: "1" } });
  tree = renderCalculator();
  expect(sideValue(tree, "攻撃側").build.statPoints?.hp).toBe(1);

  let controls = importControls(tree);
  controls.input.props.onChange?.({ target: { value: "registered" } });
  tree = renderCalculator();
  controls = importControls(tree);
  controls.button.props.onClick?.();
  tree = renderCalculator();
  harness.effects[0]?.();
  expect(loadCollection).toHaveBeenCalledTimes(1);

  buttonByText(tree, "未保存の変更を破棄")?.props.onClick?.();
  tree = renderCalculator();
  harness.effects[0]?.();
  expect(loadCollection).toHaveBeenCalledTimes(1);
  pending.resolve(loaded("beta"));
  await nextTask();
  tree = renderCalculator();
  expect(sideValue(tree, "攻撃側").build.speciesId).toBe("alpha");
  expect(sideValue(tree, "攻撃側").build.statPoints?.hp).toBe(0);
  cleanupCatalog?.();
});

it("未判明の持ち物は読込み成功と種族差し替えで解除し、失敗と復元では履歴状態を保つ", async () => {
  const loadCollection = vi.fn();
  const { cleanupCatalog, loaded, renderCalculator } =
    await setupFixedCalculation({ loadCollection });
  let tree = renderCalculator();
  expect(currentItemEmpty(tree, "攻撃側")).toBe("なし");
  expect(currentItemEmpty(tree, "防御側")).toBe("未判明（計算用になし）");

  let pending = deferred<unknown>();
  loadCollection.mockReturnValueOnce(pending.promise);
  let controls = importControls(tree);
  controls.input.props.onChange?.({ target: { value: "registered" } });
  tree = renderCalculator();
  controls = importControls(tree);
  controls.button.props.onClick?.();
  tree = renderCalculator();
  harness.effects[0]?.();
  pending.resolve(loaded("alpha"));
  await nextTask();
  tree = renderCalculator();
  expect(currentItemEmpty(tree, "攻撃側")).toBe("なし");
  expect(currentItemEmpty(tree, "防御側")).toBe("未判明（計算用になし）");

  buttonByText(tree, "攻守を入れ替え")?.props.onClick?.();
  tree = renderCalculator();
  expect(currentItemEmpty(tree, "攻撃側")).toBe("未判明（計算用になし）");
  expect(currentItemEmpty(tree, "防御側")).toBe("なし");

  pending = deferred<unknown>();
  loadCollection.mockReturnValueOnce(pending.promise);
  controls = importControls(tree);
  controls.button.props.onClick?.();
  tree = renderCalculator();
  harness.effects[0]?.();
  pending.resolve(loaded("alpha"));
  await nextTask();
  tree = renderCalculator();
  expect(currentItemEmpty(tree, "攻撃側")).toBe("なし");
  expect(currentItemEmpty(tree, "防御側")).toBe("なし");

  buttonByText(tree, "仮想編集を複製時点へ戻す")?.props.onClick?.();
  tree = renderCalculator();
  expect(currentItemEmpty(tree, "攻撃側")).toBe("なし");
  expect(currentItemEmpty(tree, "防御側")).toBe("未判明（計算用になし）");

  pending = deferred<unknown>();
  loadCollection.mockReturnValueOnce(pending.promise);
  controls = importControls(tree);
  controls.select.props.onChange?.({ target: { value: "defender" } });
  tree = renderCalculator();
  controls = importControls(tree);
  controls.button.props.onClick?.();
  tree = renderCalculator();
  harness.effects[0]?.();
  pending.reject(new Error("offline"));
  await nextTask();
  tree = renderCalculator();
  expect(currentItemEmpty(tree, "攻撃側")).toBe("なし");
  expect(currentItemEmpty(tree, "防御側")).toBe("未判明（計算用になし）");

  const defenderUi = () => {
    const defender = sideEditor(tree, "防御側");
    return (defender.type as (props: Record<string, unknown>) => unknown)(
      defender.props as Record<string, unknown>,
    );
  };
  const points = descendants(defenderUi()).find(
    (child) =>
      child.type === "input" && (child.props as { max?: number }).max === 32,
  ) as ReactElement<{
    onChange: (event: { target: { value: string } }) => void;
  }>;
  const before = sideValue(tree, "防御側");
  for (const value of ["33", "-1", "1.5"]) {
    points.props.onChange({ target: { value } });
    tree = renderCalculator();
    expect(sideValue(tree, "防御側")).toEqual(before);
  }
  const level = descendants(defenderUi()).find(
    (child) =>
      child.type === "input" && (child.props as { min?: number }).min === 1,
  ) as ReactElement<{
    onChange: (event: { target: { value: string } }) => void;
  }>;
  level.props.onChange({ target: { value: "" } });
  tree = renderCalculator();
  const species = descendants(defenderUi()).find(
    (child) =>
      typeof child.type === "function" &&
      (child.props as { label?: string }).label === "種族・フォルム",
  ) as ReactElement<{ onChange: (id: string) => void }> | undefined;
  expect(species).toBeDefined();
  const edited = sideValue(tree, "防御側");
  species?.props.onChange("beta");
  tree = renderCalculator();
  expect(sideValue(tree, "防御側")).toEqual(edited);
  species?.props.onChange("alpha");
  tree = renderCalculator();
  expect(sideValue(tree, "防御側").build.speciesId).toBe("alpha");
  expect(sideValue(tree, "防御側").build.level).toBe(50);
  expect(currentItemEmpty(tree, "防御側")).toBe("なし");

  buttonByText(tree, "仮想編集を複製時点へ戻す")?.props.onClick?.();
  tree = renderCalculator();
  expect(sideValue(tree, "防御側").build.speciesId).toBe("beta");
  expect(currentItemEmpty(tree, "防御側")).toBe("未判明（計算用になし）");
  cleanupCatalog?.();
});

it("当時エンジンm02-v1の命中欄は無条件分布の計算時判定を案内しない", async () => {
  const { cleanupCatalog, element } = await setupFixedCalculation({
    engineVersion: "m02-v1",
  });
  const markup = renderToStaticMarkup(element());
  expect(markup).toContain("エンジン m02-v1");
  expect(markup).not.toContain("無条件分布は計算時に判定します");
  cleanupCatalog?.();
});

it("履歴複製の既知診断を保持し未知例外だけ定型文にする", async () => {
  const master = {
    ...structuredClone(catalogFixture.master),
    dataVersion: "old",
  } as unknown as CatalogMaster;
  const fallback =
    "履歴の計算入力を準備できません。データ版と入力内容を確認してください。";
  const cases: [Error, string][] = [
    [
      new TypeError("対象版のルールがカタログにありません"),
      "対象版のルールがカタログにありません",
    ],
    [
      new TypeError("履歴の自分側種族が対象版のカタログにありません"),
      "履歴の自分側種族が対象版のカタログにありません",
    ],
    [new Error("internal-detail"), fallback],
  ];
  for (const [reason, expected] of cases) {
    harness.slots = [];
    harness.cursor = 0;
    harness.effects = [];
    const session = {
      loadCatalog: vi.fn(async () => ({
        status: "fresh" as const,
        schemaVersion: 1 as const,
        dataVersion: "old",
        sha256: "0".repeat(64),
        master,
      })),
    } as unknown as SyncSession;
    const element = () => {
      harness.cursor = 0;
      return FreeCalculation({
        session,
        embedded: true,
        heading: "当時版（old）",
        version: "old",
        initialDraft: () => {
          throw reason;
        },
      });
    };
    element();
    const cleanup = harness.effect?.();
    await vi.waitFor(() =>
      expect(renderToStaticMarkup(element())).toContain(expected),
    );
    if (expected !== reason.message)
      expect(renderToStaticMarkup(element())).not.toContain(reason.message);
    cleanup?.();
  }
});

it("履歴比較の最新版は取得結果が古い保存版なら別版として計算しない", async () => {
  harness.slots = [];
  harness.cursor = 0;
  const master = {
    ...structuredClone(catalogFixture.master),
    dataVersion: "old",
  } as unknown as CatalogMaster;
  const loadCatalog = vi.fn(async () => ({
    status: "stale" as const,
    schemaVersion: 1 as const,
    dataVersion: "old",
    sha256: "0".repeat(64),
    master,
  }));
  const initialDraft = vi.fn();
  const session = {
    loadCatalog,
  } as unknown as SyncSession;
  const element = () => {
    harness.cursor = 0;
    return FreeCalculation({
      session,
      embedded: true,
      heading: "最新版",
      version: null,
      initialDraft,
    });
  };
  element();
  const cleanup = harness.effect?.();
  await vi.waitFor(() =>
    expect(renderToStaticMarkup(element())).toContain(
      "最新版の検証済みマスターを取得できません。別の版で代用しません。",
    ),
  );
  expect(loadCatalog).toHaveBeenCalledWith(null);
  expect(initialDraft).not.toHaveBeenCalled();
  expect(renderToStaticMarkup(element())).not.toContain("マスター検証中");
  expect(renderToStaticMarkup(element())).toContain("カタログ取得を再試行");
  cleanup?.();
});

it("履歴比較は再描画・再表示・再取得失敗でも選択した比較対象を保持する", async () => {
  harness.slots = [];
  const page = Object.assign(new EventTarget(), { hidden: false });
  vi.stubGlobal("document", page);
  const battle = {
    schemaVersion: 1,
    kind: "battle",
    id: crypto.randomUUID(),
    revision: 1,
    startedAt: "2026-12-06T00:00:00.000Z",
    status: "finished",
    versions: {
      rulesetId: "synthetic",
      dataVersion: "old",
      engineVersion: "m02-v2",
    },
    partyId: crypto.randomUUID(),
    partyRevision: 0,
    own: [null, null, null, null, null, null],
    opponent: [null, null, null, null, null, null],
    latest: null,
    result: {
      outcome: "win",
      reason: "",
      tags: [],
      memo: "",
      finishedAt: "2026-12-06T01:00:00.000Z",
    },
  };
  const rows = [battle];
  const refreshedStartedAt = "2026-12-07T00:00:00.000Z";
  let finishRefresh!: (value: typeof rows) => void;
  const refreshed = new Promise<typeof rows>((resolve) => {
    finishRefresh = resolve;
  });
  const searchHistory = vi
    .fn()
    .mockResolvedValueOnce(rows)
    .mockReturnValueOnce(refreshed)
    .mockRejectedValueOnce(new Error("offline"));
  const session = {
    generation: 0,
    searchHistory,
  } as unknown as SyncSession;
  const view = (visible = true) => {
    harness.cursor = 0;
    return BattleHistory({ session, visible });
  };
  view();
  const cleanupVisible = harness.effect?.() as () => void;
  await vi.waitFor(() =>
    expect(
      descendants(view()).some(
        (node) =>
          (node.props as { children?: unknown }).children ===
          "当時版と最新版を比較",
      ),
    ).toBe(true),
  );
  const open = descendants(view()).find(
    (node) =>
      (node.props as { children?: unknown }).children ===
      "当時版と最新版を比較",
  ) as ReactElement<{ onClick: () => void }>;
  open.props.onClick();
  view();
  const comparison = descendants(view()).find(
    (node) => node.type === HistoryCalculation,
  ) as ReactElement<{ battle: unknown }> | undefined;
  expect(comparison?.props.battle).toBe(battle);

  view(false);
  const hiddenEffect = harness.effect as () => () => void;
  cleanupVisible();
  const cleanupHidden = hiddenEffect();
  expect(searchHistory.mock.lastCall?.[1].aborted).toBe(true);
  expect(searchHistory).toHaveBeenCalledTimes(1);

  view(true);
  const restoredEffect = harness.effect as () => () => void;
  cleanupHidden();
  const cleanupRestored = restoredEffect();
  finishRefresh([{ ...battle, startedAt: refreshedStartedAt }]);
  await refreshed;
  expect(
    descendants(view(true)).some((node) => {
      const children = (node.props as { children?: unknown }).children;
      return Array.isArray(children) && children.includes(refreshedStartedAt);
    }),
  ).toBe(true);
  const retained = descendants(view(true)).find(
    (node) => node.type === HistoryCalculation,
  ) as ReactElement<{ battle: unknown }> | undefined;
  expect(retained?.props.battle).toBe(battle);
  expect(searchHistory).toHaveBeenCalledTimes(2);
  cleanupRestored();

  view(false);
  const hiddenAgain = harness.effect as () => () => void;
  const cleanupHiddenAgain = hiddenAgain();
  view(true);
  const restoredAgain = harness.effect as () => () => void;
  cleanupHiddenAgain();
  const cleanupRestoredAgain = restoredAgain();
  await vi.waitFor(() =>
    expect(renderToStaticMarkup(view(true))).toContain("取得できません"),
  );
  const retainedAfterFailure = descendants(view(true)).find(
    (node) => node.type === HistoryCalculation,
  ) as ReactElement<{ battle: unknown }> | undefined;
  expect(retainedAfterFailure?.props.battle).toBe(battle);
  expect(searchHistory).toHaveBeenCalledTimes(3);
  cleanupRestoredAgain();
});

it("履歴比較は別の履歴へ切り替えると履歴IDで作り直す", async () => {
  harness.slots = [];
  harness.effects = [];
  const page = Object.assign(new EventTarget(), { hidden: false });
  vi.stubGlobal("document", page);
  const rows = ["first", "second"].map((id) => ({
    id,
    startedAt: "2026-12-06T00:00:00.000Z",
    versions: { rulesetId: "synthetic" },
    own: [null],
    opponent: [{ speciesId: "alpha" }],
    result: { outcome: "win", tags: [], memo: "" },
  }));
  const session = {
    generation: 0,
    searchHistory: vi.fn().mockResolvedValue(rows),
  } as unknown as SyncSession;
  const view = () => {
    harness.cursor = 0;
    return BattleHistory({ session, visible: true });
  };
  view();
  const cleanup = harness.effect?.() as () => void;
  const compareButtons = () =>
    descendants(view()).filter(
      (node) =>
        node.type === "button" &&
        (node.props as { children?: unknown }).children ===
          "当時版と最新版を比較",
    ) as ReactElement<{ onClick: () => void }>[];
  await vi.waitFor(() => expect(compareButtons()).toHaveLength(2));
  const [first, second] = compareButtons();
  if (!first || !second) throw new Error("Missing comparison buttons");
  first.props.onClick();
  view();
  expect(
    descendants(view()).find((node) => node.type === HistoryCalculation)?.key,
  ).toBe("first");
  second.props.onClick();
  view();
  expect(
    descendants(view()).find((node) => node.type === HistoryCalculation)?.key,
  ).toBe("second");
  cleanup();
});

it("履歴比較は2つの仮想下書きの未保存状態をまとめ、対象変更と終了で解除する", () => {
  harness.slots = [];
  harness.cursor = 0;
  harness.effects = [];
  const onUnsaved = vi.fn();
  const onClose = vi.fn();
  const battle = historyAnalysisBattles()[0];
  if (!battle) throw new Error("Missing history battle");
  const session = { generation: 0, owner: "alice" } as unknown as SyncSession;
  const view = () => {
    harness.cursor = 0;
    return HistoryCalculation({ session, battle, onClose, onUnsaved });
  };
  const calculations = (tree: unknown) =>
    descendants(tree).filter(
      (child) => child.type === FreeCalculation,
    ) as ReactElement<{ onUnsaved?: (value: boolean) => void }>[];
  let children = calculations(view());
  expect(children).toHaveLength(2);
  children[0]?.props.onUnsaved?.(true);
  expect(onUnsaved).toHaveBeenLastCalledWith(true);
  children[1]?.props.onUnsaved?.(true);
  children[0]?.props.onUnsaved?.(false);
  expect(onUnsaved).toHaveBeenLastCalledWith(true);
  children[1]?.props.onUnsaved?.(false);
  expect(onUnsaved).toHaveBeenLastCalledWith(false);
  children = calculations(view());
  children[0]?.props.onUnsaved?.(true);
  children[1]?.props.onUnsaved?.(true);
  onUnsaved.mockClear();
  const ownSelect = descendants(view()).find(
    (child) =>
      child.type === "select" &&
      (child.props as { "aria-label"?: string })["aria-label"] ===
        "履歴の自分の個体",
  ) as ReactElement<{
    value: string;
    onChange: (event: { target: { value: string } }) => void;
  }>;
  const nextOwn = descendants(ownSelect).find(
    (child) =>
      child.type === "option" &&
      (child.props as { value?: string }).value !== ownSelect.props.value,
  ) as ReactElement<{ value: string }>;
  ownSelect.props.onChange({ target: { value: nextOwn.props.value } });
  expect(onUnsaved).toHaveBeenLastCalledWith(false);
  children = calculations(view());
  children[0]?.props.onUnsaved?.(true);
  children[1]?.props.onUnsaved?.(true);
  onUnsaved.mockClear();
  const close = descendants(view()).find(
    (child) =>
      child.type === "button" &&
      (child.props as { children?: unknown }).children === "比較を閉じる",
  ) as ReactElement<{ onClick?: () => void }>;
  close.props.onClick?.();
  expect(onUnsaved).toHaveBeenLastCalledWith(false);
  expect(onClose).toHaveBeenCalledOnce();
});

it("復元が送信待ちの間は競合と区別し、確定後の再取得で成功を表示する", async () => {
  const { session, row, view, openTrash } = historyFixture();
  const {
    searchHistory,
    listTrashHistory,
    listLocalCollection,
    restoreCollection,
  } = session;
  listTrashHistory.mockResolvedValueOnce([row]).mockResolvedValueOnce([]);
  searchHistory.mockResolvedValue([row]);
  listLocalCollection
    .mockResolvedValueOnce([
      { resourceId: String(row.id), status: "pending", payload: row },
    ])
    .mockResolvedValue([
      { resourceId: String(row.id), status: "synced", payload: row },
    ]);
  const cleanup = openTrash();
  await vi.waitFor(() =>
    expect(renderToStaticMarkup(view())).toContain("元に戻す"),
  );
  buttonByText(view(), "元に戻す")?.props.onClick?.();
  await vi.waitFor(() =>
    expect(renderToStaticMarkup(view())).toContain("復元の送信待ちです。"),
  );
  const pending = renderToStaticMarkup(view());
  expect(pending).not.toContain("競合したため");
  await vi.waitFor(
    () =>
      expect(renderToStaticMarkup(view())).toContain(
        "対戦履歴を元に戻しました。",
      ),
    { timeout: 3000 },
  );
  expect(restoreCollection).toHaveBeenCalledWith(
    String(row.id),
    "battle",
    row.revision,
  );
  expect(listLocalCollection).toHaveBeenCalledTimes(2);
  expect(listTrashHistory).toHaveBeenCalledTimes(2);
  expect(searchHistory).toHaveBeenCalledWith({});
  cleanup();
});

it("送信待ちの監視中にローカル状態を一度読み取れなくても、待機を維持して同期後に成功する", async () => {
  const { session, row, view, openTrash } = historyFixture();
  const { searchHistory, listTrashHistory, listLocalCollection } = session;
  listTrashHistory.mockResolvedValueOnce([row]).mockResolvedValueOnce([]);
  searchHistory.mockResolvedValue([row]);
  listLocalCollection
    .mockResolvedValueOnce([
      { resourceId: String(row.id), status: "pending", payload: row },
    ])
    .mockRejectedValueOnce(new Error("local unavailable"))
    .mockResolvedValueOnce([
      { resourceId: String(row.id), status: "synced", payload: row },
    ]);
  const cleanup = openTrash();
  await vi.waitFor(() =>
    expect(renderToStaticMarkup(view())).toContain("元に戻す"),
  );
  buttonByText(view(), "元に戻す")?.props.onClick?.();
  await vi.waitFor(() =>
    expect(renderToStaticMarkup(view())).toContain("復元の送信待ちです。"),
  );
  await vi.waitFor(
    () =>
      expect(renderToStaticMarkup(view())).toContain(
        "対戦履歴を元に戻しました。",
      ),
    { timeout: 3500 },
  );
  expect(renderToStaticMarkup(view())).not.toContain(
    "対戦履歴を復元できませんでした。",
  );
  expect(listLocalCollection).toHaveBeenCalledTimes(3);
  cleanup();
});

it("復元要求の保存後に初回ローカル読取だけが失敗しても、送信待ちを維持して同期後に成功する", async () => {
  const { session, row, view, openTrash, pendingRestore } = historyFixture();
  const { searchHistory, listTrashHistory, listLocalCollection } = session;
  listTrashHistory.mockResolvedValueOnce([row]).mockResolvedValue([]);
  searchHistory.mockResolvedValue([row]);
  listLocalCollection
    .mockRejectedValueOnce(new Error("local unavailable"))
    .mockResolvedValueOnce([
      { resourceId: String(row.id), status: "pending", payload: row },
    ])
    .mockResolvedValue([
      { resourceId: String(row.id), status: "synced", payload: row },
    ]);
  const cleanup = openTrash();
  await vi.waitFor(() =>
    expect(renderToStaticMarkup(view())).toContain("元に戻す"),
  );
  buttonByText(view(), "元に戻す")?.props.onClick?.();
  await vi.waitFor(() =>
    expect(renderToStaticMarkup(view())).toContain("復元の送信待ちです。"),
  );
  expect(renderToStaticMarkup(view())).not.toContain(
    "対戦履歴を復元できませんでした。",
  );
  await vi.waitFor(
    () =>
      expect(renderToStaticMarkup(view())).toContain(
        "対戦履歴を元に戻しました。",
      ),
    { timeout: 3500 },
  );
  expect(listLocalCollection).toHaveBeenCalledTimes(3);
  expect(pendingRestore.current).toBeNull();
  cleanup();
});

it("送信待ちの復元が競合してもクラウドが通常状態なら競合を解消して成功する", async () => {
  const { session, row, view, openTrash } = historyFixture();
  const { searchHistory, listTrashHistory, listLocalCollection } = session;
  listTrashHistory.mockResolvedValueOnce([row]).mockResolvedValueOnce([]);
  searchHistory.mockResolvedValue([row]);
  listLocalCollection
    .mockResolvedValueOnce([
      { resourceId: String(row.id), status: "pending", payload: row },
    ])
    .mockResolvedValue([
      { resourceId: String(row.id), status: "conflict", payload: row },
    ]);
  const cleanup = openTrash();
  await vi.waitFor(() =>
    expect(renderToStaticMarkup(view())).toContain("元に戻す"),
  );
  buttonByText(view(), "元に戻す")?.props.onClick?.();
  await vi.waitFor(
    () =>
      expect(renderToStaticMarkup(view())).toContain(
        "対戦履歴を元に戻しました。",
      ),
    { timeout: 3000 },
  );
  expect(session.reconcileRestoreConflict).toHaveBeenCalledWith(
    String(row.id),
    "battle",
  );
  expect(renderToStaticMarkup(view())).not.toContain("競合したため");
  cleanup();
});

it("送信待ちの復元で初回再照合が失敗しても対象を保持して状態を再確認できる", async () => {
  const { session, row, view, openTrash } = historyFixture();
  const { searchHistory, listTrashHistory, listLocalCollection } = session;
  listTrashHistory.mockResolvedValueOnce([row]).mockResolvedValue([]);
  searchHistory.mockResolvedValue([row]);
  listLocalCollection
    .mockResolvedValueOnce([
      { resourceId: String(row.id), status: "pending", payload: row },
    ])
    .mockResolvedValue([
      { resourceId: String(row.id), status: "conflict", payload: row },
    ]);
  session.reconcileRestoreConflict.mockRejectedValue(
    new Error("state unavailable"),
  );
  const cleanup = openTrash();
  await vi.waitFor(() =>
    expect(renderToStaticMarkup(view())).toContain("元に戻す"),
  );
  buttonByText(view(), "元に戻す")?.props.onClick?.();
  await vi.waitFor(
    () =>
      expect(renderToStaticMarkup(view())).toContain(
        "復元状態を確認できませんでした。",
      ),
    { timeout: 3000 },
  );
  const failed = renderToStaticMarkup(view());
  expect(failed).toContain("本人メモ");
  expect(failed).not.toContain("競合したため");
  expect(buttonByText(view(), "状態を再確認")).toBeDefined();
  expect(buttonByText(view(), "元に戻す")?.props.disabled).toBe(true);
  expect(session.reconcileRestoreConflict).toHaveBeenCalledOnce();
  expect(listLocalCollection).toHaveBeenCalledTimes(2);
  expect(listTrashHistory).toHaveBeenCalledTimes(2);
  expect(searchHistory).toHaveBeenCalledWith({});
  cleanup();
});

it("即時復元で再照合の状態取得が失敗しゴミ箱に対象が残れば状態再確認を保持する", async () => {
  const { session, row, view, openTrash } = historyFixture();
  const { searchHistory, listTrashHistory, listLocalCollection } = session;
  const conflict = new Error("lease conflict");
  conflict.name = "CollectionConflictError";
  session.restoreCollection.mockRejectedValue(conflict);
  listLocalCollection.mockResolvedValue([
    { resourceId: String(row.id), status: "conflict", payload: row },
  ]);
  session.reconcileRestoreConflict.mockRejectedValueOnce(
    new Error("state unavailable"),
  );
  listTrashHistory.mockResolvedValueOnce([row]).mockResolvedValue([row]);
  searchHistory.mockResolvedValue([]);
  const cleanup = openTrash();
  await vi.waitFor(() =>
    expect(renderToStaticMarkup(view())).toContain("元に戻す"),
  );
  buttonByText(view(), "元に戻す")?.props.onClick?.();
  await vi.waitFor(() =>
    expect(renderToStaticMarkup(view())).toContain(
      "復元状態を確認できませんでした。",
    ),
  );
  const failed = renderToStaticMarkup(view());
  expect(failed).toContain("本人メモ");
  expect(failed).not.toContain("競合したため");
  expect(buttonByText(view(), "状態を再確認")).toBeDefined();
  expect(session.reconcileRestoreConflict).toHaveBeenCalledOnce();
  cleanup();
});

it.each([
  "initial",
  "watch",
] as const)("409後の状態APIと一覧取得が%s経路で失敗しても対象を保持し、再確認から再削除できる", async (phase) => {
  const { session, row, view, openTrash } = historyFixture();
  const {
    searchHistory,
    listTrashHistory,
    listLocalCollection,
    reconcileRestoreConflict,
  } = session;
  const conflict = new Error("lease conflict");
  conflict.name = "CollectionConflictError";
  const request = deferred<void>();
  if (phase === "initial")
    session.restoreCollection.mockRejectedValue(conflict);
  else session.restoreCollection.mockReturnValue(request.promise);
  if (phase === "initial") {
    listLocalCollection.mockResolvedValue([
      { resourceId: String(row.id), status: "conflict", payload: row },
    ]);
  } else {
    listLocalCollection
      .mockResolvedValueOnce([
        { resourceId: String(row.id), status: "pending", payload: row },
      ])
      .mockResolvedValue([
        { resourceId: String(row.id), status: "conflict", payload: row },
      ]);
  }
  reconcileRestoreConflict
    .mockRejectedValueOnce(new Error("state unavailable"))
    .mockResolvedValue(row);
  let online = false;
  searchHistory.mockImplementation(async () => {
    if (!online) throw new Error("offline");
    return [row];
  });
  listTrashHistory.mockResolvedValueOnce([row]).mockImplementation(async () => {
    if (!online) throw new Error("offline");
    return [];
  });

  const cleanup = openTrash();
  await vi.waitFor(() =>
    expect(renderToStaticMarkup(view())).toContain("元に戻す"),
  );
  buttonByText(view(), "元に戻す")?.props.onClick?.();
  let cleanupShown: (() => void) | undefined;
  if (phase === "watch") {
    await vi.waitFor(() =>
      expect(session.restoreCollection).toHaveBeenCalledOnce(),
    );
    view(false);
    cleanup();
    const cleanupHidden = (harness.effect as () => () => void)();
    request.reject(conflict);
    await new Promise(setImmediate);
    view(true);
    cleanupHidden();
    cleanupShown = (harness.effect as () => () => void)();
  }
  await vi.waitFor(
    () =>
      expect(renderToStaticMarkup(view())).toContain(
        "復元状態を確認できませんでした。",
      ),
    { timeout: phase === "watch" ? 4500 : 2000 },
  );
  const held = renderToStaticMarkup(view());
  if (phase === "initial") expect(held).toContain("本人メモ");
  expect(held).not.toContain("競合したため");
  expect(buttonByText(view(), "状態を再確認")).toBeDefined();
  expect(searchHistory).toHaveBeenCalled();
  expect(listTrashHistory.mock.calls.length).toBeGreaterThanOrEqual(2);

  online = true;
  buttonByText(view(), "状態を再確認")?.props.onClick?.();
  await vi.waitFor(
    () =>
      expect(renderToStaticMarkup(view())).toContain(
        "対戦履歴を元に戻しました。",
      ),
    { timeout: 3500 },
  );
  expect(reconcileRestoreConflict.mock.calls.length).toBeGreaterThanOrEqual(2);
  expect(session.restoreCollection).toHaveBeenCalledOnce();

  buttonByText(view(), "ゴミ箱へ移動")?.props.onClick?.();
  view();
  buttonByText(view(), "移動する")?.props.onClick?.();
  await vi.waitFor(() =>
    expect(session.trashCollection).toHaveBeenCalledOnce(),
  );
  (cleanupShown ?? cleanup)();
});

it("409後の状態取得失敗で対象を保持し、再確認から競合解消して再削除できる", async () => {
  const { session, row, view, openTrash } = historyFixture();
  const { searchHistory, listTrashHistory, reconcileRestoreConflict } = session;
  const conflict = new Error("lease conflict");
  conflict.name = "CollectionConflictError";
  session.restoreCollection.mockRejectedValue(conflict);
  listTrashHistory.mockResolvedValueOnce([row]).mockResolvedValue([]);
  searchHistory.mockResolvedValue([row]);
  reconcileRestoreConflict
    .mockRejectedValueOnce(new Error("state unavailable"))
    .mockResolvedValueOnce(row);

  const cleanup = openTrash();
  await vi.waitFor(() =>
    expect(renderToStaticMarkup(view())).toContain("元に戻す"),
  );
  buttonByText(view(), "元に戻す")?.props.onClick?.();
  await vi.waitFor(() =>
    expect(renderToStaticMarkup(view())).toContain(
      "復元状態を確認できませんでした。",
    ),
  );
  expect(buttonByText(view(), "状態を再確認")).toBeDefined();

  cleanup();
  buttonByText(view(), "履歴一覧へ戻る")?.props.onClick?.();
  view();
  buttonByText(view(), "ゴミ箱の履歴を表示")?.props.onClick?.();
  view();
  const reopened = harness.effect?.() as () => void;
  await vi.waitFor(() =>
    expect(renderToStaticMarkup(view())).toContain(
      "ゴミ箱に対戦履歴はありません。",
    ),
  );
  expect(renderToStaticMarkup(view())).toContain(
    "復元状態を確認できませんでした。",
  );

  buttonByText(view(), "状態を再確認")?.props.onClick?.();
  await vi.waitFor(
    () =>
      expect(renderToStaticMarkup(view())).toContain(
        "対戦履歴を元に戻しました。",
      ),
    { timeout: 3500 },
  );
  expect(session.restoreCollection).toHaveBeenCalledOnce();
  expect(reconcileRestoreConflict).toHaveBeenCalledTimes(2);

  buttonByText(view(), "ゴミ箱へ移動")?.props.onClick?.();
  view();
  buttonByText(view(), "移動する")?.props.onClick?.();
  await vi.waitFor(() =>
    expect(session.trashCollection).toHaveBeenCalledOnce(),
  );
  reopened();
});

it.each([
  "trash",
  "live",
] as const)("非表示中の送信前失敗から再表示後に読取が失敗しても送信済みと表示しない（%s）", async (remote) => {
  const { session, row, view, openTrash } = historyFixture();
  const request = deferred<void>();
  session.restoreCollection.mockReturnValue(request.promise);
  session.listTrashHistory
    .mockResolvedValueOnce([row])
    .mockResolvedValue(remote === "live" ? [] : [row]);
  session.searchHistory.mockResolvedValue(remote === "live" ? [row] : []);
  session.listLocalCollection
    .mockRejectedValueOnce(new Error("local unavailable"))
    .mockRejectedValueOnce(new Error("local unavailable"))
    .mockResolvedValue([
      { resourceId: String(row.id), status: "trashed", payload: row },
    ]);
  const cleanup = openTrash();
  await vi.waitFor(() =>
    expect(renderToStaticMarkup(view())).toContain("元に戻す"),
  );
  buttonByText(view(), "元に戻す")?.props.onClick?.();
  await vi.waitFor(() =>
    expect(session.restoreCollection).toHaveBeenCalledOnce(),
  );

  view(false);
  const hiddenEffect = harness.effect as () => () => void;
  cleanup();
  const cleanupHidden = hiddenEffect();
  request.reject(new Error("lease unavailable"));
  await new Promise(setImmediate);

  view(true);
  const shownEffect = harness.effect as () => () => void;
  cleanupHidden();
  const cleanupShown = shownEffect();
  await vi.waitFor(
    () =>
      expect(renderToStaticMarkup(view())).toContain(
        "復元状態を確認できませんでした。",
      ),
    { timeout: 3500 },
  );
  const checked = renderToStaticMarkup(view());
  expect(checked).toContain("状態を再確認");
  expect(checked).not.toContain("送信済みの要求は保持しています。");
  expect(session.listLocalCollection).toHaveBeenCalledTimes(2);
  expect(session.restoreCollection).toHaveBeenCalledOnce();

  buttonByText(view(), "状態を再確認")?.props.onClick?.();
  if (remote === "live") {
    await vi.waitFor(
      () =>
        expect(renderToStaticMarkup(view())).toContain(
          "対戦履歴を元に戻しました。",
        ),
      { timeout: 2500 },
    );
    expect(session.reconcileRestoreConflict).toHaveBeenCalledOnce();
  } else {
    await vi.waitFor(
      () =>
        expect(renderToStaticMarkup(view())).toContain(
          "対戦履歴を復元できませんでした。",
        ),
      { timeout: 2500 },
    );
    expect(session.reconcileRestoreConflict).not.toHaveBeenCalled();
  }
  const retried = renderToStaticMarkup(view());
  expect(retried).toContain("本人メモ");
  expect(retried).not.toContain("競合したため");
  expect(session.restoreCollection).toHaveBeenCalledOnce();
  expect(session.listLocalCollection).toHaveBeenCalledTimes(3);
  cleanupShown();
});

it("復元の送信前失敗と状態確認失敗は一覧取得に成功しても競合と表示しない", async () => {
  for (const mode of ["request", "state", "busy"] as const) {
    const { session, row, view, openTrash } = historyFixture();
    const {
      searchHistory,
      listTrashHistory,
      listLocalCollection,
      restoreCollection,
      reconcileRestoreConflict,
    } = session;
    listTrashHistory.mockResolvedValueOnce([row]).mockResolvedValue([row]);
    searchHistory.mockResolvedValue([]);
    if (mode === "request") {
      restoreCollection.mockRejectedValue(new Error("lease unavailable"));
    } else if (mode === "busy") {
      restoreCollection.mockRejectedValue(new Error("edit in progress"));
      listLocalCollection.mockResolvedValue([
        { resourceId: String(row.id), status: "pending", payload: row },
      ]);
    } else {
      listLocalCollection.mockResolvedValue([
        { resourceId: String(row.id), status: "conflict", payload: row },
      ]);
      reconcileRestoreConflict.mockRejectedValue(
        new Error("state unavailable"),
      );
    }
    const cleanup = openTrash();
    await vi.waitFor(() =>
      expect(renderToStaticMarkup(view())).toContain("元に戻す"),
    );
    buttonByText(view(), "元に戻す")?.props.onClick?.();
    await vi.waitFor(() =>
      expect(renderToStaticMarkup(view())).toContain(
        mode === "state"
          ? "復元状態を確認できませんでした。"
          : "対戦履歴を復元できませんでした。",
      ),
    );
    const failed = renderToStaticMarkup(view());
    expect(failed).toContain("本人メモ");
    expect(failed).not.toContain("競合したため");
    expect(reconcileRestoreConflict).toHaveBeenCalledTimes(
      mode === "state" ? 1 : 0,
    );
    cleanup();
  }
});

it("復元結果の二つの一覧取得間に別端末が復元しても再取得で成功する", async () => {
  const { session, row, view, openTrash } = historyFixture();
  const latest = structuredClone(row);
  latest.revision++;
  if (latest.result) latest.result.memo = "他端末の最新メモ";
  let historyReads = 0;
  session.searchHistory.mockImplementation(async () =>
    ++historyReads === 1 ? [] : [latest],
  );
  session.listTrashHistory
    .mockResolvedValueOnce([row])
    .mockResolvedValueOnce([]);
  session.reconcileRestoreConflict.mockResolvedValue(latest);
  const cleanup = openTrash();
  await vi.waitFor(() =>
    expect(renderToStaticMarkup(view())).toContain("元に戻す"),
  );
  buttonByText(view(), "元に戻す")?.props.onClick?.();
  await vi.waitFor(() =>
    expect(renderToStaticMarkup(view())).toContain(
      "対戦履歴を元に戻しました。",
    ),
  );
  expect(historyReads).toBe(2);
  expect(session.reconcileRestoreConflict).toHaveBeenCalledWith(
    String(row.id),
    "battle",
  );
  expect(renderToStaticMarkup(view())).toContain("他端末の最新メモ");
  cleanup();
});

it("復元結果の追加取得に失敗したら元の一覧を保持する", async () => {
  const { session, row, view, openTrash } = historyFixture();
  session.listTrashHistory
    .mockResolvedValueOnce([row])
    .mockResolvedValueOnce([]);
  session.searchHistory
    .mockResolvedValueOnce([])
    .mockRejectedValueOnce(new Error("offline"));
  const cleanup = openTrash();
  await vi.waitFor(() =>
    expect(renderToStaticMarkup(view())).toContain("元に戻す"),
  );
  buttonByText(view(), "元に戻す")?.props.onClick?.();
  await vi.waitFor(() =>
    expect(renderToStaticMarkup(view())).toContain(
      "復元後の一覧を取得できませんでした。",
    ),
  );
  const failed = renderToStaticMarkup(view());
  expect(failed).toContain("本人メモ");
  expect(buttonByText(view(), "元に戻す")?.props.disabled).toBe(false);
  expect(session.searchHistory).toHaveBeenCalledTimes(2);
  cleanup();
});

it("blockedの復元要求はゴミ箱に対象が残る場合、初回と再送監視の両方で失敗にする", async () => {
  for (const phase of ["initial", "watch"] as const) {
    const { session, row, view, openTrash } = historyFixture();
    const { listLocalCollection, reconcileRestoreConflict } = session;
    session.listTrashHistory.mockResolvedValue([row]);
    session.searchHistory.mockResolvedValue([]);
    reconcileRestoreConflict.mockResolvedValue(false);
    if (phase === "initial") {
      listLocalCollection.mockResolvedValue([
        { resourceId: String(row.id), status: "blocked", payload: row },
      ]);
    } else {
      listLocalCollection
        .mockResolvedValueOnce([
          { resourceId: String(row.id), status: "pending", payload: row },
        ])
        .mockResolvedValue([
          { resourceId: String(row.id), status: "blocked", payload: row },
        ]);
    }
    const cleanup = openTrash();
    await vi.waitFor(() =>
      expect(renderToStaticMarkup(view())).toContain("元に戻す"),
    );
    buttonByText(view(), "元に戻す")?.props.onClick?.();
    await vi.waitFor(
      () =>
        expect(renderToStaticMarkup(view())).toContain(
          "対戦履歴を復元できませんでした。",
        ),
      { timeout: phase === "watch" ? 2500 : 1000 },
    );
    const failed = renderToStaticMarkup(view());
    expect(failed).not.toContain("競合したため");
    expect(failed).toContain("本人メモ");
    expect(reconcileRestoreConflict).toHaveBeenCalledWith(
      String(row.id),
      "battle",
    );
    expect(session.restoreCollection).toHaveBeenCalledOnce();
    cleanup();
  }
});

it("再送監視のblockedが別端末の復元を確認できたら失敗にせず成功にする", async () => {
  const { session, row, view, openTrash } = historyFixture();
  const { listLocalCollection, reconcileRestoreConflict } = session;
  session.listTrashHistory.mockResolvedValueOnce([row]).mockResolvedValue([]);
  session.searchHistory.mockResolvedValue([row]);
  reconcileRestoreConflict.mockResolvedValue(row);
  listLocalCollection
    .mockResolvedValueOnce([
      { resourceId: String(row.id), status: "pending", payload: row },
    ])
    .mockResolvedValue([
      { resourceId: String(row.id), status: "blocked", payload: row },
    ]);
  const cleanup = openTrash();
  await vi.waitFor(() =>
    expect(renderToStaticMarkup(view())).toContain("元に戻す"),
  );
  buttonByText(view(), "元に戻す")?.props.onClick?.();
  await vi.waitFor(
    () =>
      expect(renderToStaticMarkup(view())).toContain(
        "対戦履歴を元に戻しました。",
      ),
    { timeout: 3000 },
  );
  const restored = renderToStaticMarkup(view());
  expect(restored).toContain("本人メモ");
  expect(restored).not.toContain("対戦履歴を復元できませんでした。");
  expect(restored).not.toContain("競合したため");
  expect(reconcileRestoreConflict).toHaveBeenCalledWith(
    String(row.id),
    "battle",
  );
  expect(session.restoreCollection).toHaveBeenCalledOnce();
  cleanup();
});

it.each([
  "before",
  "after",
] as const)("編集権取得409の応答%sに画面を非表示にしても、再表示後に照合して成功する", async (phase) => {
  const { session, row, view, openTrash } = historyFixture();
  const request = deferred<void>();
  session.restoreCollection.mockReturnValue(request.promise);
  session.listTrashHistory.mockResolvedValueOnce([row]).mockResolvedValue([]);
  session.searchHistory.mockResolvedValue([row]);
  session.listLocalCollection.mockResolvedValue([
    { resourceId: String(row.id), status: "trashed", payload: row },
  ]);
  const cleanup = openTrash();
  await vi.waitFor(() =>
    expect(renderToStaticMarkup(view())).toContain("元に戻す"),
  );
  buttonByText(view(), "元に戻す")?.props.onClick?.();
  await vi.waitFor(() =>
    expect(session.restoreCollection).toHaveBeenCalledOnce(),
  );

  view(false);
  cleanup();
  const cleanupHidden = (harness.effect as () => () => void)();
  const conflict = new Error("lease conflict");
  conflict.name = "CollectionConflictError";
  const show = () => {
    view(true);
    cleanupHidden();
    return (harness.effect as () => () => void)();
  };
  let cleanupShown: (() => void) | undefined;
  if (phase === "after") {
    request.reject(conflict);
    await new Promise(setImmediate);
    expect(renderToStaticMarkup(view(false))).not.toContain(
      "復元の送信待ちです。",
    );
    cleanupShown = show();
  } else {
    cleanupShown = show();
    request.reject(conflict);
  }
  await vi.waitFor(
    () =>
      expect(renderToStaticMarkup(view())).toContain(
        "対戦履歴を元に戻しました。",
      ),
    { timeout: 2500 },
  );
  expect(session.restoreCollection).toHaveBeenCalledOnce();
  expect(session.reconcileRestoreConflict).toHaveBeenCalledWith(
    String(row.id),
    "battle",
  );
  cleanupShown?.();
});

it.each([
  "initial",
  "watch",
] as const)("復元後のローカル読取が%sから継続失敗したら監視を止め、再確認で再開する", async (phase) => {
  const { session, row, view, openTrash } = historyFixture();
  const { listLocalCollection } = session;
  let localReads = 0;
  listLocalCollection.mockImplementation(async () => {
    localReads++;
    if (phase === "watch" && localReads === 1)
      return [{ resourceId: String(row.id), status: "pending", payload: row }];
    if (localReads <= (phase === "watch" ? 3 : 2))
      throw new Error("local unavailable");
    return [{ resourceId: String(row.id), status: "synced", payload: row }];
  });
  session.listTrashHistory.mockResolvedValueOnce([row]).mockResolvedValue([]);
  session.searchHistory.mockResolvedValue([row]);
  const cleanup = openTrash();
  await vi.waitFor(() =>
    expect(renderToStaticMarkup(view())).toContain("元に戻す"),
  );
  buttonByText(view(), "元に戻す")?.props.onClick?.();
  await vi.waitFor(
    () =>
      expect(renderToStaticMarkup(view())).toContain(
        "復元状態を確認できませんでした。",
      ),
    { timeout: phase === "watch" ? 3000 : 2000 },
  );
  expect(renderToStaticMarkup(view())).not.toContain("復元の送信待ちです。");
  expect(buttonByText(view(), "履歴一覧へ戻る")?.props.disabled).toBe(false);
  const stoppedReads = listLocalCollection.mock.calls.length;
  await new Promise((resolve) => setTimeout(resolve, 1100));
  expect(listLocalCollection).toHaveBeenCalledTimes(stoppedReads);

  buttonByText(view(), "状態を再確認")?.props.onClick?.();
  await vi.waitFor(
    () =>
      expect(renderToStaticMarkup(view())).toContain(
        "対戦履歴を元に戻しました。",
      ),
    { timeout: 2500 },
  );
  expect(session.restoreCollection).toHaveBeenCalledOnce();
  expect(listLocalCollection).toHaveBeenCalledTimes(stoppedReads + 1);
  cleanup();
});

it("送信前409の再確認後に読取が連続失敗しても送信待ちを表示せず再送しない", async () => {
  const { session, row, view, openTrash } = historyFixture();
  const conflict = new Error("lease conflict");
  conflict.name = "CollectionConflictError";
  session.restoreCollection.mockRejectedValue(conflict);
  session.searchHistory.mockResolvedValue([row]);
  session.listTrashHistory.mockResolvedValueOnce([row]).mockResolvedValue([]);
  let localReads = 0;
  session.listLocalCollection.mockImplementation(async () => {
    localReads++;
    if (localReads === 1) return [];
    if (localReads <= 3) throw new Error("local unavailable");
    return [];
  });
  session.reconcileRestoreConflict
    .mockRejectedValueOnce(new Error("state unavailable"))
    .mockResolvedValueOnce(row);

  const cleanup = openTrash();
  await vi.waitFor(() =>
    expect(renderToStaticMarkup(view())).toContain("元に戻す"),
  );
  buttonByText(view(), "元に戻す")?.props.onClick?.();
  await vi.waitFor(
    () =>
      expect(renderToStaticMarkup(view())).toContain(
        "復元状態を確認できませんでした。",
      ),
    { timeout: 3000 },
  );
  buttonByText(view(), "状態を再確認")?.props.onClick?.();
  const firstRetry = renderToStaticMarkup(view());
  expect(firstRetry).not.toContain("復元の送信待ちです。");
  expect(firstRetry).toContain("対戦履歴を元に戻しています。");
  await vi.waitFor(() => expect(localReads).toBe(3), { timeout: 3500 });
  await vi.waitFor(() =>
    expect(renderToStaticMarkup(view())).toContain(
      "復元状態を確認できませんでした。",
    ),
  );

  buttonByText(view(), "状態を再確認")?.props.onClick?.();
  const secondRetry = renderToStaticMarkup(view());
  expect(secondRetry).not.toContain("復元の送信待ちです。");
  expect(secondRetry).toContain("対戦履歴を元に戻しています。");
  await vi.waitFor(
    () =>
      expect(renderToStaticMarkup(view())).toContain(
        "対戦履歴を元に戻しました。",
      ),
    { timeout: 3000 },
  );
  expect(session.restoreCollection).toHaveBeenCalledOnce();
  expect(session.reconcileRestoreConflict).toHaveBeenCalledTimes(2);
  cleanup();
});

it("復元成功後は空の検索条件へ戻し、再取得済みの一覧を重複検索で消さない", async () => {
  for (const mode of ["excluded", "invalid"] as const) {
    const { session, row, view } = historyFixture();
    const { searchHistory, listTrashHistory } = session;
    searchHistory.mockImplementation(async (filter) =>
      filter?.outcome === "loss" ? [] : [row],
    );
    listTrashHistory.mockResolvedValueOnce([row]).mockResolvedValue([]);
    view();
    const cleanupInitial = harness.effect?.() as () => void;
    await vi.waitFor(() =>
      expect(renderToStaticMarkup(view())).toContain("本人メモ"),
    );
    cleanupInitial();
    searchHistory.mockClear();
    vi.stubGlobal(
      "FormData",
      class {
        [Symbol.iterator]() {
          return (
            mode === "invalid" ? [["from", "invalid"]] : [["outcome", "loss"]]
          )[Symbol.iterator]();
        }
      },
    );
    const form = descendants(view()).find(
      (node) => node.type === "form",
    ) as ReactElement<{
      onSubmit: (event: {
        preventDefault: () => void;
        currentTarget: object;
      }) => void;
    }>;
    form.props.onSubmit({ preventDefault: vi.fn(), currentTarget: {} });
    view();
    const cleanupFilter = (harness.effect as () => () => void)();
    cleanupFilter();
    if (mode === "invalid")
      expect(renderToStaticMarkup(view())).toContain(
        "開始日時の形式・時差・範囲と上下限の順序を確認してください。",
      );
    else expect(searchHistory.mock.lastCall?.[0]).toEqual({ outcome: "loss" });
    buttonByText(view(), "ゴミ箱の履歴を表示")?.props.onClick?.();
    view();
    const cleanupTrash = (harness.effect as () => () => void)();
    await vi.waitFor(() =>
      expect(renderToStaticMarkup(view())).toContain("元に戻す"),
    );
    cleanupTrash();
    buttonByText(view(), "元に戻す")?.props.onClick?.();
    await vi.waitFor(() =>
      expect(renderToStaticMarkup(view())).toContain(
        "対戦履歴を元に戻しました。",
      ),
    );
    const searchCount = mode === "invalid" ? 1 : 2;
    expect(searchHistory).toHaveBeenCalledTimes(searchCount);
    expect(searchHistory).toHaveBeenLastCalledWith({});
    const restored = renderToStaticMarkup(view());
    expect(restored).toContain("本人メモ");
    expect(restored).not.toContain("開始日時の形式・時差・範囲");
    const cleanupRestored = (harness.effect as () => () => void)();
    cleanupRestored();
    expect(searchHistory).toHaveBeenCalledTimes(searchCount);
  }
});

function historyRow(tags: string[] = []) {
  const [row] = historyAnalysisBattles();
  if (!row?.result) throw new Error("missing fixture result");
  row.result.memo = "本人メモ";
  row.result.tags = tags;
  return row;
}

function csvDownloadHarness() {
  const url = "blob:battle-history";
  let blob: Blob | undefined;
  const createObjectURL = vi.fn((value: Blob | MediaSource) => {
    blob = value as Blob;
    return url;
  });
  const revokeObjectURL = vi.fn();
  const link = {
    href: "",
    download: "",
    click: vi.fn(),
  };
  const page = Object.assign(new EventTarget(), {
    hidden: false,
    createElement: vi.fn(() => link),
  });
  class MockURL extends URL {
    static createObjectURL = createObjectURL;
    static revokeObjectURL = revokeObjectURL;
  }
  vi.stubGlobal("document", page);
  vi.stubGlobal("URL", MockURL);
  return { blob: () => blob, link, page, revokeObjectURL, url };
}

type HistoryJsonFile = {
  size?: number;
  arrayBuffer: () => Promise<ArrayBuffer>;
};

function historyJsonBytes(content: string) {
  return new TextEncoder().encode(content);
}

function historyJsonInput(tree: unknown) {
  return descendants(tree).find(
    (child) =>
      child.type === "input" &&
      (child.props as { type?: string }).type === "file",
  ) as
    | ReactElement<{
        accept?: string;
        disabled?: boolean;
        onChange?: (event: {
          target: { files: HistoryJsonFile[] };
          currentTarget: { files: HistoryJsonFile[] };
        }) => void;
      }>
    | undefined;
}

function selectHistoryJson(tree: unknown, file: HistoryJsonFile) {
  const input = historyJsonInput(tree);
  if (!input?.props.onChange) throw new Error("Missing history JSON input");
  const files = [file];
  input.props.onChange({
    target: { files },
    currentTarget: { files },
  });
}

function alertMarkup(tree: unknown) {
  return descendants(tree)
    .filter((node) => (node.props as { role?: string }).role === "alert")
    .map((node) => renderToStaticMarkup(node))
    .join("");
}

it("履歴CSVとJSONは絞り込んだ本人の検索結果をBlobにして一時リンクから保存し、Blob URLを解放する", async () => {
  harness.slots = [];
  const download = csvDownloadHarness();
  const fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
  const matching = historyRow(["決勝"]);
  const excluded = historyRow(["別案"]);
  if (!matching.result || !excluded.result) {
    throw new Error("missing history result");
  }
  excluded.result.memo = "除外メモ";
  const searchHistory = vi
    .fn()
    .mockResolvedValueOnce([excluded, matching])
    .mockResolvedValueOnce([matching]);
  const session = { generation: 0, searchHistory } as unknown as SyncSession;
  const view = () => {
    harness.cursor = 0;
    return BattleHistory({ session, visible: true });
  };
  view();
  const cleanupInitial = harness.effect?.() as () => void;
  await vi.waitFor(() =>
    expect(buttonByText(view(), "CSVをダウンロード")).toBeDefined(),
  );
  const criteria = {
    from: matching.startedAt,
    to: matching.startedAt,
    outcome: matching.result.outcome,
    partyId: matching.partyId.toUpperCase(),
    opponent: "bulbasaur",
    rulesetId: matching.versions.rulesetId,
    tag: "決勝",
  };
  vi.stubGlobal(
    "FormData",
    class {
      [Symbol.iterator]() {
        return Object.entries(criteria)[Symbol.iterator]();
      }
    },
  );
  const form = descendants(view()).find(
    (node) => node.type === "form",
  ) as ReactElement<{
    onSubmit: (event: {
      preventDefault: () => void;
      currentTarget: object;
    }) => void;
  }>;
  form.props.onSubmit({ preventDefault: vi.fn(), currentTarget: {} });
  expect(buttonByText(view(), "CSVをダウンロード")).toBeUndefined();
  const runFilteredEffect = harness.effect as () => () => void;
  cleanupInitial();
  const cleanupFiltered = runFilteredEffect();
  await vi.waitFor(() =>
    expect(buttonByText(view(), "CSVをダウンロード")).toBeDefined(),
  );
  expect(searchHistory).toHaveBeenCalledTimes(2);
  expect(searchHistory.mock.lastCall?.[0]).toEqual(criteria);

  download.link.click.mockImplementation(() => {
    expect(download.link.href).toBe(download.url);
    expect(download.link.download).toBe("battle-history.csv");
    expect(download.revokeObjectURL).not.toHaveBeenCalled();
  });
  buttonByText(view(), "CSVをダウンロード")?.props.onClick?.();

  const blob = download.blob();
  if (!blob) throw new Error("CSV Blob was not created");
  expect(blob.type).toBe("text/csv;charset=utf-8");
  expect(await blob.text()).toBe(exportHistoryCsv([matching], criteria));
  expect(await blob.text()).not.toContain("除外メモ");
  expect(download.page.createElement).toHaveBeenCalledWith("a");
  expect(download.link.click).toHaveBeenCalledTimes(1);
  expect(download.revokeObjectURL).toHaveBeenCalledWith(download.url);
  download.link.click.mockClear();
  download.link.click.mockImplementation(() => {
    expect(download.link.href).toBe(download.url);
    expect(download.link.download).toBe("battle-history.json");
    expect(download.revokeObjectURL).toHaveBeenCalledTimes(1);
  });
  buttonByText(view(), "JSONをダウンロード")?.props.onClick?.();

  const jsonBlob = download.blob();
  if (!jsonBlob) throw new Error("JSON Blob was not created");
  expect(jsonBlob.type).toBe("application/json;charset=utf-8");
  expect(await jsonBlob.text()).toBe(exportHistoryJson([matching]));
  expect(await jsonBlob.text()).not.toContain("除外メモ");
  expect(download.page.createElement).toHaveBeenCalledTimes(2);
  expect(download.link.click).toHaveBeenCalledTimes(1);
  expect(download.revokeObjectURL).toHaveBeenCalledTimes(2);
  expect(searchHistory).toHaveBeenCalledTimes(2);
  expect(fetchMock).not.toHaveBeenCalled();
  cleanupFiltered();
});

it("履歴CSVとJSONは空結果でもヘッダーのみのCSVと版付きの空JSONを保存できる", async () => {
  harness.slots = [];
  const download = csvDownloadHarness();
  const searchHistory = vi.fn().mockResolvedValue([]);
  const session = { generation: 0, searchHistory } as unknown as SyncSession;
  const view = () => {
    harness.cursor = 0;
    return BattleHistory({ session, visible: true });
  };
  view();
  const cleanup = harness.effect?.() as () => void;
  await vi.waitFor(() =>
    expect(buttonByText(view(), "CSVをダウンロード")).toBeDefined(),
  );
  buttonByText(view(), "CSVをダウンロード")?.props.onClick?.();
  const blob = download.blob();
  if (!blob) throw new Error("CSV Blob was not created");
  expect(blob.type).toBe("text/csv;charset=utf-8");
  expect(await blob.text()).toBe(exportHistoryCsv([]));
  expect(download.link.click).toHaveBeenCalledTimes(1);
  expect(download.revokeObjectURL).toHaveBeenCalledWith(download.url);
  buttonByText(view(), "JSONをダウンロード")?.props.onClick?.();
  const jsonBlob = download.blob();
  if (!jsonBlob) throw new Error("JSON Blob was not created");
  expect(jsonBlob.type).toBe("application/json;charset=utf-8");
  expect(await jsonBlob.text()).toBe(exportHistoryJson([]));
  expect(download.link.click).toHaveBeenCalledTimes(2);
  expect(download.revokeObjectURL).toHaveBeenCalledTimes(2);
  cleanup();
});

it("履歴検索の取得中と失敗時にはCSV・JSONダウンロード操作を表示しない", async () => {
  harness.slots = [];
  const page = Object.assign(new EventTarget(), { hidden: false });
  vi.stubGlobal("document", page);
  const pending = new Promise<ReturnType<typeof historyRow>[]>(() => {});
  const searchHistory = vi
    .fn()
    .mockReturnValueOnce(pending)
    .mockRejectedValueOnce(new Error("offline"));
  const session = { generation: 0, searchHistory } as unknown as SyncSession;
  const view = () => {
    harness.cursor = 0;
    return BattleHistory({ session, visible: true });
  };
  view();
  const cleanup = harness.effect?.() as () => void;
  expect(buttonByText(view(), "CSVをダウンロード")).toBeUndefined();
  expect(buttonByText(view(), "JSONをダウンロード")).toBeUndefined();
  page.dispatchEvent(new Event("visibilitychange"));
  await vi.waitFor(() =>
    expect(renderToStaticMarkup(view())).toContain("取得できません"),
  );
  expect(buttonByText(view(), "CSVをダウンロード")).toBeUndefined();
  expect(buttonByText(view(), "JSONをダウンロード")).toBeUndefined();
  cleanup();
});

it("履歴JSONの取込プレビューで候補件数を表示し、境界サイズと正当な置換文字を受理し、取消で候補を消去して書込要求を行わない", async () => {
  harness.slots = [];
  const page = Object.assign(new EventTarget(), { hidden: false });
  vi.stubGlobal("document", page);
  const fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
  const rows = historyAnalysisBattles().slice(0, 2);
  const exported = exportHistoryJson(rows);
  const parsed = parseHistoryJson(exported);
  const searchHistory = vi.fn().mockResolvedValue(rows);
  const importHistory = vi.fn();
  const onImportState = vi.fn();
  const session = {
    generation: 0,
    searchHistory,
    importHistory,
  } as unknown as SyncSession;
  const view = () => {
    harness.cursor = 0;
    return BattleHistory({ session, visible: true, onImportState });
  };
  view();
  const cleanup = harness.effect?.() as () => void;
  await vi.waitFor(() =>
    expect(buttonByText(view(), "JSONをダウンロード")).toBeDefined(),
  );
  const input = historyJsonInput(view());
  expect(input).toBeDefined();
  expect(input?.props.accept).toContain(".json");
  const file = {
    size: historyJsonBytes(exported).byteLength,
    arrayBuffer: vi.fn().mockResolvedValue(historyJsonBytes(exported).buffer),
  };
  selectHistoryJson(view(), file);
  await vi.waitFor(() =>
    expect(renderToStaticMarkup(view())).toContain(
      `取込候補: ${parsed.battles.length}件`,
    ),
  );
  expect(file.arrayBuffer).toHaveBeenCalledTimes(1);
  expect(alertMarkup(view())).not.toContain("履歴JSONを読み込めません。");
  expect(buttonByText(view(), "取り込む")).toBeDefined();
  expect(importHistory).not.toHaveBeenCalled();
  expect(hasHistoryCandidate(onImportState)).toBe(true);
  expect(fetchMock).not.toHaveBeenCalled();
  buttonByText(view(), "取消")?.props.onClick?.();
  expect(renderToStaticMarkup(view())).not.toContain("取込候補:");
  expect(buttonByText(view(), "取り込む")).toBeUndefined();
  expect(hasHistoryCandidate(onImportState)).toBe(false);
  expect(importHistory).not.toHaveBeenCalled();
  const emptyJson = exportHistoryJson([]);
  selectHistoryJson(view(), {
    size: historyJsonBytes(emptyJson).byteLength,
    arrayBuffer: vi.fn().mockResolvedValue(historyJsonBytes(emptyJson).buffer),
  });
  await vi.waitFor(() =>
    expect(renderToStaticMarkup(view())).toContain("取込候補: 0件"),
  );
  expect(alertMarkup(view())).not.toContain("履歴JSONを読み込めません。");
  expect(fetchMock).not.toHaveBeenCalled();
  const limitRows = historyAnalysisBattles().slice(0, 1);
  const limitJson = exportHistoryJson(limitRows);
  const paddedLimitJson =
    limitJson +
    " ".repeat(HISTORY_JSON_MAX_BYTES - historyJsonBytes(limitJson).byteLength);
  const limitRead = vi
    .fn()
    .mockResolvedValue(historyJsonBytes(paddedLimitJson).buffer);
  selectHistoryJson(view(), {
    size: HISTORY_JSON_MAX_BYTES,
    arrayBuffer: limitRead,
  });
  await vi.waitFor(() =>
    expect(renderToStaticMarkup(view())).toContain("取込候補: 1件"),
  );
  expect(limitRead).toHaveBeenCalledTimes(1);
  expect(alertMarkup(view())).not.toContain("履歴JSONを読み込めません。");
  const replacementRows = historyAnalysisBattles();
  if (!replacementRows[0]?.result) throw new Error("missing history result");
  replacementRows[0].result.memo = "正当な置換文字\uFFFDを含むメモ";
  const replacementJson = exportHistoryJson(replacementRows);
  selectHistoryJson(view(), {
    size: historyJsonBytes(replacementJson).byteLength,
    arrayBuffer: vi
      .fn()
      .mockResolvedValue(historyJsonBytes(replacementJson).buffer),
  });
  await vi.waitFor(() =>
    expect(renderToStaticMarkup(view())).toContain("取込候補: 3件"),
  );
  expect(alertMarkup(view())).not.toContain("履歴JSONを読み込めません。");
  expect(fetchMock).not.toHaveBeenCalled();
  cleanup();
});

it("履歴JSONのファイル読込み中から更新保護状態を通知し、失敗と取消で解除する", async () => {
  harness.slots = [];
  const page = Object.assign(new EventTarget(), { hidden: false });
  vi.stubGlobal("document", page);
  const onImportState = vi.fn();
  const session = {
    generation: 0,
    searchHistory: vi.fn().mockResolvedValue([]),
  } as unknown as SyncSession;
  const view = () => {
    harness.cursor = 0;
    return BattleHistory({ session, visible: true, onImportState });
  };
  view();
  const cleanup = harness.effect?.() as () => void;
  await vi.waitFor(() =>
    expect(buttonByText(view(), "JSONをダウンロード")).toBeDefined(),
  );

  const failedRead = deferred<ArrayBuffer>();
  selectHistoryJson(view(), { size: 1, arrayBuffer: () => failedRead.promise });
  expect(lastHistoryImportState(onImportState)).toEqual({
    ...emptyHistoryImportState,
    preview: "reading",
  });
  expect(historyJsonInput(view())?.props.disabled).toBe(true);
  expect(buttonByText(view(), "取消")?.props.disabled).toBe(false);
  failedRead.reject(new Error("read failed"));
  await failedRead.promise.catch(() => undefined);
  await vi.waitFor(() =>
    expect(lastHistoryImportState(onImportState)).toMatchObject({
      preview: "unreadable",
      importing: false,
    }),
  );

  const canceledRead = deferred<ArrayBuffer>();
  selectHistoryJson(view(), {
    size: 1,
    arrayBuffer: () => canceledRead.promise,
  });
  buttonByText(view(), "取消")?.props.onClick?.();
  expect(lastHistoryImportState(onImportState)).toEqual(
    emptyHistoryImportState,
  );
  canceledRead.resolve(historyJsonBytes(exportHistoryJson([])).buffer);
  await canceledRead.promise;
  await Promise.resolve();
  expect(lastHistoryImportState(onImportState)).toEqual(
    emptyHistoryImportState,
  );

  const read = deferred<ArrayBuffer>();
  selectHistoryJson(view(), { size: 1, arrayBuffer: () => read.promise });
  expect(lastHistoryImportState(onImportState)).toEqual({
    ...emptyHistoryImportState,
    preview: "reading",
  });
  const valid = exportHistoryJson([]);
  read.resolve(historyJsonBytes(valid).buffer);
  await vi.waitFor(() =>
    expect(renderToStaticMarkup(view())).toContain("取込候補: 0件"),
  );
  expect(lastHistoryImportState(onImportState)).toMatchObject({
    importing: false,
    preview: { count: 0, rawText: valid },
  });
  buttonByText(view(), "取消")?.props.onClick?.();
  expect(lastHistoryImportState(onImportState)).toEqual(
    emptyHistoryImportState,
  );
  cleanup();
});

it("履歴JSONの取込に失敗した場合はエラーだけを表示し、容量超過は専用案内とし、取消でエラーを消去して書込要求を行わない", async () => {
  harness.slots = [];
  const page = Object.assign(new EventTarget(), { hidden: false });
  vi.stubGlobal("document", page);
  const fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
  const searchHistory = vi.fn().mockResolvedValue([]);
  const onImportState = vi.fn();
  const session = { generation: 0, searchHistory } as unknown as SyncSession;
  const view = () => {
    harness.cursor = 0;
    return BattleHistory({ session, visible: true, onImportState });
  };
  view();
  const cleanup = harness.effect?.() as () => void;
  await vi.waitFor(() =>
    expect(buttonByText(view(), "JSONをダウンロード")).toBeDefined(),
  );
  const invalid = JSON.stringify({
    schemaVersion: 2,
    kind: "history-export",
    battles: [],
  });
  selectHistoryJson(view(), {
    size: historyJsonBytes(invalid).byteLength,
    arrayBuffer: vi.fn().mockResolvedValue(historyJsonBytes(invalid).buffer),
  });
  await vi.waitFor(() =>
    expect(alertMarkup(view())).toContain("履歴JSONを読み込めません。"),
  );
  expect(renderToStaticMarkup(view())).not.toContain("取込候補:");
  expect(fetchMock).not.toHaveBeenCalled();
  buttonByText(view(), "取消")?.props.onClick?.();
  expect(alertMarkup(view())).not.toContain("履歴JSONを読み込めません。");
  const tooLarge = vi.fn();
  selectHistoryJson(view(), {
    size: HISTORY_JSON_MAX_BYTES + 1,
    arrayBuffer: tooLarge,
  });
  await vi.waitFor(() =>
    expect(alertMarkup(view())).toContain("履歴JSONが大きすぎます"),
  );
  const tooLargeMarkup = alertMarkup(view());
  expect(tooLargeMarkup).toContain(`${HISTORY_JSON_MAX_BYTES}バイト`);
  expect(tooLargeMarkup).toContain("検索条件を絞って出力し直してください");
  expect(tooLargeMarkup).not.toContain("履歴JSONを読み込めません。");
  expect(tooLarge).not.toHaveBeenCalled();
  expect(renderToStaticMarkup(view())).not.toContain("取込候補:");
  expect(fetchMock).not.toHaveBeenCalled();
  const invalidRows = historyAnalysisBattles().slice(0, 1);
  if (!invalidRows[0]?.result) throw new Error("missing history result");
  invalidRows[0].result.memo = "invalid-utf8";
  const invalidBytes = historyJsonBytes(exportHistoryJson(invalidRows));
  const marker = historyJsonBytes("invalid-utf8");
  const markerOffset = invalidBytes.findIndex((_, index) =>
    marker.every(
      (byte, markerIndex) => invalidBytes[index + markerIndex] === byte,
    ),
  );
  expect(markerOffset).toBeGreaterThanOrEqual(0);
  invalidBytes[markerOffset] = 0xff;
  const invalidRead = vi.fn().mockResolvedValue(invalidBytes.buffer);
  selectHistoryJson(view(), {
    size: invalidBytes.byteLength,
    arrayBuffer: invalidRead,
  });
  await vi.waitFor(() =>
    expect(alertMarkup(view())).toContain("履歴JSONを読み込めません。"),
  );
  expect(alertMarkup(view())).not.toContain("履歴JSONが大きすぎます");
  expect(renderToStaticMarkup(view())).not.toContain("取込候補:");
  expect(invalidRead).toHaveBeenCalledTimes(1);
  expect(fetchMock).not.toHaveBeenCalled();
  const unreadableRead = vi.fn().mockRejectedValue(new Error("read failed"));
  selectHistoryJson(view(), { arrayBuffer: unreadableRead });
  await vi.waitFor(() =>
    expect(alertMarkup(view())).toContain(
      "ファイルの状態を確認して再選択してください",
    ),
  );
  expect(alertMarkup(view())).not.toContain("形式・版・項目を確認してください");
  expect(renderToStaticMarkup(view())).not.toContain("取込候補:");
  expect(unreadableRead).toHaveBeenCalledTimes(1);
  expect(fetchMock).not.toHaveBeenCalled();
  buttonByText(view(), "取消")?.props.onClick?.();
  expect(alertMarkup(view())).not.toContain("履歴JSONファイルを読み込めません");
  const recovered = vi
    .fn()
    .mockResolvedValue(historyJsonBytes(exportHistoryJson([])).buffer);
  selectHistoryJson(view(), { size: 1, arrayBuffer: recovered });
  await vi.waitFor(() =>
    expect(renderToStaticMarkup(view())).toContain("取込候補: 0件"),
  );
  expect(alertMarkup(view())).not.toContain(
    "ファイルの状態を確認して再選択してください",
  );
  expect(fetchMock).not.toHaveBeenCalled();
  expect(hasHistoryCandidate(onImportState)).toBe(true);
  selectHistoryJson(view(), {
    size: historyJsonBytes(invalid).byteLength,
    arrayBuffer: vi.fn().mockResolvedValue(historyJsonBytes(invalid).buffer),
  });
  await vi.waitFor(() =>
    expect(alertMarkup(view())).toContain("履歴JSONを読み込めません。"),
  );
  expect(renderToStaticMarkup(view())).not.toContain("取込候補:");
  expect(buttonByText(view(), "取り込む")).toBeUndefined();
  expect(hasHistoryCandidate(onImportState)).toBe(false);
  cleanup();
});

it("履歴JSONは確認時だけ1回取り込み、実行中は操作を止め、成功後に候補を消して履歴を再取得する", async () => {
  harness.slots = [];
  harness.effects = [];
  const page = Object.assign(new EventTarget(), { hidden: false });
  vi.stubGlobal("document", page);
  const rows = historyAnalysisBattles().slice(0, 2);
  const rawText = `${exportHistoryJson(rows)}\n`;
  const count = parseHistoryJson(rawText).battles.length;
  const pendingImport = deferred<void>();
  const importHistory = vi.fn(() => pendingImport.promise);
  const searchHistory = vi.fn().mockResolvedValue(rows);
  const onImportState = vi.fn();
  const session = {
    generation: 0,
    searchHistory,
    importHistory,
  } as unknown as SyncSession;
  const view = () => {
    harness.cursor = 0;
    return BattleHistory({ session, visible: true, onImportState });
  };
  view();
  const initialCleanup = harness.effect?.() as () => void;
  await vi.waitFor(() =>
    expect(buttonByText(view(), "JSONをダウンロード")).toBeDefined(),
  );
  selectHistoryJson(view(), {
    size: historyJsonBytes(rawText).byteLength,
    arrayBuffer: vi.fn().mockResolvedValue(historyJsonBytes(rawText).buffer),
  });
  await vi.waitFor(() =>
    expect(renderToStaticMarkup(view())).toContain(`取込候補: ${count}件`),
  );
  expect(importHistory).not.toHaveBeenCalled();
  expect(hasHistoryCandidate(onImportState)).toBe(true);
  const importButton = buttonByText(view(), "取り込む");
  importButton?.props.onClick?.();
  importButton?.props.onClick?.();
  await vi.waitFor(() => expect(importHistory).toHaveBeenCalledTimes(1));
  expect(importHistory).toHaveBeenCalledWith(rawText);
  const pending = view();
  expect(buttonByText(pending, "取り込む")?.props.disabled).toBe(true);
  expect(buttonByText(pending, "取消")?.props.disabled).toBe(true);
  expect(historyJsonInput(pending)?.props.disabled).toBe(true);
  pendingImport.resolve();
  await vi.waitFor(() =>
    expect(renderToStaticMarkup(view())).not.toContain("取込候補:"),
  );
  expect(buttonByText(view(), "取り込む")).toBeUndefined();
  expect(hasHistoryCandidate(onImportState)).toBe(false);
  expect(importHistory).toHaveBeenCalledTimes(1);
  expect(searchHistory).toHaveBeenCalledTimes(1);
  initialCleanup();
  const rerun = harness.effect as () => () => void;
  const cleanup = rerun();
  await vi.waitFor(() => expect(searchHistory).toHaveBeenCalledTimes(2));
  cleanup();
});

it("履歴JSONの取込に失敗した場合は候補と件数を保持し、再取得せず再試行できる", async () => {
  harness.slots = [];
  harness.effects = [];
  const page = Object.assign(new EventTarget(), { hidden: false });
  vi.stubGlobal("document", page);
  const rows = historyAnalysisBattles().slice(0, 2);
  const rawText = exportHistoryJson(rows);
  const count = parseHistoryJson(rawText).battles.length;
  const importHistory = vi
    .fn()
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce(undefined);
  const searchHistory = vi.fn().mockResolvedValue(rows);
  const onImportState = vi.fn();
  const session = {
    generation: 0,
    searchHistory,
    importHistory,
  } as unknown as SyncSession;
  const view = () => {
    harness.cursor = 0;
    return BattleHistory({ session, visible: true, onImportState });
  };
  view();
  const initialCleanup = harness.effect?.() as () => void;
  await vi.waitFor(() =>
    expect(buttonByText(view(), "JSONをダウンロード")).toBeDefined(),
  );
  selectHistoryJson(view(), {
    size: historyJsonBytes(rawText).byteLength,
    arrayBuffer: vi.fn().mockResolvedValue(historyJsonBytes(rawText).buffer),
  });
  await vi.waitFor(() =>
    expect(renderToStaticMarkup(view())).toContain(`取込候補: ${count}件`),
  );
  buttonByText(view(), "取り込む")?.props.onClick?.();
  await vi.waitFor(() =>
    expect(alertMarkup(view())).toContain(
      "履歴JSONを取り込めませんでした。候補は保持しています。",
    ),
  );
  const failed = view();
  expect(renderToStaticMarkup(failed)).toContain(`取込候補: ${count}件`);
  expect(buttonByText(failed, "取り込む")?.props.disabled).toBe(false);
  expect(buttonByText(failed, "取消")?.props.disabled).toBe(false);
  expect(historyJsonInput(failed)?.props.disabled).toBe(false);
  expect(hasHistoryCandidate(onImportState)).toBe(true);
  expect(importHistory).toHaveBeenCalledTimes(1);
  expect(searchHistory).toHaveBeenCalledTimes(1);
  buttonByText(view(), "取り込む")?.props.onClick?.();
  await vi.waitFor(() => expect(importHistory).toHaveBeenCalledTimes(2));
  await vi.waitFor(() =>
    expect(renderToStaticMarkup(view())).not.toContain("取込候補:"),
  );
  expect(alertMarkup(view())).not.toContain("候補は保持しています");
  expect(hasHistoryCandidate(onImportState)).toBe(false);
  expect(searchHistory).toHaveBeenCalledTimes(1);
  initialCleanup();
  const rerun = harness.effect as () => () => void;
  const cleanup = rerun();
  await vi.waitFor(() => expect(searchHistory).toHaveBeenCalledTimes(2));
  cleanup();
});

it("履歴JSONの保存結果が不明な場合は重複保存を案内し、明示確認後だけ再試行する", async () => {
  harness.slots = [];
  harness.effects = [];
  const page = Object.assign(new EventTarget(), { hidden: false });
  vi.stubGlobal("document", page);
  const rows = historyAnalysisBattles().slice(0, 2);
  const rawText = exportHistoryJson(rows);
  const count = parseHistoryJson(rawText).battles.length;
  const unknown = Object.assign(new Error("response lost"), {
    name: "HistoryImportOutcomeUnknownError",
  });
  const importHistory = vi
    .fn()
    .mockRejectedValueOnce(unknown)
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce(undefined);
  const searchHistory = vi.fn().mockResolvedValue(rows);
  const onImportState = vi.fn();
  const session = {
    generation: 0,
    searchHistory,
    importHistory,
  } as unknown as SyncSession;
  const view = () => {
    harness.cursor = 0;
    return BattleHistory({ session, visible: true, onImportState });
  };
  view();
  const cleanup = harness.effect?.() as () => void;
  await vi.waitFor(() =>
    expect(buttonByText(view(), "JSONをダウンロード")).toBeDefined(),
  );
  selectHistoryJson(view(), {
    size: historyJsonBytes(rawText).byteLength,
    arrayBuffer: vi.fn().mockResolvedValue(historyJsonBytes(rawText).buffer),
  });
  await vi.waitFor(() =>
    expect(renderToStaticMarkup(view())).toContain(`取込候補: ${count}件`),
  );
  buttonByText(view(), "取り込む")?.props.onClick?.();
  await vi.waitFor(() =>
    expect(alertMarkup(view())).toContain(
      "履歴JSONの保存結果を確認できませんでした。",
    ),
  );
  const uncertain = view();
  expect(renderToStaticMarkup(uncertain)).toContain(`取込候補: ${count}件`);
  expect(alertMarkup(uncertain)).toContain(
    "再送すると同じ対戦が重複して保存されます",
  );
  expect(buttonByText(uncertain, "取り込む")?.props.disabled).toBe(true);
  expect(importHistory).toHaveBeenCalledTimes(1);
  const confirmation = descendants(view()).find(
    (child) =>
      child.type === "input" &&
      (child.props as { type?: string }).type === "checkbox",
  ) as ReactElement<{
    onChange: (event: { target: { checked: boolean } }) => void;
  }>;
  confirmation.props.onChange({ target: { checked: true } });
  expect(buttonByText(view(), "取り込む")?.props.disabled).toBe(false);
  buttonByText(view(), "取り込む")?.props.onClick?.();
  await vi.waitFor(() => expect(importHistory).toHaveBeenCalledTimes(2));
  await vi.waitFor(() => {
    const retried = view();
    expect(alertMarkup(retried)).toContain(
      "履歴JSONの保存結果を確認できませんでした。",
    );
    expect(buttonByText(retried, "取り込む")?.props.disabled).toBe(true);
  });
  const failedRetry = view();
  expect(renderToStaticMarkup(failedRetry)).toContain(`取込候補: ${count}件`);
  const reconfirmation = descendants(failedRetry).find(
    (child) =>
      child.type === "input" &&
      (child.props as { type?: string }).type === "checkbox",
  ) as ReactElement<{
    checked: boolean;
    onChange: (event: { target: { checked: boolean } }) => void;
  }>;
  expect(reconfirmation.props.checked).toBe(false);
  reconfirmation.props.onChange({ target: { checked: true } });
  buttonByText(view(), "取り込む")?.props.onClick?.();
  await vi.waitFor(() => expect(importHistory).toHaveBeenCalledTimes(3));
  await vi.waitFor(() =>
    expect(renderToStaticMarkup(view())).not.toContain("取込候補:"),
  );
  cleanup();
});

it("履歴JSONの読込中にセッションが変わった場合は旧画面の候補を通知しない", async () => {
  for (const next of [
    { generation: 1, owner: null, publish: false },
    { generation: 1, owner: "bob", publish: false },
    { generation: 0, owner: "alice", publish: true },
  ]) {
    harness.slots = [];
    harness.effects = [];
    const page = Object.assign(new EventTarget(), { hidden: false });
    vi.stubGlobal("document", page);
    const searchHistory = vi.fn().mockResolvedValue([]);
    const sessionState: {
      generation: number;
      owner: string | null;
      searchHistory: typeof searchHistory;
    } = {
      generation: 0,
      owner: "alice",
      searchHistory,
    };
    const session = sessionState as unknown as SyncSession;
    const onImportState = vi.fn();
    const view = () => {
      harness.cursor = 0;
      return BattleHistory({ session, visible: true, onImportState });
    };
    view();
    const cleanup = harness.effect?.() as () => void;
    await vi.waitFor(() =>
      expect(buttonByText(view(), "JSONをダウンロード")).toBeDefined(),
    );
    const read = deferred<ArrayBuffer>();
    selectHistoryJson(view(), { arrayBuffer: () => read.promise });
    onImportState.mockClear();
    sessionState.generation = next.generation;
    sessionState.owner = next.owner;
    const rawText = exportHistoryJson(historyAnalysisBattles().slice(0, 1));
    read.resolve(historyJsonBytes(rawText).buffer);
    await read.promise;
    await new Promise(setImmediate);
    if (next.publish) {
      expect(lastHistoryImportState(onImportState)?.preview).toMatchObject({
        count: 1,
        rawText,
      });
    } else {
      expect(onImportState).not.toHaveBeenCalled();
    }
    cleanup();
  }
});

it("履歴JSONの連続選択では古い非同期読み込みの結果が新しい候補を上書きしない", async () => {
  harness.slots = [];
  const page = Object.assign(new EventTarget(), { hidden: false });
  vi.stubGlobal("document", page);
  const fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
  const searchHistory = vi.fn().mockResolvedValue([]);
  const session = { generation: 0, searchHistory } as unknown as SyncSession;
  const view = () => {
    harness.cursor = 0;
    return BattleHistory({ session, visible: true });
  };
  view();
  const cleanup = harness.effect?.() as () => void;
  await vi.waitFor(() =>
    expect(buttonByText(view(), "JSONをダウンロード")).toBeDefined(),
  );
  const oldRead = deferred<ArrayBuffer>();
  const newRead = deferred<ArrayBuffer>();
  const oldJson = exportHistoryJson(historyAnalysisBattles().slice(0, 1));
  const newJson = exportHistoryJson(historyAnalysisBattles().slice(0, 2));
  const oldCount = parseHistoryJson(oldJson).battles.length;
  const newCount = parseHistoryJson(newJson).battles.length;
  selectHistoryJson(view(), { arrayBuffer: () => oldRead.promise });
  selectHistoryJson(view(), { arrayBuffer: () => newRead.promise });
  newRead.resolve(historyJsonBytes(newJson).buffer);
  await vi.waitFor(() =>
    expect(renderToStaticMarkup(view())).toContain(`取込候補: ${newCount}件`),
  );
  oldRead.resolve(historyJsonBytes(oldJson).buffer);
  await oldRead.promise;
  await Promise.resolve();
  const markup = renderToStaticMarkup(view());
  expect(markup).toContain(`取込候補: ${newCount}件`);
  expect(markup).not.toContain(`取込候補: ${oldCount}件`);
  expect(alertMarkup(view())).not.toContain("履歴JSONを読み込めません。");
  const failedRead = deferred<ArrayBuffer>();
  const latestRead = deferred<ArrayBuffer>();
  const latestJson = exportHistoryJson(historyAnalysisBattles());
  selectHistoryJson(view(), { arrayBuffer: () => failedRead.promise });
  selectHistoryJson(view(), { arrayBuffer: () => latestRead.promise });
  latestRead.resolve(historyJsonBytes(latestJson).buffer);
  await vi.waitFor(() =>
    expect(renderToStaticMarkup(view())).toContain("取込候補: 3件"),
  );
  failedRead.reject(new Error("stale read failed"));
  await failedRead.promise.catch(() => undefined);
  await Promise.resolve();
  const afterFailure = renderToStaticMarkup(view());
  expect(afterFailure).toContain("取込候補: 3件");
  expect(afterFailure).not.toContain("履歴JSONを読み込めません。");
  expect(afterFailure).not.toContain(
    "ファイルの状態を確認して再選択してください",
  );
  expect(fetchMock).not.toHaveBeenCalled();
  cleanup();
});

it("履歴JSONの画面破棄後に完了した旧読込は、復帰後の新しい候補を上書きせず失敗も通知しない", async () => {
  for (const outcome of ["resolve", "reject"] as const) {
    harness.slots = [];
    harness.effects = [];
    const page = Object.assign(new EventTarget(), { hidden: false });
    vi.stubGlobal("document", page);
    const searchHistory = vi.fn().mockResolvedValue([]);
    const session = { generation: 0, searchHistory } as unknown as SyncSession;
    const onImportState = vi.fn();
    const renderBattle = () => {
      harness.cursor = 0;
      return BattleHistory({ session, visible: true, onImportState });
    };
    renderBattle();
    const unmount = harness.effects[0]?.() as () => void;
    const oldRead = deferred<ArrayBuffer>();
    const oldJson = exportHistoryJson(historyAnalysisBattles().slice(0, 1));
    selectHistoryJson(renderBattle(), {
      size: historyJsonBytes(oldJson).byteLength,
      arrayBuffer: () => oldRead.promise,
    });
    onImportState.mockClear();
    unmount();

    harness.slots = [];
    harness.effects = [];
    const newRead = deferred<ArrayBuffer>();
    const newJson = exportHistoryJson(historyAnalysisBattles().slice(0, 2));
    const newCount = parseHistoryJson(newJson).battles.length;
    selectHistoryJson(renderBattle(), {
      size: historyJsonBytes(newJson).byteLength,
      arrayBuffer: () => newRead.promise,
    });
    newRead.resolve(historyJsonBytes(newJson).buffer);
    await vi.waitFor(() =>
      expect(renderToStaticMarkup(renderBattle())).toContain(
        `取込候補: ${newCount}件`,
      ),
    );

    if (outcome === "resolve") {
      oldRead.resolve(historyJsonBytes(oldJson).buffer);
      await oldRead.promise;
    } else {
      oldRead.reject(new Error("stale read failed"));
      await oldRead.promise.catch(() => undefined);
    }
    await new Promise(setImmediate);
    const markup = renderToStaticMarkup(renderBattle());
    expect(markup).toContain(`取込候補: ${newCount}件`);
    expect(markup).not.toContain("履歴JSONを読み込めません。");
  }
});

it("本人の一覧と詳細を表示し、復帰時の空・失敗と離脱後の遅延完了を区別する", async () => {
  harness.slots = [];
  const page = Object.assign(new EventTarget(), { hidden: false });
  vi.stubGlobal("document", page);
  const row = historyRow(["決勝"]);
  const rows = [row];
  let finish!: (value: typeof rows) => void;
  const late = new Promise<typeof rows>((resolve) => {
    finish = resolve;
  });
  const searchHistory = vi
    .fn()
    .mockResolvedValueOnce(rows)
    .mockResolvedValueOnce([])
    .mockRejectedValueOnce(new Error("offline"))
    .mockReturnValueOnce(late);
  const session = { searchHistory } as unknown as SyncSession;
  const view = () => {
    harness.cursor = 0;
    return renderToStaticMarkup(BattleHistory({ session, visible: true }));
  };
  const visibility = (hidden: boolean) => {
    page.hidden = hidden;
    page.dispatchEvent(new Event("visibilitychange"));
  };
  expect(view()).toContain("取得中");
  const cleanup = harness.effect?.();
  await vi.waitFor(() => expect(view()).toContain("本人メモ"));
  expect(view()).toContain("勝ち");
  expect(view()).toContain("相手：bulbasaur");
  visibility(true);
  expect(view()).not.toContain("本人メモ");
  visibility(false);
  await vi.waitFor(() => expect(view()).toContain("対戦はありません"));
  visibility(true);
  visibility(false);
  await vi.waitFor(() => expect(view()).toContain("取得できません"));
  visibility(true);
  visibility(false);
  cleanup?.();
  expect(searchHistory.mock.lastCall?.[1].aborted).toBe(true);
  finish(rows);
  await late;
  expect(view()).not.toContain("本人メモ");
});

it("通常の履歴検索はabort・非表示・generation・owner変化後の応答を反映しない", async () => {
  for (const stale of ["abort", "hidden", "generation", "owner"] as const) {
    const { page, row, session, view } = historyFixture();
    const pending = deferred<ReturnType<typeof historyRow>[]>();
    session.searchHistory.mockReturnValue(pending.promise);
    view();
    const cleanup = harness.effect?.() as () => void;
    const signal = session.searchHistory.mock.calls[0]?.[1];
    if (stale === "abort") cleanup();
    if (stale === "hidden") {
      page.hidden = true;
      page.dispatchEvent(new Event("visibilitychange"));
    }
    if (stale === "generation") session.generation++;
    if (stale === "owner") session.owner = "bob";
    pending.resolve([row]);
    await pending.promise;
    await new Promise(setImmediate);
    expect(renderToStaticMarkup(view())).not.toContain("本人メモ");
    if (stale === "hidden" || stale === "abort")
      expect(signal?.aborted).toBe(true);
    cleanup();
  }
});

it("履歴の非表示で検索を中止し、再表示時に同じ条件で取得し直す", async () => {
  harness.slots = [];
  const page = Object.assign(new EventTarget(), { hidden: false });
  vi.stubGlobal("document", page);
  const rows = [historyRow()];
  const searchHistory = vi
    .fn()
    .mockReturnValueOnce(new Promise(() => {}))
    .mockResolvedValueOnce(rows);
  const session = { generation: 0, searchHistory } as unknown as SyncSession;
  const view = (visible: boolean) => {
    harness.cursor = 0;
    return renderToStaticMarkup(BattleHistory({ session, visible }));
  };

  view(true);
  const cleanupVisible = harness.effect?.() as () => void;
  expect(searchHistory).toHaveBeenCalledTimes(1);

  view(false);
  cleanupVisible();
  const cleanupHidden = harness.effect?.() as () => void;
  expect(searchHistory.mock.lastCall?.[1].aborted).toBe(true);
  expect(view(false)).not.toContain("本人メモ");
  expect(searchHistory).toHaveBeenCalledTimes(1);

  view(true);
  cleanupHidden();
  const cleanupRestored = harness.effect?.() as () => void;
  await vi.waitFor(() => expect(view(true)).toContain("本人メモ"));
  expect(searchHistory).toHaveBeenCalledTimes(2);
  expect(searchHistory.mock.lastCall?.[0]).toEqual({});
  cleanupRestored();
});

it("履歴が空でも本人の対戦分析と分析・遭遇記録なしを表示する", async () => {
  harness.slots = [];
  const page = Object.assign(new EventTarget(), { hidden: false });
  vi.stubGlobal("document", page);
  const searchHistory = vi.fn().mockResolvedValue([]);
  const session = { searchHistory } as unknown as SyncSession;
  const view = () => {
    harness.cursor = 0;
    return renderToStaticMarkup(BattleHistory({ session, visible: true }));
  };
  expect(view()).toContain("取得中");
  const cleanup = harness.effect?.();
  await vi.waitFor(() => expect(view()).toContain("対戦はありません"));
  const html = view();
  expect(html).toContain('aria-label="本人の対戦分析"');
  expect(html).toContain("構築版の分析: 記録なし");
  expect(html).toContain("遭遇なし（6枠構築の記録なし）");
  expect(html).toContain("比較できる種族がありません。");
  cleanup?.();
});

function historyFixture() {
  harness.slots = [];
  harness.effects = [];
  const page = Object.assign(new EventTarget(), { hidden: false });
  vi.stubGlobal("document", page);
  const row = historyRow();
  const draft = { resourceId: row.id, payload: row, revision: row.revision };
  const pendingMove = { current: null };
  const pendingRestore = { current: null as PendingTrashRestore | null };
  const session = {
    generation: 0,
    owner: "alice",
    searchHistory: vi.fn().mockResolvedValue([row]),
    restoreCloudBattle: vi.fn().mockResolvedValue(draft),
    trashCollection: vi.fn().mockResolvedValue(undefined),
    restoreCollection: vi.fn().mockResolvedValue(undefined),
    reconcileRestoreConflict: vi.fn().mockResolvedValue(row),
    listLocalCollection: vi.fn().mockResolvedValue([]),
    listTrashHistory: vi
      .fn<SyncSession["listTrashHistory"]>()
      .mockResolvedValue([]),
  };
  const view = (visible = true) => {
    harness.cursor = 0;
    return BattleHistory({
      session: session as unknown as SyncSession,
      visible,
      pendingMove,
      pendingRestore,
    });
  };
  async function openConfirmation() {
    view();
    const cleanup = harness.effect?.() as () => void;
    await vi.waitFor(() =>
      expect(buttonByText(view(), "ゴミ箱へ移動")).toBeDefined(),
    );
    buttonByText(view(), "ゴミ箱へ移動")?.props.onClick?.();
    view();
    return cleanup;
  }
  function openTrash() {
    buttonByText(view(), "ゴミ箱の履歴を表示")?.props.onClick?.();
    view();
    return harness.effect?.() as () => void;
  }
  return {
    page,
    row,
    draft,
    pendingMove,
    pendingRestore,
    session,
    view,
    openConfirmation,
    openTrash,
  };
}

it("履歴のゴミ箱移動は確認を取り消すと通信も一覧状態も変えない", async () => {
  const { session, view, openConfirmation } = historyFixture();
  const {
    searchHistory,
    restoreCloudBattle,
    trashCollection,
    listLocalCollection,
    listTrashHistory,
  } = session;
  const cleanup = await openConfirmation();
  expect(buttonByText(view(), "移動する")).toBeDefined();
  expect(buttonByText(view(), "取消")).toBeDefined();
  buttonByText(view(), "取消")?.props.onClick?.();
  const markup = renderToStaticMarkup(view());
  expect(markup).toContain("本人メモ");
  expect(buttonByText(view(), "移動する")).toBeUndefined();
  expect(searchHistory).toHaveBeenCalledTimes(1);
  expect(restoreCloudBattle).not.toHaveBeenCalled();
  expect(trashCollection).not.toHaveBeenCalled();
  expect(listLocalCollection).not.toHaveBeenCalled();
  expect(listTrashHistory).not.toHaveBeenCalled();
  cleanup();
});

it("履歴移動の確定失敗ではエラーを出し原本を残す", async () => {
  const cases: {
    loadFailed?: boolean;
    trashFailed?: boolean;
    status?: string;
  }[] = [
    { loadFailed: true },
    { trashFailed: true },
    ...["conflict", "blocked"].map((status) => ({ status })),
  ];
  for (const scenario of cases) {
    const { session, view, row, openConfirmation } = historyFixture();
    const {
      restoreCloudBattle,
      trashCollection,
      listLocalCollection,
      listTrashHistory,
    } = session;
    if (scenario.loadFailed)
      restoreCloudBattle.mockRejectedValue(new Error("410 deleted"));
    else
      restoreCloudBattle.mockResolvedValue({
        resourceId: row.id,
        payload: row,
        revision: 0,
      });
    if (scenario.trashFailed)
      trashCollection.mockRejectedValue(new Error("trash failed"));
    if (scenario.status)
      listLocalCollection.mockResolvedValue([
        { resourceId: row.id, status: scenario.status, payload: row },
      ]);
    const cleanup = await openConfirmation();
    buttonByText(view(), "移動する")?.props.onClick?.();
    await vi.waitFor(() =>
      expect(renderToStaticMarkup(view())).toContain(
        "ゴミ箱への移動を確認できませんでした。対戦履歴とゴミ箱を再確認してください。",
      ),
    );
    const markup = renderToStaticMarkup(view());
    expect(markup).toContain("本人メモ");
    expect(markup).not.toContain("ゴミ箱にある対戦履歴");
    expect(buttonByText(view(), "移動する")).toBeUndefined();
    expect(buttonByText(view(), "ゴミ箱へ移動")).toBeDefined();
    expect(listTrashHistory).not.toHaveBeenCalled();
    if (scenario.loadFailed) {
      expect(trashCollection).not.toHaveBeenCalled();
      expect(listLocalCollection).not.toHaveBeenCalled();
    }
    if (scenario.trashFailed) {
      expect(listLocalCollection).not.toHaveBeenCalled();
    }
    cleanup();
  }
});

it.each([
  false,
  true,
])("再送後の移動確認（画面の再生成 %s）", async (remount) => {
  const { row, session, pendingMove, view, openConfirmation } =
    historyFixture();
  const { searchHistory, listLocalCollection, listTrashHistory } = session;
  searchHistory.mockResolvedValueOnce([row]).mockResolvedValue([]);
  listTrashHistory.mockResolvedValue([row]);
  let localStatus = "pending";
  listLocalCollection.mockImplementation(async () => [
    { resourceId: row.id, status: localStatus, payload: row },
  ]);
  let cleanup = await openConfirmation();
  buttonByText(view(), "移動する")?.props.onClick?.();
  await vi.waitFor(() =>
    expect(renderToStaticMarkup(view())).toContain(
      "ゴミ箱への移動結果を確認しています。",
    ),
  );
  expect(renderToStaticMarkup(view())).not.toContain("対戦履歴は残しています");
  expect(buttonByText(view(), "ゴミ箱の履歴を表示")?.props.disabled).toBe(
    false,
  );
  expect(harness.save).toHaveBeenCalledWith(
    row.id,
    null,
    expect.objectContaining({ battle: row }),
  );
  localStatus = "conflict";
  if (remount) {
    (harness.effects[0]?.() as () => void)();
    cleanup();
    harness.slots = [];
    harness.effects = [];
    view();
    const setup = harness.effects[0];
    (setup?.() as () => void)();
    setup?.();
    cleanup = harness.effect?.() as () => void;
  }
  await vi.waitFor(
    () => {
      const markup = renderToStaticMarkup(view());
      expect(markup).toContain("対戦履歴をゴミ箱へ移動しました。");
      expect(markup).toContain("ゴミ箱にある対戦履歴");
    },
    { timeout: 2500 },
  );
  expect(listLocalCollection).toHaveBeenCalledTimes(2);
  expect(searchHistory).toHaveBeenLastCalledWith({});
  expect(pendingMove.current).toBeNull();
  expect(listTrashHistory).toHaveBeenCalledOnce();
  cleanup();
});

it.each([
  1, 2,
])("履歴移動後のローカル確認が%i回失敗した場合の再確認", async (failures) => {
  const { row, session, page, view, openConfirmation } = historyFixture();
  const { searchHistory, listTrashHistory } = session;
  let localReads = 0;
  session.listLocalCollection.mockImplementation(async () => {
    localReads++;
    if (localReads <= failures) throw new Error("local failed");
    return [{ resourceId: row.id, status: "trashed", payload: row }];
  });
  const cleanup = await openConfirmation();
  vi.useFakeTimers();
  try {
    buttonByText(view(), "移動する")?.props.onClick?.();
    await vi.advanceTimersByTimeAsync(0);
    expect(renderToStaticMarkup(view())).toContain(
      "ゴミ箱への移動結果を確認できません。",
    );
    expect(renderToStaticMarkup(view())).not.toContain(
      "対戦履歴は残しています",
    );
    await vi.advanceTimersByTimeAsync(5000);
    expect(localReads).toBe(2);
    expect(searchHistory).toHaveBeenCalledTimes(1);
    if (failures === 2) {
      expect(renderToStaticMarkup(view())).toContain(
        "ゴミ箱への移動結果を確認できません。",
      );
      page.dispatchEvent(new Event("visibilitychange"));
      await vi.advanceTimersByTimeAsync(0);
    }
    expect(renderToStaticMarkup(view())).toContain(
      "対戦履歴をゴミ箱へ移動しました。",
    );
    expect(listTrashHistory).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
  }
  cleanup();
});

it.each([
  true,
  false,
])("移動の再照合で原本保持を断定しない（取得失敗 %s）", async (offline) => {
  const { row, session, view, openConfirmation } = historyFixture();
  session.searchHistory.mockResolvedValueOnce([row]).mockResolvedValue([]);
  if (offline)
    session.listLocalCollection.mockRejectedValue(new Error("local failed"));
  const cleanup = await openConfirmation();
  const unmount = harness.effects[0]?.() as () => void;
  buttonByText(view(), "移動する")?.props.onClick?.();
  await vi.waitFor(() =>
    expect(renderToStaticMarkup(view())).toContain(
      offline
        ? "ゴミ箱への移動結果を確認できません。"
        : "ゴミ箱への移動を確認できませんでした。",
    ),
  );
  const markup = renderToStaticMarkup(view());
  expect(markup).not.toContain("対戦履歴は残しています");
  expect(buttonByText(view(), "ゴミ箱の履歴を表示")?.props.disabled).toBe(
    false,
  );
  expect(buttonByText(view(), "ゴミ箱へ移動")?.props.disabled).toBe(offline);
  unmount();
  cleanup();
});

it("結果不明でもゴミ箱を確認でき、再取得時の再照合で操作を戻す", async () => {
  const { row, session, view, openConfirmation } = historyFixture();
  const { searchHistory, listTrashHistory, listLocalCollection } = session;
  searchHistory
    .mockResolvedValueOnce([row])
    .mockRejectedValueOnce(new Error("offline"));
  listTrashHistory.mockRejectedValueOnce(new Error("offline"));
  listLocalCollection
    .mockResolvedValueOnce([
      { resourceId: row.id, status: "synced", payload: row },
    ])
    .mockResolvedValue([
      { resourceId: row.id, status: "conflict", payload: row },
    ]);
  const cleanupHistory = await openConfirmation();
  buttonByText(view(), "移動する")?.props.onClick?.();
  await vi.waitFor(() =>
    expect(renderToStaticMarkup(view())).toContain(
      "ゴミ箱への移動結果を確認できません。",
    ),
  );
  expect(listLocalCollection).toHaveBeenCalledTimes(1);
  expect(listTrashHistory).toHaveBeenCalledTimes(1);
  buttonByText(view(), "ゴミ箱の履歴を表示")?.props.onClick?.();
  view();
  const cleanupTrash = (harness.effect as () => () => void)();
  cleanupHistory();
  await vi.waitFor(() => expect(listLocalCollection).toHaveBeenCalledTimes(2));
  await vi.waitFor(() => expect(searchHistory).toHaveBeenCalledTimes(3));
  await vi.waitFor(() =>
    expect(renderToStaticMarkup(view())).toContain(
      "ゴミ箱に対戦履歴はありません。",
    ),
  );
  buttonByText(view(), "履歴一覧へ戻る")?.props.onClick?.();
  view();
  const returned = renderToStaticMarkup(view());
  expect(returned).toContain("ゴミ箱への移動を確認できませんでした。");
  expect(buttonByText(view(), "ゴミ箱の履歴を表示")?.props.disabled).toBe(
    false,
  );
  expect(buttonByText(view(), "ゴミ箱へ移動")?.props.disabled).toBe(false);
  const cleanupReturned = (harness.effect as () => () => void)();
  cleanupTrash();
  cleanupReturned();
});

it("一覧照合が失敗し続けても履歴を自動取得し続けない", async () => {
  const { row, session, view, openConfirmation } = historyFixture();
  const { searchHistory, listTrashHistory, listLocalCollection } = session;
  searchHistory
    .mockResolvedValueOnce([row])
    .mockRejectedValue(new Error("offline"));
  listTrashHistory.mockRejectedValue(new Error("offline"));
  listLocalCollection.mockResolvedValue([
    { resourceId: row.id, status: "synced", payload: row },
  ]);
  const cleanup = await openConfirmation();
  buttonByText(view(), "移動する")?.props.onClick?.();
  await vi.waitFor(() =>
    expect(renderToStaticMarkup(view())).toContain(
      "ゴミ箱への移動結果を確認できません。",
    ),
  );
  expect(searchHistory).toHaveBeenCalledTimes(2);
  expect(listTrashHistory).toHaveBeenCalledTimes(1);
  await new Promise((resolve) => setTimeout(resolve, 1200));
  expect(searchHistory).toHaveBeenCalledTimes(2);
  expect(listTrashHistory).toHaveBeenCalledTimes(1);
  cleanup();
});

it("再送待ちの監視は画面を離れたら取得を続けない", async () => {
  const { row, session, view, openConfirmation } = historyFixture();
  const { searchHistory, listTrashHistory, listLocalCollection } = session;
  let localStatus = "pending";
  listLocalCollection.mockImplementation(async () => [
    { resourceId: row.id, status: localStatus, payload: row },
  ]);
  const cleanup = await openConfirmation();
  buttonByText(view(), "移動する")?.props.onClick?.();
  await vi.waitFor(() =>
    expect(renderToStaticMarkup(view())).toContain(
      "ゴミ箱への移動結果を確認しています。",
    ),
  );
  localStatus = "synced";
  view(false);
  await new Promise((resolve) => setTimeout(resolve, 1200));
  expect(listLocalCollection).toHaveBeenCalledTimes(1);
  expect(searchHistory).toHaveBeenCalledTimes(1);
  expect(listTrashHistory).not.toHaveBeenCalled();
  cleanup();
});

it("履歴移動中に画面を離れても処理状態を解除し、送信後は結果を引き継ぐ", async () => {
  for (const sent of [false, true]) {
    const { row, draft, session, view, openConfirmation } = historyFixture();
    const load = deferred<typeof draft>();
    const trash = deferred<void>();
    const { trashCollection, restoreCloudBattle, listLocalCollection } =
      session;
    if (!sent) restoreCloudBattle.mockReturnValue(load.promise);
    trashCollection.mockReturnValue(trash.promise);
    listLocalCollection.mockResolvedValue([
      { resourceId: row.id, status: "trashed", payload: row },
    ]);
    const cleanup = await openConfirmation();
    buttonByText(view(), "移動する")?.props.onClick?.();
    if (sent)
      await vi.waitFor(() => expect(trashCollection).toHaveBeenCalled());
    view(false);
    if (sent) trash.resolve();
    else load.resolve(draft);
    if (sent) {
      await vi.waitFor(() =>
        expect(renderToStaticMarkup(view(false))).toContain(
          "対戦履歴をゴミ箱へ移動しました。",
        ),
      );
      expect(renderToStaticMarkup(view(true))).toContain(
        "ゴミ箱にある対戦履歴",
      );
    } else {
      await new Promise(setImmediate);
      const returned = renderToStaticMarkup(view(true));
      expect(returned).not.toContain("ゴミ箱にある対戦履歴");
      expect(
        buttonByText(view(true), "ゴミ箱の履歴を表示")?.props.disabled,
      ).toBe(false);
      expect(trashCollection).not.toHaveBeenCalled();
    }
    cleanup();
  }
});

it("履歴移動はローカルのtrashed確認後だけゴミ箱一覧へ切り替える", async () => {
  const { row, draft, session, view, openConfirmation } = historyFixture();
  const {
    restoreCloudBattle,
    trashCollection,
    listLocalCollection,
    listTrashHistory,
  } = session;
  const events: string[] = [];
  restoreCloudBattle.mockImplementation(async () => {
    events.push("load");
    return draft;
  });
  trashCollection.mockImplementation(async () => {
    events.push("trash");
  });
  const local =
    deferred<{ resourceId: string; status: string; payload: typeof row }[]>();
  listLocalCollection.mockImplementation(() => {
    events.push("local");
    return local.promise;
  });
  const trashHistory = deferred<(typeof row)[]>();
  listTrashHistory.mockReturnValue(trashHistory.promise);
  const cleanupSearch = await openConfirmation();
  buttonByText(view(), "移動する")?.props.onClick?.();
  await vi.waitFor(() => expect(listLocalCollection).toHaveBeenCalledOnce());
  expect(events).toEqual(["load", "trash", "local"]);
  expect(renderToStaticMarkup(view())).not.toContain("ゴミ箱にある対戦履歴");
  local.resolve([{ resourceId: row.id, status: "trashed", payload: row }]);
  await vi.waitFor(() =>
    expect(renderToStaticMarkup(view())).toContain(
      "対戦履歴をゴミ箱へ移動しました。",
    ),
  );
  const switched = renderToStaticMarkup(view());
  expect(switched).toContain("ゴミ箱にある対戦履歴");
  expect(switched).toContain("ゴミ箱の対戦履歴を取得中です。");
  expect(switched).not.toContain("元に戻す");
  cleanupSearch();
  const cleanupTrash = harness.effect?.() as () => void;
  await vi.waitFor(() => expect(listTrashHistory).toHaveBeenCalledOnce());
  const signal = listTrashHistory.mock.calls[0]?.[0];
  expect(signal).toBeInstanceOf(AbortSignal);
  expect(signal?.aborted).toBe(false);
  trashHistory.resolve([row]);
  await vi.waitFor(() =>
    expect(renderToStaticMarkup(view())).toContain("本人メモ"),
  );
  expect(renderToStaticMarkup(view())).toContain("元に戻す");
  cleanupTrash();
  expect(signal?.aborted).toBe(true);
  buttonByText(view(), "履歴一覧へ戻る")?.props.onClick?.();
  const returned = renderToStaticMarkup(view());
  expect(returned).not.toContain("本人メモ");
  expect(returned).toContain("対戦はありません");
});

it("復元成功後はゴミ箱移動の成功通知を解除し、再度ゴミ箱を開いても残さない", async () => {
  const { session, row, view, openConfirmation } = historyFixture();
  const { listLocalCollection, listTrashHistory } = session;
  listLocalCollection
    .mockResolvedValueOnce([
      { resourceId: String(row.id), status: "trashed", payload: row },
    ])
    .mockResolvedValue([
      { resourceId: String(row.id), status: "synced", payload: row },
    ]);
  listTrashHistory.mockResolvedValueOnce([row]).mockResolvedValue([]);

  const cleanupSearch = await openConfirmation();
  buttonByText(view(), "移動する")?.props.onClick?.();
  await vi.waitFor(() =>
    expect(renderToStaticMarkup(view())).toContain(
      "対戦履歴をゴミ箱へ移動しました。",
    ),
  );
  cleanupSearch();
  const cleanupTrash = (harness.effect as () => () => void)();
  await vi.waitFor(() =>
    expect(renderToStaticMarkup(view())).toContain("元に戻す"),
  );

  buttonByText(view(), "元に戻す")?.props.onClick?.();
  await vi.waitFor(() =>
    expect(renderToStaticMarkup(view())).toContain(
      "対戦履歴を元に戻しました。",
    ),
  );
  cleanupTrash();

  buttonByText(view(), "ゴミ箱の履歴を表示")?.props.onClick?.();
  expect(renderToStaticMarkup(view())).not.toContain(
    "対戦履歴をゴミ箱へ移動しました。",
  );
  const cleanupReopened = (harness.effect as () => () => void)();
  await vi.waitFor(() =>
    expect(renderToStaticMarkup(view())).toContain(
      "ゴミ箱に対戦履歴はありません。",
    ),
  );
  expect(renderToStaticMarkup(view())).not.toContain(
    "対戦履歴をゴミ箱へ移動しました。",
  );
  cleanupReopened();
});

it("履歴移動の確認は対象を表示し、検索実行で解除する", async () => {
  const { row: first, session, view, openConfirmation } = historyFixture();
  const second = historyRow();
  first.startedAt = "2026-12-05T00:00:00.000Z";
  second.startedAt = "2026-12-06T00:00:00.000Z";
  session.searchHistory
    .mockResolvedValueOnce([first, second])
    .mockResolvedValue([second]);
  const cleanupInitial = await openConfirmation();
  const confirmation = descendants(view()).find(
    (node) =>
      node.type === "section" &&
      (node.props as { "aria-label"?: string })["aria-label"] ===
        "履歴のゴミ箱への移動確認",
  );
  if (!confirmation) throw new Error("Missing trash confirmation");
  const confirmationMarkup = renderToStaticMarkup(confirmation);
  expect(confirmationMarkup).toContain(first.startedAt);
  expect(confirmationMarkup).toContain("勝ち");
  expect(confirmationMarkup).toContain("自分：own1・own2");
  expect(confirmationMarkup).not.toContain(second.startedAt);
  vi.stubGlobal(
    "FormData",
    class {
      [Symbol.iterator]() {
        return [["outcome", "loss"] as const][Symbol.iterator]();
      }
    },
  );
  const form = descendants(view()).find(
    (node) => node.type === "form",
  ) as ReactElement<{
    onSubmit: (event: {
      preventDefault: () => void;
      currentTarget: object;
    }) => void;
  }>;
  form.props.onSubmit({ preventDefault: vi.fn(), currentTarget: {} });
  view();
  expect(buttonByText(view(), "移動する")).toBeUndefined();
  const cleanupFiltered = (harness.effect as () => () => void)();
  cleanupInitial();
  await vi.waitFor(() =>
    expect(renderToStaticMarkup(view())).toContain(second.startedAt),
  );
  expect(renderToStaticMarkup(view())).not.toContain("移動する");
  cleanupFiltered();
});

it("履歴の検索条件はゴミ箱を往復しても入力欄と検索・出力対象で一致する", async () => {
  const { session, view } = historyFixture();
  const { searchHistory } = session;
  searchHistory.mockResolvedValue([historyRow(["決勝"])]);
  view();
  const cleanupInitial = harness.effect?.() as () => void;
  await vi.waitFor(() =>
    expect(buttonByText(view(), "CSVをダウンロード")).toBeDefined(),
  );
  vi.stubGlobal(
    "FormData",
    class {
      [Symbol.iterator]() {
        return [["outcome", "win"] as const, ["tag", "決勝"] as const][
          Symbol.iterator
        ]();
      }
    },
  );
  const form = descendants(view()).find(
    (node) => node.type === "form",
  ) as ReactElement<{
    onSubmit: (event: {
      preventDefault: () => void;
      currentTarget: object;
    }) => void;
  }>;
  form.props.onSubmit({ preventDefault: vi.fn(), currentTarget: {} });
  view();
  const cleanupFiltered = (harness.effect as () => () => void)();
  cleanupInitial();
  await vi.waitFor(() =>
    expect(searchHistory.mock.lastCall?.[0]).toEqual({
      outcome: "win",
      tag: "決勝",
    }),
  );
  buttonByText(view(), "ゴミ箱の履歴を表示")?.props.onClick?.();
  view();
  const cleanupTrash = (harness.effect as () => () => void)();
  cleanupFiltered();
  await vi.waitFor(() =>
    expect(renderToStaticMarkup(view())).toContain(
      "ゴミ箱に対戦履歴はありません。",
    ),
  );
  buttonByText(view(), "履歴一覧へ戻る")?.props.onClick?.();
  const returned = renderToStaticMarkup(view());
  expect(returned).toContain('value="決勝"');
  expect(returned).toContain('<option value="win" selected="">勝ち</option>');
  const cleanupReturned = (harness.effect as () => () => void)();
  cleanupTrash();
  await vi.waitFor(() =>
    expect(searchHistory.mock.lastCall?.[0]).toEqual({
      outcome: "win",
      tag: "決勝",
    }),
  );
  expect(buttonByText(view(), "CSVをダウンロード")).toBeDefined();
  cleanupReturned();
});

it("ゴミ箱一覧は取得中・空・失敗を区別し、詳細と復元操作を表示する", async () => {
  const { session, view: emptyView, openTrash } = historyFixture();
  const escaped = deferred<ReturnType<typeof historyRow>[]>();
  const { listTrashHistory } = session;
  listTrashHistory.mockReturnValue(escaped.promise);
  const cleanupEmpty = openTrash();
  expect(renderToStaticMarkup(emptyView())).toContain(
    "ゴミ箱の対戦履歴を取得中です。",
  );

  expect(listTrashHistory.mock.calls[0]?.[0]).toBeInstanceOf(AbortSignal);
  escaped.resolve([]);
  await vi.waitFor(() =>
    expect(renderToStaticMarkup(emptyView())).toContain(
      "ゴミ箱に対戦履歴はありません。",
    ),
  );
  cleanupEmpty();

  const failed = historyFixture();
  failed.session.listTrashHistory.mockRejectedValue(new Error("offline"));
  const cleanupFailed = failed.openTrash();
  await vi.waitFor(() =>
    expect(renderToStaticMarkup(failed.view())).toContain(
      "ゴミ箱の対戦履歴を取得できません。画面を開き直してください。",
    ),
  );
  cleanupFailed();

  const detail = historyFixture();
  detail.session.listTrashHistory.mockResolvedValue([detail.row]);
  const cleanupDetail = detail.openTrash();
  await vi.waitFor(() =>
    expect(renderToStaticMarkup(detail.view())).toContain("本人メモ"),
  );
  expect(renderToStaticMarkup(detail.view())).toContain("元に戻す");
  cleanupDetail();
});

it("ゴミ箱の対戦履歴を復元し、通常履歴へ戻して成功を表示する", async () => {
  const { session, row, view, openTrash } = historyFixture();
  const { searchHistory, listTrashHistory, restoreCollection } = session;
  listTrashHistory.mockResolvedValueOnce([row]).mockResolvedValueOnce([]);
  searchHistory.mockResolvedValueOnce([row]);
  const restore = deferred<void>();
  restoreCollection.mockReturnValue(restore.promise);
  const cleanup = openTrash();
  await vi.waitFor(() =>
    expect(renderToStaticMarkup(view())).toContain("元に戻す"),
  );
  const button = buttonByText(view(), "元に戻す");
  button?.props.onClick?.();
  button?.props.onClick?.();
  expect(restoreCollection).toHaveBeenCalledOnce();
  expect(restoreCollection).toHaveBeenCalledWith(
    String(row.id),
    "battle",
    row.revision,
  );
  expect(buttonByText(view(), "元に戻す")?.props.disabled).toBe(true);
  expect(renderToStaticMarkup(view())).toContain(
    "対戦履歴を元に戻しています。",
  );
  restore.resolve();
  await vi.waitFor(() =>
    expect(renderToStaticMarkup(view())).toContain(
      "対戦履歴を元に戻しました。",
    ),
  );
  const restored = renderToStaticMarkup(view());
  expect(restored).toContain("ゴミ箱の履歴を表示");
  expect(restored).toContain("本人メモ");
  expect(searchHistory).toHaveBeenLastCalledWith({});
  expect(listTrashHistory).toHaveBeenCalledTimes(2);
  cleanup();
});

it.each([
  "synced",
  "conflict",
] as const)("通信断による再マウント後も復元待ちを再開し、ローカル状態が%sでも成功する", async (localStatus) => {
  const { session, row, view, openTrash, pendingRestore } = historyFixture();
  const {
    searchHistory,
    listTrashHistory,
    listLocalCollection,
    reconcileRestoreConflict,
  } = session;
  listTrashHistory.mockResolvedValueOnce([row]).mockResolvedValue([]);
  searchHistory.mockResolvedValue([row]);
  let status = "pending";
  listLocalCollection.mockImplementation(async () => [
    { resourceId: String(row.id), status, payload: row },
  ]);
  let cleanup = openTrash();
  await vi.waitFor(() =>
    expect(renderToStaticMarkup(view())).toContain("元に戻す"),
  );
  buttonByText(view(), "元に戻す")?.props.onClick?.();
  await vi.waitFor(() =>
    expect(renderToStaticMarkup(view())).toContain("復元の送信待ちです。"),
  );
  expect(pendingRestore.current).toEqual({
    owner: "alice",
    generation: 0,
    id: String(row.id),
  });

  cleanup();
  harness.slots = [];
  harness.effects = [];
  status = localStatus;
  view();
  const firstRun = harness.effects.map((effect) => effect());
  for (const cleanupFirstRun of firstRun) cleanupFirstRun();
  harness.effects = [];
  view();
  const resumed = harness.effects.map((effect) => effect());
  cleanup = () => {
    for (const cleanupResumed of resumed) cleanupResumed();
  };
  await vi.waitFor(
    () =>
      expect(renderToStaticMarkup(view())).toContain(
        "対戦履歴を元に戻しました。",
      ),
    { timeout: 3000 },
  );
  expect(reconcileRestoreConflict).toHaveBeenCalledWith(
    String(row.id),
    "battle",
  );
  expect(pendingRestore.current).toBeNull();
  cleanup();
});

it.each([
  "sending",
  "reading",
] as const)("復元の%s中に画面を非表示にしても、再表示で送信待ちを再開して確定する", async (phase) => {
  const { session, row, view, openTrash, pendingRestore } = historyFixture();
  const {
    searchHistory,
    listTrashHistory,
    listLocalCollection,
    restoreCollection,
  } = session;
  const request = deferred<void>();
  const initialRead =
    deferred<{ resourceId: string; status: string; payload: typeof row }[]>();
  listTrashHistory.mockResolvedValueOnce([row]).mockResolvedValue([]);
  searchHistory.mockResolvedValue([row]);
  if (phase === "sending") {
    restoreCollection.mockReturnValue(request.promise);
    listLocalCollection.mockResolvedValue([
      { resourceId: String(row.id), status: "synced", payload: row },
    ]);
  } else {
    listLocalCollection
      .mockReturnValueOnce(initialRead.promise)
      .mockResolvedValue([
        { resourceId: String(row.id), status: "synced", payload: row },
      ]);
  }
  const cleanup = openTrash();
  await vi.waitFor(() =>
    expect(renderToStaticMarkup(view())).toContain("元に戻す"),
  );
  buttonByText(view(), "元に戻す")?.props.onClick?.();
  if (phase === "sending")
    await vi.waitFor(() => expect(restoreCollection).toHaveBeenCalledOnce());
  else
    await vi.waitFor(() => expect(listLocalCollection).toHaveBeenCalledOnce());

  view(false);
  const hiddenEffect = harness.effect as () => () => void;
  cleanup();
  const cleanupHidden = hiddenEffect();
  if (phase === "sending") request.resolve();
  else
    initialRead.resolve([
      { resourceId: String(row.id), status: "pending", payload: row },
    ]);
  await vi.waitFor(() => expect(pendingRestore.current).not.toBeNull());
  expect(renderToStaticMarkup(view(false))).toContain("復元の送信待ちです。");

  view(true);
  const shownEffect = harness.effect as () => () => void;
  cleanupHidden();
  const cleanupShown = shownEffect();
  await vi.waitFor(
    () =>
      expect(renderToStaticMarkup(view())).toContain(
        "対戦履歴を元に戻しました。",
      ),
    { timeout: 2500 },
  );
  expect(pendingRestore.current).toBeNull();
  cleanupShown();
});

it.each([
  "sending",
  "reading",
] as const)("復元の%sを未解決のまま再表示し、その後に解決しても送信待ちから通常履歴へ確定する", async (phase) => {
  const { session, row, view, openTrash, pendingRestore } = historyFixture();
  const {
    searchHistory,
    listTrashHistory,
    listLocalCollection,
    restoreCollection,
  } = session;
  const request = deferred<void>();
  const initialRead =
    deferred<{ resourceId: string; status: string; payload: typeof row }[]>();
  const staleTrash = deferred<ReturnType<typeof historyRow>[]>();
  let trashReads = 0;
  listTrashHistory.mockImplementation(() => {
    trashReads++;
    if (trashReads === 1) return Promise.resolve([row]);
    if (trashReads === 2) return staleTrash.promise;
    return Promise.resolve([]);
  });
  searchHistory.mockResolvedValue([row]);
  if (phase === "sending") {
    restoreCollection.mockReturnValue(request.promise);
    listLocalCollection.mockResolvedValue([
      { resourceId: String(row.id), status: "synced", payload: row },
    ]);
  } else {
    listLocalCollection
      .mockReturnValueOnce(initialRead.promise)
      .mockResolvedValue([
        { resourceId: String(row.id), status: "synced", payload: row },
      ]);
  }
  const cleanup = openTrash();
  await vi.waitFor(() =>
    expect(renderToStaticMarkup(view())).toContain("元に戻す"),
  );
  buttonByText(view(), "元に戻す")?.props.onClick?.();
  if (phase === "sending")
    await vi.waitFor(() => expect(restoreCollection).toHaveBeenCalledOnce());
  else
    await vi.waitFor(() => expect(listLocalCollection).toHaveBeenCalledOnce());

  view(false);
  const hiddenEffect = harness.effect as () => () => void;
  cleanup();
  const cleanupHidden = hiddenEffect();
  view(true);
  const shownEffect = harness.effect as () => () => void;
  cleanupHidden();
  const cleanupShown = shownEffect();
  expect(renderToStaticMarkup(view())).toContain(
    "対戦履歴を元に戻しています。",
  );

  if (phase === "sending") request.resolve();
  else
    initialRead.resolve([
      { resourceId: String(row.id), status: "pending", payload: row },
    ]);
  await vi.waitFor(() => {
    expect(renderToStaticMarkup(view())).toContain("復元の送信待ちです。");
    expect(pendingRestore.current).not.toBeNull();
  });
  await vi.waitFor(
    () =>
      expect(renderToStaticMarkup(view())).toContain(
        "対戦履歴を元に戻しました。",
      ),
    { timeout: 3000 },
  );
  expect(pendingRestore.current).toBeNull();
  expect(listTrashHistory.mock.calls[1]?.[0]?.aborted).toBe(true);
  expect(searchHistory).toHaveBeenLastCalledWith({});

  staleTrash.resolve([row]);
  await staleTrash.promise;
  await new Promise(setImmediate);
  const restored = renderToStaticMarkup(view());
  expect(restored).toContain("本人メモ");
  expect(restored).not.toContain("元に戻す");
  cleanupShown();
});

it("再表示後のゴミ箱一覧を、非表示前の遅延した復元照合結果で上書きしない", async () => {
  const { session, row, view, openTrash } = historyFixture();
  const { searchHistory, listTrashHistory, listLocalCollection } = session;
  const staleLive = deferred<ReturnType<typeof historyRow>[]>();
  const staleTrash = deferred<ReturnType<typeof historyRow>[]>();
  let trashReads = 0;
  listTrashHistory.mockImplementation(() => {
    trashReads++;
    if (trashReads === 1) return Promise.resolve([row]);
    if (trashReads === 2) return staleTrash.promise;
    return Promise.resolve([]);
  });
  searchHistory.mockReturnValueOnce(staleLive.promise);
  listLocalCollection
    .mockResolvedValueOnce([
      { resourceId: String(row.id), status: "pending", payload: row },
    ])
    .mockResolvedValue([
      { resourceId: String(row.id), status: "synced", payload: row },
    ]);
  const cleanup = openTrash();
  await vi.waitFor(() =>
    expect(renderToStaticMarkup(view())).toContain("元に戻す"),
  );
  buttonByText(view(), "元に戻す")?.props.onClick?.();
  await vi.waitFor(() =>
    expect(renderToStaticMarkup(view())).toContain("復元の送信待ちです。"),
  );
  await vi.waitFor(
    () => {
      expect(searchHistory).toHaveBeenCalledWith({});
      expect(trashReads).toBe(2);
    },
    { timeout: 2500 },
  );

  view(false);
  const hiddenEffect = harness.effect as () => () => void;
  cleanup();
  const cleanupHidden = hiddenEffect();
  view(true);
  const shownEffect = harness.effect as () => () => void;
  cleanupHidden();
  const cleanupShown = shownEffect();
  await vi.waitFor(() => expect(trashReads).toBe(3));
  await vi.waitFor(() =>
    expect(renderToStaticMarkup(view())).toContain(
      "ゴミ箱に対戦履歴はありません。",
    ),
  );

  staleLive.resolve([]);
  staleTrash.resolve([row]);
  await Promise.all([staleLive.promise, staleTrash.promise]);
  await new Promise(setImmediate);
  const restored = renderToStaticMarkup(view());
  expect(restored).toContain("ゴミ箱に対戦履歴はありません。");
  expect(restored).toContain("復元の送信待ちです。");
  expect(restored).not.toContain(
    "競合したため、上書きせず最新の一覧を再取得しました。",
  );
  cleanupShown();
});

it.each([
  "conflict",
  "expired",
] as const)("送信待ちの再表示後に遅れて返ったゴミ箱検索を、復元照合の%s確定後に反映しない", async (outcome) => {
  const { session, row, view, openTrash } = historyFixture();
  const { searchHistory, listTrashHistory, listLocalCollection } = session;
  const latest = structuredClone(row);
  latest.revision++;
  if (latest.result) latest.result.memo = "他端末の最新メモ";
  const staleTrash = deferred<ReturnType<typeof historyRow>[]>();
  let staleSignal: AbortSignal | undefined;
  let trashReads = 0;
  listTrashHistory.mockImplementation((signal) => {
    trashReads++;
    if (trashReads === 1) return Promise.resolve([row]);
    if (trashReads === 2) {
      staleSignal = signal;
      return staleTrash.promise;
    }
    return Promise.resolve(outcome === "conflict" ? [latest] : []);
  });
  searchHistory.mockResolvedValue([]);
  listLocalCollection
    .mockResolvedValueOnce([
      { resourceId: String(row.id), status: "pending", payload: row },
    ])
    .mockResolvedValue([
      {
        resourceId: String(row.id),
        status: outcome === "conflict" ? "conflict" : "synced",
        payload: row,
      },
    ]);

  const cleanup = openTrash();
  await vi.waitFor(() =>
    expect(renderToStaticMarkup(view())).toContain("元に戻す"),
  );
  buttonByText(view(), "元に戻す")?.props.onClick?.();
  await vi.waitFor(() =>
    expect(renderToStaticMarkup(view())).toContain("復元の送信待ちです。"),
  );

  view(false);
  const hiddenEffect = harness.effect as () => () => void;
  cleanup();
  const cleanupHidden = hiddenEffect();
  view(true);
  const shownEffect = harness.effect as () => () => void;
  cleanupHidden();
  const cleanupShown = shownEffect();
  await vi.waitFor(
    () => expect(trashReads).toBe(outcome === "conflict" ? 3 : 4),
    { timeout: 2500 },
  );
  expect(staleSignal?.aborted).toBe(true);

  staleTrash.resolve([row]);
  await staleTrash.promise;
  await new Promise(setImmediate);
  const html = renderToStaticMarkup(view());
  if (outcome === "conflict") {
    expect(html).toContain(
      "競合したため、上書きせず最新の一覧を再取得しました。",
    );
    expect(html).toContain("他端末の最新メモ");
    expect(html).not.toContain("本人メモ");
  } else {
    expect(html).toContain("復元期限切れのため");
    expect(html).toContain("ゴミ箱に対戦履歴はありません。");
    expect(buttonByText(view(), "元に戻す")).toBeUndefined();
  }
  cleanupShown();
});

it("復元410後の状態確認失敗を保持し、再確認で削除済みなら期限切れにする", async () => {
  const { session, row, view, openTrash } = historyFixture();
  const expired = new Error("collection expired");
  expired.name = "CollectionExpiredError";
  session.searchHistory.mockResolvedValue([]);
  session.listTrashHistory.mockResolvedValueOnce([row]).mockResolvedValue([]);
  session.listLocalCollection.mockResolvedValue([
    { resourceId: String(row.id), status: "conflict", payload: row },
  ]);
  session.reconcileRestoreConflict
    .mockRejectedValueOnce(new Error("state unavailable"))
    .mockRejectedValueOnce(expired);

  const cleanup = openTrash();
  await vi.waitFor(() =>
    expect(renderToStaticMarkup(view())).toContain("元に戻す"),
  );
  buttonByText(view(), "元に戻す")?.props.onClick?.();
  await vi.waitFor(() =>
    expect(renderToStaticMarkup(view())).toContain(
      "復元状態を確認できませんでした。",
    ),
  );
  expect(renderToStaticMarkup(view())).not.toContain("復元期限切れのため");
  expect(session.reconcileRestoreConflict).toHaveBeenCalledOnce();

  buttonByText(view(), "状態を再確認")?.props.onClick?.();
  await vi.waitFor(
    () =>
      expect(renderToStaticMarkup(view())).toContain(
        "復元期限切れのため、この対戦履歴は元に戻せませんでした。",
      ),
    { timeout: 3500 },
  );
  expect(session.restoreCollection).toHaveBeenCalledOnce();
  expect(session.reconcileRestoreConflict).toHaveBeenCalledTimes(2);
  expect(session.searchHistory).toHaveBeenCalledTimes(2);
  expect(session.listTrashHistory).toHaveBeenCalledTimes(3);
  expect(buttonByText(view(), "元に戻す")).toBeUndefined();
  cleanup();
});

it("復元要求410で削除状態を確認したら追加取得せず期限切れにする", async () => {
  const { session, row, view, openTrash } = historyFixture();
  const expired = new Error("collection expired");
  expired.name = "CollectionExpiredError";
  session.searchHistory.mockResolvedValue([]);
  session.listTrashHistory.mockResolvedValueOnce([row]).mockResolvedValue([]);
  session.listLocalCollection.mockResolvedValue([
    { resourceId: String(row.id), status: "conflict", payload: row },
  ]);
  session.reconcileRestoreConflict.mockRejectedValue(expired);

  const cleanup = openTrash();
  await vi.waitFor(() =>
    expect(renderToStaticMarkup(view())).toContain("元に戻す"),
  );
  buttonByText(view(), "元に戻す")?.props.onClick?.();
  await vi.waitFor(() =>
    expect(renderToStaticMarkup(view())).toContain(
      "復元期限切れのため、この対戦履歴は元に戻せませんでした。",
    ),
  );
  expect(buttonByText(view(), "元に戻す")).toBeUndefined();
  expect(session.searchHistory).toHaveBeenCalledTimes(1);
  expect(session.listTrashHistory).toHaveBeenCalledTimes(2);
  cleanup();
});

it("両一覧が空でも追加の通常一覧に対象が見つかれば成功する", async () => {
  const { session, row, view, openTrash } = historyFixture();
  const latest = structuredClone(row);
  latest.revision++;
  if (latest.result) latest.result.memo = "他端末の最新メモ";
  const conflict = new Error("lease conflict");
  conflict.name = "CollectionConflictError";
  session.restoreCollection.mockRejectedValue(conflict);
  session.searchHistory.mockResolvedValueOnce([]).mockResolvedValue([latest]);
  session.listTrashHistory.mockResolvedValueOnce([row]).mockResolvedValue([]);
  session.reconcileRestoreConflict.mockResolvedValue(latest);
  session.listLocalCollection.mockResolvedValue([
    { resourceId: String(row.id), status: "conflict", payload: row },
  ]);

  const cleanup = openTrash();
  await vi.waitFor(() =>
    expect(renderToStaticMarkup(view())).toContain("元に戻す"),
  );
  buttonByText(view(), "元に戻す")?.props.onClick?.();
  await vi.waitFor(() =>
    expect(renderToStaticMarkup(view())).toContain(
      "対戦履歴を元に戻しました。",
    ),
  );
  const html = renderToStaticMarkup(view());
  expect(html).toContain("他端末の最新メモ");
  expect(html).not.toContain("復元期限切れのため");
  expect(session.reconcileRestoreConflict).toHaveBeenCalledTimes(2);
  expect(session.searchHistory).toHaveBeenCalledTimes(2);
  expect(session.listTrashHistory).toHaveBeenCalledTimes(2);
  cleanup();
});

it("両一覧が空でも追加の通常一覧に無ければゴミ箱を再取得して再削除に追従する", async () => {
  const { session, row, view, openTrash } = historyFixture();
  const latest = structuredClone(row);
  latest.revision++;
  if (latest.result) latest.result.memo = "他端末の最新メモ";
  const conflict = new Error("lease conflict");
  conflict.name = "CollectionConflictError";
  session.restoreCollection.mockRejectedValue(conflict);
  session.searchHistory.mockResolvedValue([]);
  session.listTrashHistory
    .mockResolvedValueOnce([row])
    .mockResolvedValueOnce([])
    .mockResolvedValue([latest]);
  session.listLocalCollection.mockResolvedValue([
    { resourceId: String(row.id), status: "conflict", payload: row },
  ]);

  const cleanup = openTrash();
  await vi.waitFor(() =>
    expect(renderToStaticMarkup(view())).toContain("元に戻す"),
  );
  buttonByText(view(), "元に戻す")?.props.onClick?.();
  await vi.waitFor(() =>
    expect(renderToStaticMarkup(view())).toContain(
      "競合したため、上書きせず最新の一覧を再取得しました。",
    ),
  );
  const html = renderToStaticMarkup(view());
  expect(html).toContain("他端末の最新メモ");
  expect(html).not.toContain("復元期限切れのため");
  expect(html).not.toContain("対戦履歴を元に戻しました。");
  expect(session.reconcileRestoreConflict).toHaveBeenCalledOnce();
  expect(session.searchHistory).toHaveBeenCalledTimes(2);
  expect(session.listTrashHistory).toHaveBeenCalledTimes(3);
  cleanup();
});

it("追加のゴミ箱再取得に失敗したら元の一覧を保持する", async () => {
  const { session, row, view, openTrash } = historyFixture();
  const conflict = new Error("lease conflict");
  conflict.name = "CollectionConflictError";
  session.restoreCollection.mockRejectedValue(conflict);
  session.searchHistory.mockResolvedValue([]);
  session.listTrashHistory
    .mockResolvedValueOnce([row])
    .mockResolvedValueOnce([])
    .mockRejectedValueOnce(new Error("offline"));
  session.listLocalCollection.mockResolvedValue([
    { resourceId: String(row.id), status: "conflict", payload: row },
  ]);

  const cleanup = openTrash();
  await vi.waitFor(() =>
    expect(renderToStaticMarkup(view())).toContain("元に戻す"),
  );
  buttonByText(view(), "元に戻す")?.props.onClick?.();
  await vi.waitFor(() =>
    expect(renderToStaticMarkup(view())).toContain(
      "復元後の一覧を取得できませんでした。",
    ),
  );
  const failed = renderToStaticMarkup(view());
  expect(failed).toContain("本人メモ");
  expect(failed).not.toContain("対戦履歴を元に戻しました。");
  expect(session.listTrashHistory).toHaveBeenCalledTimes(3);
  cleanup();
});

it.each([
  "initial",
  "additional",
] as const)("復元後の最終照合payloadを%s経路の対象行へ反映する", async (path) => {
  const { session, row, view, openTrash } = historyFixture();
  const latest = structuredClone(row);
  latest.revision++;
  if (latest.result) latest.result.memo = "照合後の最新メモ";
  session.searchHistory
    .mockResolvedValueOnce(path === "initial" ? [row] : [])
    .mockResolvedValue([row]);
  session.listTrashHistory.mockResolvedValueOnce([row]).mockResolvedValue([]);
  session.listLocalCollection.mockResolvedValue([]);
  session.reconcileRestoreConflict.mockResolvedValue(latest);

  const cleanup = openTrash();
  await vi.waitFor(() =>
    expect(renderToStaticMarkup(view())).toContain("元に戻す"),
  );
  buttonByText(view(), "元に戻す")?.props.onClick?.();
  await vi.waitFor(() =>
    expect(renderToStaticMarkup(view())).toContain(
      "対戦履歴を元に戻しました。",
    ),
  );
  const html = renderToStaticMarkup(view());
  expect(html).toContain("照合後の最新メモ");
  expect(html).not.toContain("本人メモ");
  expect(session.reconcileRestoreConflict).toHaveBeenCalledOnce();
  cleanup();
});

it("409後の状態照合失敗でもゴミ箱に残る対象を保持し、再確認で再送しない", async () => {
  const { session, row, view, openTrash } = historyFixture();
  const conflict = new Error("lease conflict");
  conflict.name = "CollectionConflictError";
  session.restoreCollection.mockRejectedValue(conflict);
  session.searchHistory.mockResolvedValue([row]);
  session.listTrashHistory
    .mockResolvedValueOnce([row])
    .mockResolvedValueOnce([row])
    .mockResolvedValue([]);
  session.listLocalCollection.mockResolvedValue([
    { resourceId: String(row.id), status: "conflict", payload: row },
  ]);
  session.reconcileRestoreConflict
    .mockRejectedValueOnce(new Error("state unavailable"))
    .mockResolvedValue(row);

  const cleanup = openTrash();
  await vi.waitFor(() =>
    expect(renderToStaticMarkup(view())).toContain("元に戻す"),
  );
  buttonByText(view(), "元に戻す")?.props.onClick?.();
  await vi.waitFor(() =>
    expect(renderToStaticMarkup(view())).toContain(
      "復元状態を確認できませんでした。",
    ),
  );
  expect(buttonByText(view(), "状態を再確認")).toBeDefined();
  expect(session.restoreCollection).toHaveBeenCalledOnce();

  buttonByText(view(), "状態を再確認")?.props.onClick?.();
  await vi.waitFor(
    () =>
      expect(renderToStaticMarkup(view())).toContain(
        "対戦履歴を元に戻しました。",
      ),
    { timeout: 3500 },
  );
  expect(session.restoreCollection).toHaveBeenCalledOnce();
  cleanup();
});

it("通常一覧だけで照合した状態APIが削除状態なら410を成功にしない", async () => {
  const { session, row, view, openTrash } = historyFixture();
  const expired = new Error("collection expired");
  expired.name = "CollectionExpiredError";
  session.restoreCollection.mockRejectedValue(expired);
  session.searchHistory.mockResolvedValue([row]);
  session.listTrashHistory.mockResolvedValueOnce([row]).mockResolvedValue([]);
  session.listLocalCollection.mockResolvedValue([
    { resourceId: String(row.id), status: "trashed", payload: row },
  ]);
  session.reconcileRestoreConflict.mockResolvedValue(false);

  const cleanup = openTrash();
  await vi.waitFor(() =>
    expect(renderToStaticMarkup(view())).toContain("元に戻す"),
  );
  buttonByText(view(), "元に戻す")?.props.onClick?.();
  await vi.waitFor(() =>
    expect(renderToStaticMarkup(view())).toContain(
      "復元期限切れのため、この対戦履歴は元に戻せませんでした。",
    ),
  );
  const html = renderToStaticMarkup(view());
  expect(html).not.toContain("対戦履歴を元に戻しました。");
  expect(buttonByText(view(), "元に戻す")).toBeUndefined();
  expect(session.reconcileRestoreConflict).toHaveBeenCalledOnce();
  cleanup();
});

it("期限切れを確定しても再取得したゴミ箱一覧を表示する", async () => {
  const { session, row, view, openTrash } = historyFixture();
  const other = historyAnalysisBattles()[1];
  if (!other?.result) throw new Error("missing fixture result");
  other.result.memo = "別端末で移動した履歴";
  session.searchHistory.mockResolvedValue([]);
  session.listTrashHistory
    .mockResolvedValueOnce([row])
    .mockResolvedValueOnce([])
    .mockResolvedValue([other]);

  const cleanup = openTrash();
  await vi.waitFor(() =>
    expect(renderToStaticMarkup(view())).toContain("元に戻す"),
  );
  buttonByText(view(), "元に戻す")?.props.onClick?.();
  await vi.waitFor(() =>
    expect(renderToStaticMarkup(view())).toContain(
      "復元期限切れのため、この対戦履歴は元に戻せませんでした。",
    ),
  );
  const html = renderToStaticMarkup(view());
  expect(html).toContain("別端末で移動した履歴");
  expect(html).not.toContain("本人メモ");
  expect(session.listTrashHistory).toHaveBeenCalledTimes(3);
  cleanup();
});

it("ローカル記録がない復元競合も再照合で削除済みなら成功にしない", async () => {
  const { session, row, view, openTrash } = historyFixture();
  const conflict = new Error("lease conflict");
  conflict.name = "CollectionConflictError";
  session.restoreCollection.mockRejectedValue(conflict);
  session.searchHistory.mockResolvedValue([row]);
  session.listTrashHistory.mockResolvedValueOnce([row]).mockResolvedValue([]);
  session.reconcileRestoreConflict.mockResolvedValue(false);

  const cleanup = openTrash();
  await vi.waitFor(() =>
    expect(renderToStaticMarkup(view())).toContain("元に戻す"),
  );
  buttonByText(view(), "元に戻す")?.props.onClick?.();
  await vi.waitFor(() =>
    expect(renderToStaticMarkup(view())).toContain(
      "対戦履歴を復元できませんでした。",
    ),
  );
  const html = renderToStaticMarkup(view());
  expect(html).not.toContain("対戦履歴を元に戻しました。");
  expect(session.reconcileRestoreConflict).toHaveBeenCalledWith(
    String(row.id),
    "battle",
  );
  cleanup();
});

it("復元後に通常履歴にもゴミ箱にも無ければ期限切れを表示する", async () => {
  const { session, row, view, openTrash } = historyFixture();
  const { searchHistory, listTrashHistory, restoreCollection } = session;
  listTrashHistory.mockResolvedValueOnce([row]).mockResolvedValueOnce([]);
  searchHistory.mockResolvedValue([]);
  const cleanup = openTrash();
  await vi.waitFor(() =>
    expect(renderToStaticMarkup(view())).toContain("元に戻す"),
  );
  buttonByText(view(), "元に戻す")?.props.onClick?.();
  await vi.waitFor(() =>
    expect(renderToStaticMarkup(view())).toContain("復元期限切れのため"),
  );
  const expired = renderToStaticMarkup(view());
  expect(expired).toContain("ゴミ箱に対戦履歴はありません。");
  expect(expired).not.toContain("本人メモ");
  expect(restoreCollection).toHaveBeenCalledWith(
    String(row.id),
    "battle",
    row.revision,
  );
  expect(searchHistory).toHaveBeenLastCalledWith({});
  expect(listTrashHistory).toHaveBeenCalledTimes(3);
  cleanup();
});

it("復元時に競合したら上書きせず再取得した最新のゴミ箱一覧を表示する", async () => {
  for (const inLive of [false, true]) {
    const { session, row, view, openTrash } = historyFixture();
    const { searchHistory, listTrashHistory, restoreCollection } = session;
    const latest = structuredClone(row);
    latest.revision++;
    if (latest.result) latest.result.memo = "他端末の最新メモ";
    listTrashHistory
      .mockResolvedValueOnce([row])
      .mockResolvedValueOnce([latest]);
    searchHistory.mockResolvedValueOnce(inLive ? [row] : []);
    restoreCollection.mockRejectedValue(new Error("conflict"));
    const cleanup = openTrash();
    await vi.waitFor(() =>
      expect(renderToStaticMarkup(view())).toContain("元に戻す"),
    );
    buttonByText(view(), "元に戻す")?.props.onClick?.();
    await vi.waitFor(() =>
      expect(renderToStaticMarkup(view())).toContain(
        "競合したため、上書きせず最新の一覧を再取得しました。",
      ),
    );
    const conflicted = renderToStaticMarkup(view());
    expect(conflicted).toContain("他端末の最新メモ");
    expect(conflicted).not.toContain("本人メモ");
    expect(conflicted).not.toContain("対戦履歴を元に戻しました。");
    expect(searchHistory).toHaveBeenLastCalledWith({});
    expect(listTrashHistory).toHaveBeenCalledTimes(2);
    expect(restoreCollection).toHaveBeenCalledOnce();
    cleanup();
  }
});

it.each([
  false,
  true,
])("復元の編集権取得409を競合として扱い、通常状態=%sなら最新一覧で成功する", async (inLive) => {
  const { session, row, view, openTrash } = historyFixture();
  const latest = structuredClone(row);
  latest.revision++;
  if (latest.result) latest.result.memo = "他端末の最新メモ";
  session.listTrashHistory
    .mockResolvedValueOnce([row])
    .mockResolvedValue(inLive ? [] : [latest]);
  session.searchHistory.mockResolvedValue(inLive ? [latest] : []);
  session.reconcileRestoreConflict.mockResolvedValue(latest);
  const conflict = new Error("lease conflict");
  conflict.name = "CollectionConflictError";
  session.restoreCollection.mockRejectedValue(conflict);
  const cleanup = openTrash();
  await vi.waitFor(() =>
    expect(renderToStaticMarkup(view())).toContain("元に戻す"),
  );
  buttonByText(view(), "元に戻す")?.props.onClick?.();
  await vi.waitFor(() =>
    expect(renderToStaticMarkup(view())).toContain(
      inLive
        ? "対戦履歴を元に戻しました。"
        : "競合したため、上書きせず最新の一覧を再取得しました。",
    ),
  );
  expect(renderToStaticMarkup(view())).toContain("他端末の最新メモ");
  expect(session.restoreCollection).toHaveBeenCalledOnce();
  cleanup();
});

it("復元競合は一覧取得後に再照合し、解消できなければ元の一覧を保って成功にしない", async () => {
  for (const outcome of ["live", false, "error"] as const) {
    const { session, row, view, openTrash } = historyFixture();
    const { searchHistory, listTrashHistory, listLocalCollection } = session;
    listTrashHistory.mockResolvedValueOnce([row]).mockResolvedValueOnce([]);
    searchHistory.mockResolvedValue([row]);
    listLocalCollection.mockResolvedValue([
      { resourceId: String(row.id), status: "conflict", payload: row },
    ]);
    session.restoreCollection.mockRejectedValue(new Error("conflict"));
    session.reconcileRestoreConflict.mockResolvedValueOnce(false);
    if (outcome === "error")
      session.reconcileRestoreConflict.mockRejectedValueOnce(
        new Error("state unavailable"),
      );
    else
      session.reconcileRestoreConflict.mockResolvedValueOnce(
        outcome === "live" ? row : outcome,
      );
    const cleanup = openTrash();
    await vi.waitFor(() =>
      expect(renderToStaticMarkup(view())).toContain("元に戻す"),
    );
    buttonByText(view(), "元に戻す")?.props.onClick?.();
    await vi.waitFor(() =>
      expect(renderToStaticMarkup(view())).toContain(
        outcome === "live"
          ? "対戦履歴を元に戻しました。"
          : outcome === "error"
            ? "復元状態を確認できませんでした。"
            : "対戦履歴を復元できませんでした。",
      ),
    );
    expect(session.reconcileRestoreConflict).toHaveBeenCalledTimes(2);
    const html = renderToStaticMarkup(view());
    expect(html.includes("対戦履歴を元に戻しました。")).toBe(
      outcome === "live",
    );
    if (outcome !== "live") {
      expect(html).toContain("本人メモ");
      expect(buttonByText(view(), "元に戻す")?.props.disabled).toBe(
        outcome === "error",
      );
      expect(buttonByText(view(), "状態を再確認") !== undefined).toBe(
        outcome === "error",
      );
    }
    cleanup();
  }
});

it("編集権取得の410は対象の消失後に期限切れ、一般失敗は復元失敗として表示する", async () => {
  for (const mode of ["expired", "failed"] as const) {
    const { session, row, view, openTrash } = historyFixture();
    const { searchHistory, listTrashHistory, restoreCollection } = session;
    listTrashHistory.mockResolvedValueOnce([row]).mockResolvedValueOnce([]);
    searchHistory.mockResolvedValue([]);
    const error = new Error(
      mode === "expired" ? "collection expired" : "lease unavailable",
    );
    if (mode === "expired") error.name = "CollectionExpiredError";
    restoreCollection.mockRejectedValue(error);
    const cleanup = openTrash();
    await vi.waitFor(() =>
      expect(renderToStaticMarkup(view())).toContain("元に戻す"),
    );
    buttonByText(view(), "元に戻す")?.props.onClick?.();
    await vi.waitFor(() =>
      expect(renderToStaticMarkup(view())).toContain(
        mode === "expired"
          ? "復元期限切れのため"
          : "対戦履歴を復元できませんでした。",
      ),
    );
    const html = renderToStaticMarkup(view());
    expect(html.includes("復元期限切れのため")).toBe(mode === "expired");
    cleanup();
  }
});

it("復元後の再取得に失敗したら元の一覧を保持して再試行を案内する", async () => {
  const { session, row, view, openTrash } = historyFixture();
  const { searchHistory, listTrashHistory } = session;
  listTrashHistory
    .mockResolvedValueOnce([row])
    .mockRejectedValueOnce(new Error("offline"));
  searchHistory.mockResolvedValueOnce([row]);
  const cleanup = openTrash();
  await vi.waitFor(() =>
    expect(renderToStaticMarkup(view())).toContain("元に戻す"),
  );
  buttonByText(view(), "元に戻す")?.props.onClick?.();
  await vi.waitFor(() =>
    expect(renderToStaticMarkup(view())).toContain("元の一覧を保持しています"),
  );
  const failed = renderToStaticMarkup(view());
  expect(failed).toContain("本人メモ");
  expect(failed).toContain("再試行してください");
  expect(buttonByText(view(), "元に戻す")?.props.disabled).toBe(false);
  expect(searchHistory).toHaveBeenLastCalledWith({});
  expect(listTrashHistory).toHaveBeenCalledTimes(2);
  cleanup();
});

it("復元後の再取得結果はabort・非表示・generation・owner変化後に反映しない", async () => {
  for (const stale of ["abort", "hidden", "generation", "owner"] as const) {
    const { page, row, session, view, openTrash } = historyFixture();
    session.listTrashHistory
      .mockResolvedValueOnce([row])
      .mockResolvedValueOnce([]);
    session.searchHistory.mockResolvedValueOnce([row]);
    const restore = deferred<void>();
    session.restoreCollection.mockReturnValue(restore.promise);
    const cleanup = openTrash();
    await vi.waitFor(() =>
      expect(renderToStaticMarkup(view())).toContain("元に戻す"),
    );
    buttonByText(view(), "元に戻す")?.props.onClick?.();
    if (stale === "abort") cleanup();
    if (stale === "hidden") {
      page.hidden = true;
      page.dispatchEvent(new Event("visibilitychange"));
    }
    if (stale === "generation") session.generation++;
    if (stale === "owner") session.owner = "bob";
    restore.resolve();
    await vi.waitFor(() =>
      expect(renderToStaticMarkup(view())).not.toContain(
        "対戦履歴を元に戻しています。",
      ),
    );
    const html = renderToStaticMarkup(view());
    expect(html).not.toContain("対戦履歴を元に戻しました。");
    expect(html).not.toContain("上書きせず最新の一覧を再取得しました。");
    expect(html).not.toContain("復元期限切れのため");
    expect(session.searchHistory).not.toHaveBeenCalled();
    expect(session.listTrashHistory).toHaveBeenCalledTimes(1);
    cleanup();
  }
});

it("ゴミ箱一覧はabort・画面非表示・generation・owner変化後の結果を反映しない", async () => {
  for (const stale of ["abort", "hidden", "generation", "owner"] as const) {
    const { page, row, session, view, openTrash } = historyFixture();
    const pending = deferred<ReturnType<typeof historyRow>[]>();
    const { listTrashHistory } = session;
    listTrashHistory.mockReturnValue(pending.promise);
    const cleanup = openTrash();
    const signal = listTrashHistory.mock.calls[0]?.[0];
    if (stale === "abort") cleanup();
    if (stale === "hidden") {
      page.hidden = true;
      page.dispatchEvent(new Event("visibilitychange"));
    }
    if (stale === "generation") session.generation++;
    if (stale === "owner") session.owner = "bob";
    pending.resolve([row]);
    await pending.promise;
    await new Promise(setImmediate);
    expect(renderToStaticMarkup(view())).not.toContain("本人メモ");
    if (stale === "hidden" || stale === "abort")
      expect(signal?.aborted).toBe(true);
    cleanup();
  }
});

it("本人の対戦分析を構築版で切り替え、勝率・選出率・遭遇結果を表示する", () => {
  harness.slots = [];
  const battles = historyAnalysisBattles();
  const view = () => {
    harness.cursor = 0;
    return HistoryAnalysis({ battles });
  };
  let tree = view();
  let html = renderToStaticMarkup(tree);
  expect(html).toContain('aria-label="本人の対戦分析"');
  expect(html).toContain("勝率: 50%（1/2）");
  expect(html).toContain("第1枠: 50%（1/2）");
  expect(html).toContain("第2枠: 50%（1/2）");
  expect(html).toContain(
    "bulbasaur・charizard・mew・pikachu・snorlax・squirtle：2件",
  );
  expect(html).not.toContain("mewtwo");
  const select = descendants(tree).find(
    (element) => element.type === "select",
  ) as ReactElement<{
    onChange?: (event: { target: { value: string } }) => void;
  }>;
  const options = descendants(select).filter(
    (element) => element.type === "option",
  ) as ReactElement<{ value?: string }>[];
  expect(options).toHaveLength(2);
  select.props.onChange?.({
    target: { value: options[1]?.props.value ?? "" },
  });
  tree = view();
  html = renderToStaticMarkup(tree);
  expect(html).toContain("勝率: 記録なし（0/0）");
  expect(html).not.toContain("勝率: 50%");
  expect(html).toContain("第1枠: 100%（1/1）");
  expect(html).toContain("第1枠・第2枠: 1回、100%（1/1）");
  expect(html).toContain("squirtle：2件");
});

it("本人の対戦分析と最新環境の比較候補を構築版に合わせて更新する", () => {
  harness.slots = [];
  const battles = historyAnalysisBattles();
  const later = battles.find((battle) => battle.partyRevision === 1);
  const laterSlot = later?.own[0];
  if (!laterSlot) throw new Error("Missing later build slot");
  laterSlot.speciesId = showdownIdSchema.parse("own3");
  if (laterSlot.startBuild)
    laterSlot.startBuild.speciesId = laterSlot.speciesId;
  const view = () => {
    harness.cursor = 0;
    return HistoryAnalysis({ battles });
  };
  const selectByLabel = (tree: unknown, label: string) =>
    descendants(tree).find(
      (element) =>
        element.type === "select" &&
        (element.props as { "aria-label"?: string })["aria-label"] === label,
    ) as
      | ReactElement<{
          value?: string;
          onChange?: (event: { target: { value: string } }) => void;
        }>
      | undefined;

  let tree = view();
  const html = renderToStaticMarkup(tree);
  expect(html).toContain("最新環境との比較");
  expect(html).toContain("環境統計を取得中");
  const build = selectByLabel(tree, "構築版");
  const initialCandidate = selectByLabel(tree, "環境比較対象");
  if (!build || !initialCandidate)
    throw new Error("Missing history comparison selectors");
  const buildOptions = descendants(build).filter(
    (element) => element.type === "option",
  ) as ReactElement<{ value?: string }>[];
  const initialOptions = descendants(initialCandidate).filter(
    (element) => element.type === "option",
  ) as ReactElement<{ value?: string; children?: unknown }>[];
  expect(initialCandidate.props.value).toBe("own1");
  expect(initialOptions[0]?.props.children).toBe("第1枠: own1");
  expect(renderToStaticMarkup(initialCandidate)).toContain("bulbasaur");

  initialCandidate.props.onChange?.({ target: { value: "bulbasaur" } });
  tree = view();
  const sharedCandidate = selectByLabel(tree, "環境比較対象");
  if (!sharedCandidate)
    throw new Error("Missing shared history comparison selector");
  expect(sharedCandidate.props.value).toBe("bulbasaur");

  const buildBefore = selectByLabel(tree, "構築版");
  if (!buildBefore) throw new Error("Missing build selector");
  buildBefore.props.onChange?.({
    target: { value: buildOptions[1]?.props.value ?? "" },
  });
  tree = view();
  const retainedCandidate = selectByLabel(tree, "環境比較対象");
  if (!retainedCandidate)
    throw new Error("Missing retained history comparison selector");
  expect(retainedCandidate.props.value).toBe("bulbasaur");

  const switchedBuild = selectByLabel(tree, "構築版");
  if (!switchedBuild) throw new Error("Missing switched build selector");
  switchedBuild.props.onChange?.({
    target: { value: buildOptions[0]?.props.value ?? "" },
  });
  tree = view();
  const restoredCandidate = selectByLabel(tree, "環境比較対象");
  if (!restoredCandidate)
    throw new Error("Missing restored history comparison selector");
  restoredCandidate.props.onChange?.({ target: { value: "own1" } });
  tree = view();
  const removedCandidate = selectByLabel(tree, "環境比較対象");
  if (!removedCandidate)
    throw new Error("Missing removed history comparison selector");
  expect(removedCandidate.props.value).toBe("own1");

  const finalBuild = selectByLabel(tree, "構築版");
  if (!finalBuild) throw new Error("Missing final build selector");
  finalBuild.props.onChange?.({
    target: { value: buildOptions[1]?.props.value ?? "" },
  });
  tree = view();
  const updatedCandidate = selectByLabel(tree, "環境比較対象");
  if (!updatedCandidate)
    throw new Error("Missing updated history comparison selector");
  const updatedOptions = descendants(updatedCandidate).filter(
    (element) => element.type === "option",
  ) as ReactElement<{ children?: unknown }>[];
  expect(updatedCandidate.props.value).toBe("own3");
  expect(updatedOptions[0]?.props.children).toBe("第1枠: own3");
  expect(renderToStaticMarkup(updatedCandidate)).toContain("bulbasaur");
});

it("履歴の環境統計が認証失効を返した場合だけセッションを隠し、統計取得の失敗では本人の対戦分析を保持する", async () => {
  const page = Object.assign(new EventTarget(), { hidden: false });
  vi.stubGlobal("document", page);
  vi.stubGlobal("window", { addEventListener() {}, removeEventListener() {} });
  const battles = historyAnalysisBattles();
  for (const { status, hidden } of [
    { status: 401, hidden: true },
    { status: 403, hidden: true },
    { status: 503, hidden: false },
    { status: 200, hidden: false },
  ]) {
    harness.slots = [];
    const session = {
      generation: 0,
      hide: vi.fn(),
      searchHistory: vi.fn().mockResolvedValue(battles),
    } as unknown as SyncSession & { hide: ReturnType<typeof vi.fn> };
    const fetchMock = vi
      .fn()
      .mockResolvedValue(
        status === 200 ? Response.json({}) : new Response(null, { status }),
      );
    vi.stubGlobal("fetch", fetchMock);
    const view = () => {
      harness.cursor = 0;
      return renderToStaticMarkup(BattleHistory({ session, visible: true }));
    };
    expect(view()).toContain("対戦履歴を取得中");
    const cleanupSearch = harness.effect?.() as () => void;
    await vi.waitFor(() => expect(view()).toContain("本人の対戦分析"));
    const cleanupMeta = harness.effect?.() as () => void;
    if (hidden)
      await vi.waitFor(() => expect(session.hide).toHaveBeenCalledTimes(1));
    else
      await vi.waitFor(() =>
        expect(view()).toContain("環境統計は利用できません"),
      );
    expect(view()).toContain("勝率: 50%（1/2）");
    if (!hidden) expect(session.hide).not.toHaveBeenCalled();
    cleanupMeta();
    cleanupSearch();
  }
});

it("履歴の環境統計はセッション世代または所有者が変わった後の認証失効ではセッションを隠さない", async () => {
  for (const stale of ["generation", "owner"] as const) {
    harness.slots = [];
    const page = Object.assign(new EventTarget(), { hidden: false });
    vi.stubGlobal("document", page);
    vi.stubGlobal("window", {
      addEventListener() {},
      removeEventListener() {},
    });
    let resolve!: (response: Response) => void;
    vi.stubGlobal(
      "fetch",
      vi.fn().mockReturnValue(
        new Promise<Response>((finish) => {
          resolve = finish;
        }),
      ),
    );
    const sessionState = {
      generation: 0,
      owner: "alice",
      hide: vi.fn(),
      searchHistory: vi.fn().mockResolvedValue(historyAnalysisBattles()),
    };
    const session = sessionState as unknown as SyncSession;
    const view = () => {
      harness.cursor = 0;
      return renderToStaticMarkup(BattleHistory({ session, visible: true }));
    };
    view();
    const cleanupSearch = harness.effect?.() as () => void;
    await vi.waitFor(() => expect(view()).toContain("本人の対戦分析"));
    const cleanupMeta = harness.effect?.() as () => void;
    if (stale === "generation") sessionState.generation++;
    else sessionState.owner = "bob";
    resolve(new Response(null, { status: 403 }));
    await vi.waitFor(() =>
      expect(view()).toContain("環境統計は利用できません"),
    );
    expect(sessionState.hide).not.toHaveBeenCalled();
    cleanupMeta();
    cleanupSearch();
  }
});

it("履歴の環境統計は種族を切り替える前の要求が返した認証失効を無視する", async () => {
  harness.slots = [];
  const first = deferred<Response>();
  const second = deferred<Response>();
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise),
  );
  const lost = vi.fn();
  const view = (speciesId: string) => {
    harness.cursor = 0;
    return MetaLookup({ speciesId, onAuthenticationLost: lost });
  };
  view("own1");
  const cleanupFirst = harness.effect?.() as () => void;
  cleanupFirst();
  view("bulbasaur");
  const cleanupSecond = harness.effect?.() as () => void;
  first.resolve(new Response(null, { status: 401 }));
  await Promise.resolve();
  await Promise.resolve();
  expect(lost).not.toHaveBeenCalled();
  second.resolve(new Response(null, { status: 503 }));
  await vi.waitFor(() =>
    expect(renderToStaticMarkup(view("bulbasaur"))).toContain(
      "環境統計は利用できません",
    ),
  );
  expect(lost).not.toHaveBeenCalled();
  cleanupSecond();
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

it("新規個体の作成競合でも候補を取得できる編集画面に入力を渡す", async () => {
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
  harness.notify({ status: "ready", conflicts: 1, blocked: 0, pending: 0 });
  const local = {
    kind: "individual",
    id: "draft",
    build: { speciesId: "alpha", abilityId: "first" },
  };
  harness.session.conflicts.mockResolvedValue([]);
  harness.session.collectionOperationConflicts.mockResolvedValue([
    { operation: "create", mutationId: "create", local, httpStatus: 404 },
  ]);
  await comparisonButton(render())?.props.onClick();
  const conflict = descendants(render()).find(
    (child) =>
      typeof child.type === "function" && child.type.name === "CreateConflict",
  );
  if (!conflict || typeof conflict.type !== "function")
    throw new Error("作成競合が表示されません");
  const editor = descendants(
    (conflict.type as (props: unknown) => ReactElement)(conflict.props),
  ).find((child) => child.type === CollectionCatalogEditor);
  expect(editor?.props).toMatchObject({
    session: harness.session,
    value: local,
  });
  expect(editor?.props).not.toHaveProperty("onRulesetIdChange");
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

it("所有者切替で履歴JSONと自由計算の未保存状態を解除し、対戦の回収確認までは更新を許可しない", async () => {
  vi.stubGlobal("window", {
    addEventListener() {},
    removeEventListener() {},
    setInterval(callback: () => void) {
      harness.timer = callback;
    },
    clearInterval() {},
  });
  vi.stubGlobal("BroadcastChannel", undefined);
  vi.stubEnv("MODE", "private-trial");
  harness.slots = [];
  harness.session.owner = "poke-ciel-private-trial";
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
    (child) => child.type === FreeCalculation,
  ) as ReactElement<{ onUnsaved: (value: boolean) => void }>;
  const history = children.find((child) => child.type === BattleHistory) as
    | ReactElement<{
        onImportState: (
          state: HistoryImportState,
          generation: number,
          owner: string | null,
        ) => void;
        onCalculationUnsaved?: (
          value: boolean,
          generation: number,
          owner: string | null,
        ) => void;
      }>
    | undefined;
  if (!history) throw new Error("Missing BattleHistory");
  if (!history.props.onCalculationUnsaved)
    throw new Error("Missing history calculation safety callback");
  const historyCalculation = history.props.onCalculationUnsaved;
  const generation = harness.session.generation;
  const candidate: HistoryImportState = {
    preview: { count: 1, rawText: "{}" },
    failure: null,
    importing: true,
  };
  const ready = () =>
    harness.notify({ status: "ready", pending: 0, conflicts: 0, blocked: 0 });
  expect(safety).toHaveBeenLastCalledWith(true);
  history.props.onImportState(candidate, generation, "poke-ciel-private-trial");
  expect(safety).toHaveBeenLastCalledWith(false);
  history.props.onImportState(
    emptyHistoryImportState,
    generation,
    "poke-ciel-private-trial",
  );
  expect(safety).toHaveBeenLastCalledWith(true);
  historyCalculation(true, generation + 1, "poke-ciel-private-trial");
  expect(safety).toHaveBeenLastCalledWith(true);
  historyCalculation(true, generation, "other-owner");
  expect(safety).toHaveBeenLastCalledWith(true);
  historyCalculation(true, generation, "poke-ciel-private-trial");
  expect(safety).toHaveBeenLastCalledWith(false);
  historyCalculation(false, generation + 1, "poke-ciel-private-trial");
  expect(safety).toHaveBeenLastCalledWith(false);
  historyCalculation(false, generation, "other-owner");
  expect(safety).toHaveBeenLastCalledWith(false);
  historyCalculation(false, generation, "poke-ciel-private-trial");
  expect(safety).toHaveBeenLastCalledWith(true);
  historyCalculation(true, generation, "poke-ciel-private-trial");
  history.props.onImportState(candidate, generation, "poke-ciel-private-trial");
  expect(safety).toHaveBeenLastCalledWith(false);
  historyCalculation(false, generation, "poke-ciel-private-trial");
  expect(safety).toHaveBeenLastCalledWith(false);
  history.props.onImportState(
    emptyHistoryImportState,
    generation,
    "poke-ciel-private-trial",
  );
  expect(safety).toHaveBeenLastCalledWith(true);
  calculation.props.onUnsaved(true);
  expect(safety).toHaveBeenLastCalledWith(false);
  calculation.props.onUnsaved(false);
  ready();
  expect(safety).toHaveBeenLastCalledWith(true);
  historyCalculation(true, generation, "poke-ciel-private-trial");
  history.props.onImportState(candidate, generation, "poke-ciel-private-trial");
  expect(safety).toHaveBeenLastCalledWith(false);
  harness.notify({ status: "signed_out" });
  harness.session.generation = generation + 1;
  harness.session.owner = "bob";
  harness.notify({ status: "ready", pending: 0, conflicts: 0, blocked: 0 });
  expect(safety).toHaveBeenLastCalledWith(false);
  historyCalculation(true, generation, "poke-ciel-private-trial");
  history.props.onImportState(candidate, generation, "poke-ciel-private-trial");
  const nextTicks = harness.session.tick.mock.calls.length;
  harness.timer();
  await vi.waitFor(() =>
    expect(harness.session.tick.mock.calls.length).toBeGreaterThanOrEqual(
      nextTicks + 2,
    ),
  );
  harness.notify({ status: "ready", pending: 0, conflicts: 0, blocked: 0 });
  expect(safety).toHaveBeenLastCalledWith(true);
  historyCalculation(true, generation, "poke-ciel-private-trial");
  history.props.onImportState(candidate, generation, "poke-ciel-private-trial");
  expect(safety).toHaveBeenLastCalledWith(true);
  cleanup?.();
});

it("同期側が取り消した更新許可は履歴状態の解除で復活させず、次のreadyまで保持する", async () => {
  vi.stubGlobal("window", {
    addEventListener() {},
    removeEventListener() {},
    setInterval(callback: () => void) {
      harness.timer = callback;
    },
    clearInterval() {},
  });
  vi.stubGlobal("BroadcastChannel", undefined);
  vi.stubEnv("MODE", "private-trial");
  harness.slots = [];
  harness.session.generation = 0;
  harness.session.owner = "poke-ciel-private-trial";
  const ticks = harness.session.tick.mock.calls.length;
  const safety = vi.fn();
  render(safety);
  const cleanup = harness.effect?.();
  await vi.waitFor(() =>
    expect(harness.session.tick.mock.calls.length).toBeGreaterThanOrEqual(
      ticks + 2,
    ),
  );
  const ready = () =>
    harness.notify({ status: "ready", pending: 0, conflicts: 0, blocked: 0 });
  ready();
  const history = () =>
    descendants(render(safety)).find((child) => child.type === BattleHistory) as
      | ReactElement<{
          onImportState: (
            state: HistoryImportState,
            generation: number,
            owner: string | null,
          ) => void;
          onCalculationUnsaved?: (
            value: boolean,
            generation: number,
            owner: string | null,
          ) => void;
        }>
      | undefined;
  const generation = harness.session.generation;
  const owner = "poke-ciel-private-trial";
  const candidate: HistoryImportState = {
    preview: { count: 1, rawText: "{}" },
    failure: null,
    importing: false,
  };
  const historyCalculation = history()?.props.onCalculationUnsaved;
  if (!historyCalculation) throw new Error("Missing history safety callback");

  expect(safety).toHaveBeenLastCalledWith(true);
  historyCalculation(true, generation, owner);
  expect(safety).toHaveBeenLastCalledWith(false);
  historyCalculation(false, generation, owner);
  expect(safety).toHaveBeenLastCalledWith(true);
  historyCalculation(true, generation, owner);
  harness.unsafe();
  historyCalculation(false, generation, owner);
  expect(safety).toHaveBeenLastCalledWith(false);
  expect(renderToStaticMarkup(render(safety))).toContain("未同期 0 件");

  ready();
  history()?.props.onImportState(candidate, generation, owner);
  expect(safety).toHaveBeenLastCalledWith(false);
  harness.unsafe();
  history()?.props.onImportState(emptyHistoryImportState, generation, owner);
  expect(safety).toHaveBeenLastCalledWith(false);

  ready();
  history()?.props.onImportState(
    { ...emptyHistoryImportState, preview: "reading" },
    generation,
    owner,
  );
  expect(safety).toHaveBeenLastCalledWith(false);
  history()?.props.onImportState(emptyHistoryImportState, generation, owner);
  expect(safety).toHaveBeenLastCalledWith(true);
  cleanup?.();
});
