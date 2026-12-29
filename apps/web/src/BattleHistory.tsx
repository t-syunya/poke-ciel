import { useCallback, useEffect, useRef, useState } from "react";
import { createBattleEditor } from "../../../packages/domain/src/battle-editor";
import { exportHistoryCsv } from "../../../packages/history/src/export-csv.ts";
import { exportHistoryJson } from "../../../packages/history/src/export-json.ts";
import {
  HISTORY_JSON_MAX_BYTES,
  parseHistoryJson,
} from "../../../packages/history/src/import-json.ts";
import type { HistoryFilter } from "../../../packages/history/src/search.ts";
import type { SyncSession } from "../../../packages/sync/src/session.mjs";
import { openBattleLocal } from "./battleLocal";
import { HistoryAnalysis } from "./HistoryAnalysis";
import { HistoryCalculation } from "./HistoryCalculation";

type History = Awaited<ReturnType<SyncSession["searchHistory"]>>;
type BattleDraft = Awaited<ReturnType<SyncSession["loadBattle"]>>;
type RestoreStatus =
  | "idle"
  | "restoring"
  | "pending"
  | "success"
  | "expired"
  | "conflict"
  | "failed"
  | "unavailable"
  | "check-failed";
type BattleHistorySession = {
  trashCollection(draft: BattleDraft): Promise<void>;
  restoreCollection(
    resourceId: string,
    kind: "battle",
    expectedRevision?: number,
  ): Promise<void>;
  reconcileRestoreConflict(
    resourceId: string,
    kind: "battle",
  ): Promise<BattleDraft["payload"] | false>;
  listLocalCollection(kind: "battle"): Promise<
    {
      resourceId: string;
      status: "synced" | "trashed" | "pending" | "conflict" | "blocked";
      payload: BattleDraft["payload"];
    }[]
  >;
};
export type HistoryImportPreview =
  | { count: number; rawText: string }
  | "reading"
  | "failed"
  | "too-large"
  | "unreadable"
  | null;
export type HistoryImportState = {
  preview: HistoryImportPreview;
  failure: "retry" | "unknown" | null;
  importing: boolean;
};
export const emptyHistoryImportState: HistoryImportState = {
  preview: null,
  failure: null,
  importing: false,
};
export function hasHistoryImportCandidate(state: HistoryImportState) {
  return typeof state.preview === "object" && state.preview !== null;
}
function isUnknownImportResult(error: unknown) {
  return (
    error instanceof Error && error.name === "HistoryImportOutcomeUnknownError"
  );
}
const outcomes = {
  win: "勝ち",
  loss: "負け",
  draw: "引き分け",
  unknown: "不明",
};

function team(members: History[number]["own"]) {
  return members.map((member) => member?.speciesId ?? "不明").join("・");
}

const fields = {
  from: "開始日時（下限）",
  to: "開始日時（上限）",
  partyId: "構築UUID",
  opponent: "相手の種族ID",
  rulesetId: "ルールID",
  tag: "タグ",
};

function instant(value: string) {
  const match =
    /^(\d{4}|\+(?!00)\d{6}|-(?!000000)\d{6})-(\d\d)-(\d\d)T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?(?:Z|[+-](?:(?:0\d|1[0-3]):[0-5]\d|14:00))$/.exec(
      value,
    );
  if (!match) return Number.NaN;
  const cycleYear = 2000 + (Number(match[1]) % 400);
  const month = Number(match[2]);
  const lastDay = new Date(Date.UTC(cycleYear, month, 0)).getUTCDate();
  return Number(match[3]) > lastDay ? Number.NaN : Date.parse(value);
}

export function validPeriod({ from, to }: HistoryFilter) {
  return (from ? instant(from) : -Infinity) <= (to ? instant(to) : Infinity);
}

function downloadHistory(filename: string, type: string, content: string) {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  try {
    link.click();
  } finally {
    URL.revokeObjectURL(url);
  }
}

export type PendingTrashMove = {
  owner: string;
  generation: number;
  id: History[number]["id"];
};

export type PendingTrashRestore = {
  owner: string;
  generation: number;
  id: History[number]["id"];
};

export function BattleHistory({
  pendingMove,
  pendingRestore,
  session,
  visible,
  importState,
  onImportState,
  onCalculationUnsaved,
}: {
  session: SyncSession;
  pendingMove?: { current: PendingTrashMove | null };
  pendingRestore?: { current: PendingTrashRestore | null };
  visible: boolean;
  importState?: HistoryImportState;
  onImportState?: (
    state: HistoryImportState,
    generation: number,
    owner: string | null,
  ) => void;
  onCalculationUnsaved?: (
    value: boolean,
    generation: number,
    owner: string | null,
  ) => void;
}) {
  const battleSession = session as unknown as SyncSession &
    BattleHistorySession;
  const saved = pendingMove?.current;
  const resumeId =
    saved &&
    saved.owner === session.owner &&
    saved.generation === session.generation
      ? saved.id
      : null;
  const savedRestore = pendingRestore?.current;
  const resumeRestoreId =
    savedRestore &&
    savedRestore.owner === session.owner &&
    savedRestore.generation === session.generation
      ? String(savedRestore.id)
      : null;
  const [filter, setFilter] = useState<HistoryFilter | null>({});
  const [rows, setRows] = useState<History | "failed" | null>(null);
  const [comparison, setComparison] = useState<History[number] | null>(null);
  const [fallbackImportState, setFallbackImportState] =
    useState<HistoryImportState>(emptyHistoryImportState);
  const [retryConfirmed, setRetryConfirmed] = useState(false);
  const [reloadHistory, setReloadHistory] = useState(0);
  const [historyMode, setHistoryMode] = useState<"history" | "trash">(
    resumeRestoreId ? "trash" : "history",
  );
  const [trashRows, setTrashRows] = useState<History | "failed" | null>(null);
  const [trashConfirmation, setTrashConfirmation] = useState<
    History[number] | null
  >(null);
  const [restoreStatus, setRestoreStatus] = useState<RestoreStatus>(
    resumeRestoreId ? "pending" : "idle",
  );
  const [restoreBusy, setRestoreBusy] = useState(!!resumeRestoreId);
  const [trashMove, setTrashMove] = useState<
    "idle" | "moving" | "success" | "failed" | "pending" | "unknown"
  >(resumeId ? "unknown" : "idle");
  const importRequest = useRef(0);
  const readEpoch = useRef(0);
  const listRequest = useRef<AbortController | null>(null);
  const trashMoveRequest = useRef(0);
  const restoreLifecycle = useRef(0);
  const restorePending = useRef(!!resumeRestoreId);
  const restoreTarget = useRef<{
    id: string;
    lifecycle: number;
    read: number;
    generation: number;
    owner: string | null;
    watching: boolean;
    resume: boolean;
    preserved: boolean;
    saved: boolean;
    readFailures: number;
    failure?: unknown;
    failureFromCheck: boolean;
  } | null>(
    resumeRestoreId
      ? {
          id: resumeRestoreId,
          lifecycle: 0,
          read: 0,
          generation: session.generation,
          owner: session.owner,
          watching: false,
          resume: false,
          preserved: false,
          saved: !!resumeRestoreId,
          readFailures: 0,
          failureFromCheck: false,
        }
      : null,
  );
  const skipHistorySearch = useRef(false);
  function moveTarget(id: History[number]["id"], request: number) {
    return {
      id,
      request,
      generation: session.generation,
      owner: session.owner,
      read: readEpoch.current,
      checking: null as Promise<boolean> | null,
      localFailures: 0,
      watching: false,
      finished: false,
    };
  }
  const trashMoveTarget = useRef(resumeId ? moveTarget(resumeId, 0) : null);
  const resumeTrashMove = useRef<() => void>(() => {});
  const resumeRestore = useRef<() => void>(() => {});
  const renderState = useRef({ session, visible, historyMode });
  renderState.current = { session, visible, historyMode };
  const currentImportState = importState ?? fallbackImportState;
  const importPending = useRef(currentImportState.importing);
  const previousImporting = useRef(currentImportState.importing);
  if (previousImporting.current && !currentImportState.importing)
    importPending.current = false;
  previousImporting.current = currentImportState.importing;
  useEffect(() => {
    // StrictModeで再マウントした場合も、古い照合結果を受け取らずに再開する。
    const target = trashMoveTarget.current;
    if (target && target.read !== readEpoch.current) {
      trashMoveTarget.current = {
        ...target,
        read: readEpoch.current,
        checking: null,
        watching: false,
      };
    }
    return () => {
      readEpoch.current++;
    };
  }, []);
  useEffect(() => {
    void reloadHistory;
    let request: AbortController | undefined;
    function search() {
      request?.abort();
      if (listRequest.current === request) listRequest.current = null;
      request = undefined;
      const skipHistory =
        historyMode === "history" &&
        filter !== null &&
        skipHistorySearch.current;
      skipHistorySearch.current = false;
      if (!visible || document.hidden) restoreLifecycle.current++;
      if (historyMode === "history") setTrashConfirmation(null);
      if (historyMode === "trash") setTrashRows(null);
      else if (!skipHistory) setRows(null);
      if (!visible || document.hidden) return;
      resumeTrashMove.current();
      resumeRestore.current();
      if (skipHistory) return;
      if (historyMode === "history" && !filter) return;
      request = new AbortController();
      listRequest.current = request;
      const { signal } = request;
      const generation = session.generation;
      const owner = session.owner;
      const publish = (result: History | "failed") => {
        if (
          listRequest.current === request &&
          !signal.aborted &&
          renderState.current.session === session &&
          renderState.current.visible &&
          renderState.current.historyMode === historyMode &&
          generation === session.generation &&
          owner === session.owner
        )
          if (historyMode === "trash") setTrashRows(result);
          else setRows(result);
      };
      if (historyMode === "trash") {
        void session
          .listTrashHistory(signal)
          .then(publish, () => publish("failed"));
      } else if (filter) {
        void session
          .searchHistory(filter, signal)
          .then(publish, () => publish("failed"));
      }
    }
    document.addEventListener("visibilitychange", search);
    search();
    return () => {
      document.removeEventListener("visibilitychange", search);
      request?.abort();
      if (listRequest.current === request) listRequest.current = null;
      restoreLifecycle.current++;
    };
  }, [session, filter, visible, reloadHistory, historyMode]);
  const generation = session.generation;
  const owner = session.owner;
  const reportCalculationUnsaved = useCallback(
    (value: boolean) => {
      if (generation !== session.generation || owner !== session.owner) return;
      onCalculationUnsaved?.(value, generation, owner);
    },
    [session, generation, owner, onCalculationUnsaved],
  );
  function publishImportState(next: HistoryImportState) {
    if (generation !== session.generation || owner !== session.owner) return;
    if (importState === undefined) setFallbackImportState(next);
    onImportState?.(next, generation, owner);
  }
  const onAuthenticationLost = useCallback(() => {
    if (session.generation === generation && session.owner === owner)
      session.hide();
  }, [session, generation, owner]);
  function currentTrashMove(
    target: NonNullable<typeof trashMoveTarget.current>,
  ) {
    return (
      target.request === trashMoveRequest.current &&
      target.read === readEpoch.current &&
      renderState.current.session === session &&
      target.generation === session.generation &&
      target.owner === session.owner
    );
  }
  function currentRestore(target: NonNullable<typeof restoreTarget.current>) {
    return (
      restoreTarget.current === target &&
      target.lifecycle === restoreLifecycle.current &&
      target.read === readEpoch.current &&
      renderState.current.session === session &&
      renderState.current.visible &&
      !document.hidden &&
      renderState.current.historyMode === "trash" &&
      target.generation === session.generation &&
      target.owner === session.owner
    );
  }
  function isRestoreConflict(error: unknown) {
    return (
      error instanceof Error &&
      (error.name === "CollectionConflictError" ||
        /conflict|revision changed|\b409\b/i.test(error.message))
    );
  }
  function isRestoreExpired(error: unknown) {
    return error instanceof Error && error.name === "CollectionExpiredError";
  }
  function replaceRestoredRow(
    rows: History,
    id: string,
    payload: BattleDraft["payload"],
  ): History {
    return rows.map((row) => (String(row.id) === id ? payload : row));
  }
  function finishRestore(
    target: NonNullable<typeof restoreTarget.current>,
    status: Exclude<RestoreStatus, "idle" | "restoring" | "pending">,
    live?: History,
    trash?: History,
  ) {
    if (!currentRestore(target)) return false;
    if (live || trash) {
      listRequest.current?.abort();
      listRequest.current = null;
    }
    if (live) setRows(live);
    if (trash) setTrashRows(trash);
    if (
      pendingRestore?.current?.owner === target.owner &&
      pendingRestore.current.generation === target.generation &&
      String(pendingRestore.current.id) === target.id
    )
      pendingRestore.current = null;
    restorePending.current = false;
    restoreTarget.current = null;
    setRestoreBusy(false);
    if (status === "success") {
      setFilter({});
      skipHistorySearch.current = true;
    }
    setRestoreStatus(status);
    if (status === "success") {
      setHistoryMode("history");
      setTrashMove((current) => (current === "success" ? "idle" : current));
    }
    return true;
  }
  function preserveRestore(
    target: NonNullable<typeof restoreTarget.current>,
    failure?: unknown,
    failureFromCheck = false,
  ) {
    if (
      restoreTarget.current !== target ||
      target.read !== readEpoch.current ||
      target.generation !== session.generation ||
      target.owner !== session.owner ||
      renderState.current.session !== session
    )
      return false;
    target.failure = failure;
    target.failureFromCheck = failureFromCheck;
    target.preserved = true;
    setRestoreBusy(true);
    setRestoreStatus(
      failure === undefined && target.saved ? "pending" : "restoring",
    );
    if (currentRestore(target)) startRestoreWatch(target);
    else if (
      renderState.current.visible &&
      !document.hidden &&
      renderState.current.historyMode === "trash"
    ) {
      const resumed = {
        ...target,
        lifecycle: restoreLifecycle.current,
        watching: false,
        resume: false,
      };
      restoreTarget.current = resumed;
      startRestoreWatch(resumed);
    }
    return true;
  }
  function holdRestoreCheck(
    target: NonNullable<typeof restoreTarget.current>,
    failure: unknown,
    failureFromCheck: boolean,
  ) {
    if (!currentRestore(target)) return false;
    target.failure = failure;
    target.failureFromCheck = failureFromCheck;
    target.preserved = true;
    setRestoreStatus("check-failed");
    setRestoreBusy(false);
    return true;
  }
  async function readRestoreLists(
    target: NonNullable<typeof restoreTarget.current>,
    failure?: unknown,
    failureFromCheck = false,
  ) {
    let live: History;
    let trash: History;
    try {
      [live, trash] = await Promise.all([
        session.searchHistory({}),
        session.listTrashHistory(),
      ]);
    } catch {
      if (currentRestore(target)) {
        if (failure && (failureFromCheck || isRestoreConflict(failure)))
          return holdRestoreCheck(target, failure, true);
        return finishRestore(target, failure ? "failed" : "unavailable");
      }
      return false;
    }
    if (!currentRestore(target)) return false;
    const inLive = live.some((item) => String(item.id) === target.id);
    const inTrash = trash.some((item) => String(item.id) === target.id);
    if (!inLive && !inTrash && isRestoreExpired(failure)) {
      return finishRestore(target, "expired", live, trash);
    } else if (!inLive && !inTrash && failureFromCheck) {
      return holdRestoreCheck(target, failure, true);
    } else if (inLive && !inTrash) {
      if (failure && failureFromCheck && !isRestoreConflict(failure))
        return holdRestoreCheck(target, failure, failureFromCheck);
      let restored: BattleDraft["payload"] | false;
      try {
        restored = await battleSession.reconcileRestoreConflict(
          target.id,
          "battle",
        );
      } catch (error) {
        if (isRestoreExpired(error))
          return finishRestore(target, "expired", live, trash);
        return holdRestoreCheck(target, error, true);
      }
      if (!restored) {
        const expired = isRestoreExpired(failure);
        return finishRestore(
          target,
          expired ? "expired" : "failed",
          expired ? live : undefined,
          expired ? trash : undefined,
        );
      }
      return finishRestore(
        target,
        "success",
        replaceRestoredRow(live, target.id, restored),
        trash,
      );
    } else if (failureFromCheck) {
      return holdRestoreCheck(target, failure, true);
    } else if (failure && !isRestoreConflict(failure)) {
      return finishRestore(target, "failed");
    } else if (!inLive && !inTrash) {
      let latestLive: History;
      let latestTrash: History | undefined;
      try {
        latestLive = await session.searchHistory({});
        if (!currentRestore(target)) return false;
        if (!latestLive.some((item) => String(item.id) === target.id)) {
          latestTrash = await session.listTrashHistory();
          if (!currentRestore(target)) return false;
        }
      } catch {
        if (failure && (failureFromCheck || isRestoreConflict(failure)))
          return holdRestoreCheck(target, failure, true);
        return finishRestore(target, "unavailable");
      }
      if (latestLive.some((item) => String(item.id) === target.id)) {
        let restored: BattleDraft["payload"] | false;
        try {
          restored = await battleSession.reconcileRestoreConflict(
            target.id,
            "battle",
          );
        } catch (error) {
          if (isRestoreExpired(error))
            return finishRestore(
              target,
              "expired",
              latestLive,
              latestTrash ?? trash,
            );
          return holdRestoreCheck(target, error, true);
        }
        if (!restored) {
          const expired = isRestoreExpired(failure);
          return finishRestore(
            target,
            expired ? "expired" : "failed",
            expired ? latestLive : undefined,
            expired ? (latestTrash ?? trash) : undefined,
          );
        }
        return finishRestore(
          target,
          "success",
          replaceRestoredRow(latestLive, target.id, restored),
          trash,
        );
      }
      if (latestTrash?.some((item) => String(item.id) === target.id))
        return finishRestore(target, "conflict", latestLive, latestTrash);
      return finishRestore(target, "expired", latestLive, latestTrash ?? trash);
    } else {
      return finishRestore(target, "conflict", live, trash);
    }
  }
  function startRestoreWatch(
    target: NonNullable<typeof restoreTarget.current>,
  ) {
    if (target.watching) {
      target.resume = true;
      return;
    }
    if (!currentRestore(target)) return;
    target.watching = true;
    void (async () => {
      try {
        while (currentRestore(target) && restorePending.current) {
          await new Promise((resolve) => setTimeout(resolve, 1000));
          if (!currentRestore(target) || !restorePending.current) return;
          let local: Awaited<
            ReturnType<BattleHistorySession["listLocalCollection"]>
          >;
          try {
            local = await battleSession.listLocalCollection("battle");
          } catch {
            target.readFailures++;
            if (!currentRestore(target)) return;
            if (target.readFailures >= 2) {
              target.preserved = true;
              setRestoreStatus("check-failed");
              setRestoreBusy(false);
              return;
            }
            continue;
          }
          if (!currentRestore(target)) return;
          target.readFailures = 0;
          const status = local.find(
            (item) => item.resourceId === target.id,
          )?.status;
          if (status === "pending") continue;
          let failure = target.failure;
          let failureFromCheck = target.failureFromCheck;
          if (["conflict", "blocked"].includes(status ?? "")) {
            let reconciled: BattleDraft["payload"] | false = false;
            try {
              reconciled = await battleSession.reconcileRestoreConflict(
                target.id,
                "battle",
              );
            } catch (error) {
              failure = error;
              failureFromCheck = !isRestoreExpired(error);
            }
            if (!currentRestore(target)) return;
            if (reconciled && isRestoreConflict(failure)) {
              failure = undefined;
              failureFromCheck = false;
            } else if (status === "blocked" && !reconciled && !failure)
              failure = new Error("restore blocked");
          }
          await readRestoreLists(target, failure, failureFromCheck);
          return;
        }
      } finally {
        target.watching = false;
        if (target.resume && restoreTarget.current === target) {
          target.resume = false;
          startRestoreWatch(target);
        }
      }
    })();
  }
  resumeRestore.current = () => {
    const target = restoreTarget.current;
    if (
      !target ||
      !(
        restoreStatus === "pending" ||
        (restoreStatus === "restoring" && target.preserved)
      ) ||
      target.generation !== session.generation ||
      target.owner !== session.owner
    )
      return;
    if (
      target.lifecycle === restoreLifecycle.current &&
      target.read === readEpoch.current
    ) {
      target.resume = true;
      startRestoreWatch(target);
      return;
    }
    const resumed = {
      ...target,
      lifecycle: restoreLifecycle.current,
      read: readEpoch.current,
      watching: false,
      resume: false,
    };
    restoreTarget.current = resumed;
    startRestoreWatch(resumed);
  };
  async function restoreHistory(battle: History[number]) {
    if (restorePending.current) return;
    const target = {
      id: String(battle.id),
      lifecycle: restoreLifecycle.current,
      read: readEpoch.current,
      generation: session.generation,
      owner: session.owner,
      watching: false,
      resume: false,
      preserved: false,
      saved: false,
      readFailures: 0,
      failureFromCheck: false,
    };
    restoreTarget.current = target;
    restorePending.current = true;
    setRestoreBusy(true);
    setRestoreStatus("restoring");
    let waiting = false;
    try {
      let failure: unknown;
      let failureFromCheck = false;
      try {
        await battleSession.restoreCollection(
          target.id,
          "battle",
          battle.revision,
        );
        target.saved = true;
        if (
          pendingRestore &&
          target.owner &&
          session.generation === target.generation &&
          session.owner === target.owner
        )
          pendingRestore.current = {
            owner: target.owner,
            generation: target.generation,
            id: battle.id,
          };
      } catch (error) {
        failure = error;
      }
      if (!currentRestore(target)) {
        if (
          (target.saved || failure !== undefined) &&
          preserveRestore(target, failure, failureFromCheck)
        )
          waiting = true;
        return;
      }
      let local: Awaited<
        ReturnType<BattleHistorySession["listLocalCollection"]>
      >;
      try {
        local = await battleSession.listLocalCollection("battle");
      } catch (error) {
        if (!currentRestore(target)) {
          if (
            (target.saved || failure !== undefined) &&
            preserveRestore(target, failure, failureFromCheck)
          )
            waiting = true;
          return;
        }
        if (!failure && target.saved) {
          target.readFailures++;
          if (preserveRestore(target)) waiting = true;
          return;
        }
        const finished = await readRestoreLists(
          target,
          failure ?? error,
          failureFromCheck,
        );
        if (
          !finished &&
          (target.saved || failure !== undefined) &&
          preserveRestore(target, failure, failureFromCheck)
        )
          waiting = true;
        return;
      }
      if (!currentRestore(target)) {
        if (
          (target.saved || failure !== undefined) &&
          preserveRestore(target, failure, failureFromCheck)
        )
          waiting = true;
        return;
      }
      target.readFailures = 0;
      const status = local.find(
        (item) => item.resourceId === target.id,
      )?.status;
      if (status === "pending" && !failure) {
        setRestoreStatus("pending");
        waiting = true;
        startRestoreWatch(target);
        return;
      }
      if (["conflict", "blocked"].includes(status ?? "")) {
        let reconciled: BattleDraft["payload"] | false = false;
        try {
          reconciled = await battleSession.reconcileRestoreConflict(
            target.id,
            "battle",
          );
        } catch (error) {
          failure = error;
          failureFromCheck = !isRestoreExpired(error);
        }
        if (!currentRestore(target)) {
          if (
            (target.saved || failure !== undefined) &&
            preserveRestore(target, failure, failureFromCheck)
          )
            waiting = true;
          return;
        }
        if (reconciled && isRestoreConflict(failure)) {
          failure = undefined;
          failureFromCheck = false;
        } else if (status === "blocked" && !reconciled && !failure)
          failure = new Error("restore blocked");
      }
      const finished = await readRestoreLists(
        target,
        failure,
        failureFromCheck,
      );
      if (
        !finished &&
        (target.saved || failure !== undefined) &&
        preserveRestore(target, failure, failureFromCheck)
      )
        waiting = true;
    } finally {
      if (!waiting && restoreTarget.current === target && !target.preserved) {
        restorePending.current = false;
        restoreTarget.current = null;
        setRestoreBusy(false);
        if (!currentRestore(target)) setRestoreStatus("idle");
      }
    }
  }
  function retryRestoreCheck() {
    const target = restoreTarget.current;
    if (
      !target ||
      target.generation !== session.generation ||
      target.owner !== session.owner ||
      renderState.current.session !== session
    )
      return;
    target.readFailures = 0;
    target.preserved = true;
    restorePending.current = true;
    setRestoreBusy(true);
    setRestoreStatus(
      target.failure === undefined && !target.failureFromCheck && target.saved
        ? "pending"
        : "restoring",
    );
    if (target.failureFromCheck) {
      target.failure = undefined;
      target.failureFromCheck = false;
    }
    if (renderState.current.historyMode !== "trash") {
      setHistoryMode("trash");
      return;
    }
    const resumed = {
      ...target,
      lifecycle: restoreLifecycle.current,
      read: readEpoch.current,
      watching: false,
      resume: false,
    };
    restoreTarget.current = resumed;
    startRestoreWatch(resumed);
  }
  function finishTrashMove(
    target: NonNullable<typeof trashMoveTarget.current>,
    outcome: "success" | "failed" | "pending" | "unknown",
  ) {
    if (!currentTrashMove(target) || target.finished) return false;
    if (outcome === "success") {
      setRows((current) =>
        current && current !== "failed"
          ? current.filter((item) => item.id !== target.id)
          : current,
      );
      setComparison((current) => (current?.id === target.id ? null : current));
      if (renderState.current.historyMode !== "trash") {
        setTrashRows(null);
        setHistoryMode("trash");
      } else setReloadHistory((value) => value + 1);
    }
    target.finished = outcome === "success" || outcome === "failed";
    if (target.finished && pendingMove) pendingMove.current = null;
    setTrashMove(outcome);
    return true;
  }
  async function reconcileTrashMove(
    target: NonNullable<typeof trashMoveTarget.current>,
  ) {
    if (!currentTrashMove(target) || target.finished) return false;
    try {
      const [live, trash] = await Promise.all([
        session.searchHistory({}),
        session.listTrashHistory(),
      ]);
      if (!currentTrashMove(target) || target.finished) return false;
      const inLive = live.some((item) => item.id === target.id);
      const inTrash = trash.some((item) => item.id === target.id);
      if (inTrash && !inLive) {
        finishTrashMove(target, "success");
        return false;
      }
      if (!inTrash) {
        finishTrashMove(target, "failed");
        return false;
      }
      finishTrashMove(target, "unknown");
      return false;
    } catch {
      finishTrashMove(target, "unknown");
      return false;
    }
  }
  async function verifyTrashMove(
    target: NonNullable<typeof trashMoveTarget.current>,
    reconcileConflict = false,
  ) {
    if (target.checking) return target.checking;
    const checking = (async () => {
      if (!currentTrashMove(target) || target.finished) return false;
      let local: Awaited<
        ReturnType<BattleHistorySession["listLocalCollection"]>
      >;
      try {
        local = await battleSession.listLocalCollection("battle");
      } catch {
        finishTrashMove(target, "unknown");
        target.localFailures++;
        return target.localFailures === 1;
      }
      target.localFailures = 0;
      if (!currentTrashMove(target) || target.finished) return false;
      const status = local.find(
        (item) => item.resourceId === String(target.id),
      )?.status;
      if (status === "pending") {
        finishTrashMove(target, "pending");
        return true;
      }
      if (status === "trashed") {
        finishTrashMove(target, "success");
        return false;
      }
      if (
        ["conflict", "blocked"].includes(status ?? "") &&
        !reconcileConflict
      ) {
        finishTrashMove(target, "failed");
        return false;
      }
      return reconcileTrashMove(target);
    })();
    target.checking = checking;
    void checking.finally(() => {
      if (target.checking === checking) target.checking = null;
    });
    return checking;
  }
  function startTrashMoveWatch(
    target: NonNullable<typeof trashMoveTarget.current>,
  ) {
    if (
      target.watching ||
      target.finished ||
      !renderState.current.visible ||
      document.hidden
    )
      return;
    target.watching = true;
    void (async () => {
      try {
        while (currentTrashMove(target) && !target.finished) {
          await new Promise((resolve) => setTimeout(resolve, 1000));
          if (
            !currentTrashMove(target) ||
            target.finished ||
            !renderState.current.visible ||
            document.hidden
          )
            return;
          if (!(await verifyTrashMove(target, true))) return;
        }
      } finally {
        target.watching = false;
      }
    })();
  }
  resumeTrashMove.current = () => {
    const target = trashMoveTarget.current;
    if (
      !target ||
      !["pending", "unknown"].includes(trashMove) ||
      !currentTrashMove(target)
    )
      return;
    void verifyTrashMove(target, true).then((unresolved) => {
      if (unresolved) startTrashMoveWatch(target);
    });
  };
  async function moveToTrash(battle: History[number]) {
    if (!["idle", "failed"].includes(trashMove)) return;
    const request = ++trashMoveRequest.current;
    const target = moveTarget(battle.id, request);
    const { owner, generation } = target;
    trashMoveTarget.current = target;
    setTrashConfirmation(null);
    setTrashMove("moving");
    try {
      let draft: BattleDraft;
      try {
        draft = await session.restoreCloudBattle(String(battle.id));
        if (!owner || !currentTrashMove(target)) return;
        // 別端末で保存した履歴にも、競合を解消するための端末原本が必要になる。
        const local = await openBattleLocal(owner);
        try {
          if (!(await local.load(draft.resourceId)) && currentTrashMove(target))
            await local.save(
              draft.resourceId,
              null,
              createBattleEditor(draft.payload),
            );
        } finally {
          local.close();
        }
      } catch {
        finishTrashMove(target, "failed");
        return;
      }
      if (!currentTrashMove(target)) return;
      if (!renderState.current.visible || document.hidden) {
        setTrashMove("idle");
        return;
      }
      try {
        if (pendingMove)
          pendingMove.current = { owner, generation, id: battle.id };
        await battleSession.trashCollection(draft);
      } catch {
        finishTrashMove(target, "failed");
        return;
      }
      if (!currentTrashMove(target)) return;
      if (await verifyTrashMove(target)) startTrashMoveWatch(target);
    } finally {
      if (request === trashMoveRequest.current) {
        setTrashMove((current) => (current === "moving" ? "idle" : current));
      }
    }
  }
  async function previewHistoryJson(file: File | undefined) {
    if (importPending.current || currentImportState.failure === "unknown")
      return;
    const request = ++importRequest.current;
    const read = readEpoch.current;
    const currentRead = () =>
      read === readEpoch.current &&
      request === importRequest.current &&
      generation === session.generation &&
      owner === session.owner;
    setRetryConfirmed(false);
    if (!file) {
      publishImportState(emptyHistoryImportState);
      return;
    }
    if (file.size > HISTORY_JSON_MAX_BYTES) {
      publishImportState({ ...emptyHistoryImportState, preview: "too-large" });
      return;
    }
    publishImportState({ ...emptyHistoryImportState, preview: "reading" });
    let bytes: ArrayBuffer;
    try {
      bytes = await file.arrayBuffer();
    } catch {
      if (currentRead())
        publishImportState({
          ...emptyHistoryImportState,
          preview: "unreadable",
        });
      return;
    }
    try {
      const rawText = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      const parsed = parseHistoryJson(rawText);
      if (currentRead())
        publishImportState({
          preview: { count: parsed.battles.length, rawText },
          failure: null,
          importing: false,
        });
    } catch {
      if (currentRead())
        publishImportState({ ...emptyHistoryImportState, preview: "failed" });
    }
  }
  async function importHistoryJson() {
    const preview = currentImportState.preview;
    if (
      !filter ||
      importPending.current ||
      currentImportState.importing ||
      (currentImportState.failure === "unknown" && !retryConfirmed) ||
      preview === null ||
      typeof preview !== "object"
    )
      return;
    const request = importRequest.current;
    const generation = session.generation;
    importPending.current = true;
    publishImportState({
      ...currentImportState,
      failure: currentImportState.failure === "unknown" ? "unknown" : null,
      importing: true,
    });
    try {
      await session.importHistory(preview.rawText);
      if (
        request !== importRequest.current ||
        generation !== session.generation ||
        owner !== session.owner
      )
        return;
      importPending.current = false;
      setRetryConfirmed(false);
      publishImportState(emptyHistoryImportState);
      setReloadHistory((value) => value + 1);
    } catch (error) {
      if (
        request !== importRequest.current ||
        generation !== session.generation ||
        owner !== session.owner
      )
        return;
      importPending.current = false;
      setRetryConfirmed(false);
      publishImportState({
        ...currentImportState,
        failure:
          currentImportState.failure === "unknown" ||
          isUnknownImportResult(error)
            ? "unknown"
            : "retry",
        importing: false,
      });
    } finally {
      if (
        request === importRequest.current &&
        generation === session.generation &&
        owner === session.owner
      )
        importPending.current = false;
    }
  }
  const importPreview = currentImportState.preview;
  const importing = currentImportState.importing || importPending.current;
  const readingImport = importPreview === "reading";
  const importError = currentImportState.failure;
  const importCandidate =
    typeof importPreview === "object" && importPreview !== null
      ? importPreview
      : null;
  const restoreNotice =
    restoreStatus === "restoring" ? (
      <output>対戦履歴を元に戻しています。</output>
    ) : restoreStatus === "pending" ? (
      <output>
        復元の送信待ちです。接続回復後に自動で再送するため、再操作は不要です。
      </output>
    ) : restoreStatus === "success" ? (
      <output>対戦履歴を元に戻しました。</output>
    ) : restoreStatus === "expired" ? (
      <p role="alert">
        復元期限切れのため、この対戦履歴は元に戻せませんでした。
      </p>
    ) : restoreStatus === "conflict" ? (
      <output>競合したため、上書きせず最新の一覧を再取得しました。</output>
    ) : restoreStatus === "failed" ? (
      <p role="alert">
        対戦履歴を復元できませんでした。元の一覧を保持しています。再試行してください。
      </p>
    ) : restoreStatus === "unavailable" ? (
      <p role="alert">
        復元後の一覧を取得できませんでした。元の一覧を保持しています。再試行してください。
      </p>
    ) : restoreStatus === "check-failed" ? (
      <>
        <p role="alert">復元状態を確認できませんでした。</p>
        <button type="button" onClick={retryRestoreCheck}>
          状態を再確認
        </button>
      </>
    ) : null;

  if (historyMode === "trash")
    return (
      <section aria-label="ゴミ箱にある対戦履歴">
        <h3>ゴミ箱にある対戦履歴</h3>
        <button
          type="button"
          disabled={restoreBusy}
          onClick={() => {
            if (restoreBusy) return;
            if (restoreStatus !== "check-failed") setRestoreStatus("idle");
            setTrashMove((current) =>
              current === "success" ? "idle" : current,
            );
            setHistoryMode("history");
          }}
        >
          履歴一覧へ戻る
        </button>
        {trashMove === "success" && (
          <output>対戦履歴をゴミ箱へ移動しました。</output>
        )}
        {restoreNotice}
        {trashRows === null ? (
          <output>ゴミ箱の対戦履歴を取得中です。</output>
        ) : trashRows === "failed" ? (
          <p role="alert">
            ゴミ箱の対戦履歴を取得できません。画面を開き直してください。
          </p>
        ) : !trashRows.length ? (
          <p>ゴミ箱に対戦履歴はありません。</p>
        ) : (
          <ol>
            {trashRows.map((battle) => (
              <li key={String(battle.id)}>
                {battleDetails(battle)}
                <button
                  type="button"
                  disabled={restoreBusy || restoreStatus === "check-failed"}
                  onClick={() => void restoreHistory(battle)}
                >
                  元に戻す
                </button>
              </li>
            ))}
          </ol>
        )}
      </section>
    );

  return (
    <>
      <button
        type="button"
        disabled={trashMove === "moving" || restoreBusy}
        onClick={() => {
          setTrashConfirmation(null);
          if (restoreStatus !== "check-failed") setRestoreStatus("idle");
          if (!["pending", "unknown"].includes(trashMove)) setTrashMove("idle");
          setTrashRows(null);
          setHistoryMode("trash");
        }}
      >
        ゴミ箱の履歴を表示
      </button>
      {restoreNotice}
      {trashMove === "failed" && (
        <p role="alert">
          ゴミ箱への移動を確認できませんでした。対戦履歴とゴミ箱を再確認してください。
        </p>
      )}
      {trashMove === "pending" && (
        <output>
          ゴミ箱への移動結果を確認しています。接続回復後に自動で再送するため、再操作は不要です。
        </output>
      )}
      {trashMove === "unknown" && (
        <output>
          ゴミ箱への移動結果を確認できません。通常履歴とゴミ箱の一覧で状態を確認してください。
        </output>
      )}
      {trashConfirmation && (
        <section aria-label="履歴のゴミ箱への移動確認">
          <p>この対戦履歴をゴミ箱へ移動しますか？</p>
          <p>
            {trashConfirmation.startedAt}・
            {trashConfirmation.result
              ? outcomes[trashConfirmation.result.outcome]
              : "勝敗不明"}
          </p>
          <p>
            自分：{team(trashConfirmation.own)} / 相手：
            {team(trashConfirmation.opponent)}
          </p>
          <button
            type="button"
            disabled={trashMove === "moving"}
            onClick={() => void moveToTrash(trashConfirmation)}
          >
            移動する
          </button>
          <button
            type="button"
            disabled={trashMove === "moving"}
            onClick={() => setTrashConfirmation(null)}
          >
            取消
          </button>
        </section>
      )}
      <form
        autoComplete="off"
        onSubmit={(event) => {
          event.preventDefault();
          const criteria = Object.fromEntries(
            new FormData(event.currentTarget),
          );
          setRows(null);
          setComparison(null);
          setTrashConfirmation(null);
          setFilter(validPeriod(criteria) ? criteria : null);
        }}
      >
        <p>
          開始日時は両端を含みます。例：2026-12-06T09:00:00.000+09:00（Zも可）
        </p>
        {Object.entries(fields).map(([name, label]) => (
          <label key={name}>
            {label}
            <input
              defaultValue={filter?.[name as keyof HistoryFilter] ?? ""}
              name={name}
            />
          </label>
        ))}
        <label>
          勝敗
          <select defaultValue={filter?.outcome ?? ""} name="outcome">
            <option value="">すべて</option>
            {Object.entries(outcomes).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <button type="submit">履歴を検索</button>
      </form>
      {filter ? (
        <>
          {results(
            rows,
            setComparison,
            onAuthenticationLost,
            (battle) => {
              setTrashMove("idle");
              setTrashConfirmation(battle);
            },
            ["moving", "pending", "unknown"].includes(trashMove),
          )}
          {rows !== null && rows !== "failed" && (
            <>
              <button
                type="button"
                onClick={() =>
                  downloadHistory(
                    "battle-history.csv",
                    "text/csv;charset=utf-8",
                    exportHistoryCsv(
                      rows as Parameters<typeof exportHistoryCsv>[0],
                      filter,
                    ),
                  )
                }
              >
                CSVをダウンロード
              </button>
              <button
                type="button"
                onClick={() =>
                  downloadHistory(
                    "battle-history.json",
                    "application/json;charset=utf-8",
                    exportHistoryJson(
                      rows as Parameters<typeof exportHistoryJson>[0],
                    ),
                  )
                }
              >
                JSONをダウンロード
              </button>
            </>
          )}
          {comparison && (
            <HistoryCalculation
              key={String(comparison.id)}
              session={session}
              battle={comparison}
              onClose={() => setComparison(null)}
              onUnsaved={reportCalculationUnsaved}
            />
          )}
        </>
      ) : (
        <p role="alert">
          開始日時の形式・時差・範囲と上下限の順序を確認してください。
        </p>
      )}
      <section aria-label="履歴JSONの取込プレビュー">
        <h3>履歴JSONの取込プレビュー</h3>
        <label>
          履歴JSONファイル
          <input
            accept=".json,application/json"
            type="file"
            disabled={importing || readingImport || importError === "unknown"}
            onChange={(event) => {
              const file = event.currentTarget.files?.[0];
              event.currentTarget.value = "";
              void previewHistoryJson(file);
            }}
          />
        </label>
        {importPreview === "failed" ? (
          <p role="alert">
            履歴JSONを読み込めません。形式・版・項目を確認してください。
          </p>
        ) : importPreview === "unreadable" ? (
          <p role="alert">
            履歴JSONファイルを読み込めません。ファイルの状態を確認して再選択してください。
          </p>
        ) : importPreview === "too-large" ? (
          <p role="alert">
            履歴JSONが大きすぎます（上限: {HISTORY_JSON_MAX_BYTES}
            バイト）。検索条件を絞って出力し直してください。
          </p>
        ) : importCandidate ? (
          <output>取込候補: {importCandidate.count}件</output>
        ) : null}
        {importError === "retry" && (
          <p role="alert">
            履歴JSONを取り込めませんでした。候補は保持しています。接続状態を確認して再試行してください。
          </p>
        )}
        {importError === "unknown" && (
          <p role="alert">
            履歴JSONの保存結果を確認できませんでした。一覧は自動更新されません。履歴を再検索し、保存されていないことを確認してください。別のファイルを選ぶには取消を押してください。再送すると同じ対戦が重複して保存されます。
          </p>
        )}
        {importError === "unknown" && importCandidate && (
          <label>
            <input
              type="checkbox"
              checked={retryConfirmed}
              onChange={(event) => setRetryConfirmed(event.target.checked)}
            />
            履歴を確認し、重複して保存される可能性を理解した上で再試行する
          </label>
        )}
        {importCandidate && (
          <button
            type="button"
            disabled={
              !filter ||
              importing ||
              (importError === "unknown" && !retryConfirmed)
            }
            onClick={() => void importHistoryJson()}
          >
            取り込む
          </button>
        )}
        {importPreview !== null && (
          <button
            type="button"
            disabled={importing}
            onClick={() => {
              if (importPending.current) return;
              importRequest.current++;
              importPending.current = false;
              setRetryConfirmed(false);
              publishImportState(emptyHistoryImportState);
            }}
          >
            取消
          </button>
        )}
      </section>
    </>
  );
}

function results(
  rows: History | "failed" | null,
  setComparison: (battle: History[number] | null) => void,
  onAuthenticationLost: () => void,
  onTrash: (battle: History[number]) => void,
  moving: boolean,
) {
  if (rows === null) return <output>対戦履歴を取得中です。</output>;
  if (rows === "failed")
    return (
      <p role="alert">対戦履歴を取得できません。画面を開き直してください。</p>
    );
  if (!rows.length)
    return (
      <>
        <p>条件に一致する同期済みの終了した対戦はありません。</p>
        <HistoryAnalysis
          battles={rows}
          onAuthenticationLost={onAuthenticationLost}
        />
      </>
    );
  const list = (
    <ol>
      {rows.map((battle) => {
        return (
          <li key={String(battle.id)}>
            {battleDetails(battle)}
            <button type="button" onClick={() => setComparison(battle)}>
              当時版と最新版を比較
            </button>
            <button
              type="button"
              disabled={moving}
              onClick={() => onTrash(battle)}
            >
              ゴミ箱へ移動
            </button>
          </li>
        );
      })}
    </ol>
  );
  return (
    <>
      <HistoryAnalysis
        battles={rows}
        onAuthenticationLost={onAuthenticationLost}
      />
      {list}
    </>
  );
}

function battleDetails(battle: History[number]) {
  const { startedAt, partyId, versions, own, opponent, result } = battle;
  return (
    <details>
      <summary>
        {startedAt} ・ {result && outcomes[result.outcome]}
      </summary>
      <p>
        終了：{result?.finishedAt}（{result?.reason}）
      </p>
      <p>
        ルール：{versions.rulesetId} / 構築：{String(partyId)}
      </p>
      <p>自分：{team(own)}</p>
      <p>相手：{team(opponent)}</p>
      <p>タグ：{result?.tags.join("、")}</p>
      <p>メモ：{result?.memo}</p>
    </details>
  );
}
