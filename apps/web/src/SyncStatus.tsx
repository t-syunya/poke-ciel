import { useCallback, useEffect, useRef, useState } from "react";
import {
  type BattleOperationComparison,
  type BuildDraft,
  type CollectionOperationComparison,
  type ConflictComparison,
  type ResourceOperationComparison,
  type SyncStatus as Status,
  SyncSession,
} from "../../../packages/sync/src/session.mjs";
import { AuthControls } from "./AuthControls";
import {
  BattleHistory,
  emptyHistoryImportState,
  type HistoryImportState,
  hasHistoryImportCandidate,
  type PendingTrashMove,
  type PendingTrashRestore,
} from "./BattleHistory";
import { BattleWorkspace } from "./BattleWorkspace";
import { openBattleLocal } from "./battleLocal";
import { recoverSavedBattles } from "./battleSync";
import {
  CollectionCatalogEditor,
  CollectionFields,
  CollectionManager,
} from "./CollectionManager";
import { DiscardTemporaryPending } from "./DiscardTemporaryPending";
import { FreeCalculation } from "./FreeCalculation";
import { MetaStatistics } from "./MetaStatistics";
import { TemporaryInfo } from "./TemporaryInfo";
import { WorkspaceNavigation, type WorkspacePage } from "./WorkspaceNavigation";

type SyncAttempt = "idle" | "syncing" | "failed";

export function DataManagementStatus({
  state,
  pending = 0,
  conflicts = 0,
  blocked = 0,
  attempt,
  notice = "",
  onRetry,
}: {
  state: Status["status"];
  pending?: number | undefined;
  conflicts?: number | undefined;
  blocked?: number | undefined;
  attempt: SyncAttempt;
  notice?: string | undefined;
  onRetry?: (() => void) | undefined;
}) {
  const syncing = attempt === "syncing";
  const failed = !syncing && (state === "offline" || attempt === "failed");
  const needsReview = !!(conflicts || blocked || notice);
  const canRetry =
    state !== "signed_out" && (failed || syncing || pending > 0 || !!notice);
  const label =
    state === "signed_out"
      ? "ログインが必要です"
      : syncing
        ? "同期中"
        : failed
          ? "同期失敗"
          : needsReview
            ? "要確認"
            : pending > 0
              ? "同期待ち"
              : "同期済み";
  const tone =
    state === "signed_out"
      ? "neutral"
      : syncing
        ? "neutral"
        : failed
          ? "missing"
          : needsReview || pending > 0
            ? "warning"
            : "success";
  return (
    <section className="ui-card data-management-status" aria-label="同期状態">
      <h3>同期状態</h3>
      <div className="data-management-actions">
        <p className="ui-status" data-tone={tone} aria-live="polite">
          {label}
        </p>
        {state === "ready" && <p>未同期 {pending} 件</p>}
        {onRetry && canRetry && (
          <button
            type="button"
            disabled={syncing}
            aria-busy={syncing}
            onClick={onRetry}
          >
            {syncing ? "同期中…" : "同期を再試行"}
          </button>
        )}
      </div>
      {state === "signed_out" ? (
        <p>同期には承認済みアカウントでのログインが必要です。</p>
      ) : state === "offline" && !syncing ? (
        <p>同期の接続を確認できません。端末の未同期データは保持されます。</p>
      ) : attempt === "failed" && state !== "offline" ? (
        <p>同期を確認できませんでした。端末の未同期データは保持しています。</p>
      ) : null}
      {notice && (
        <output className="ui-status" data-tone="warning">
          {notice}
        </output>
      )}
    </section>
  );
}

function isBattleOperation(
  operation: ResourceOperationComparison,
): operation is BattleOperationComparison {
  return operation.local.kind === "battle";
}

function BattleConflictNotice() {
  return (
    <p role="alert">
      対戦の競合内容は保持しています。対戦ワークスペースで同じ対戦を開き、「この対戦の最新版と比較」から端末の最新編集の再送、または同じ開始時コピーのサーバー版採用を選べます。ゴミ箱の版を採用すると同期を停止します。開始時コピーが異なる作成競合やサーバー版消失時には、端末の編集を別IDに復旧できます。元の端末記録は読み取り専用で保持し、元IDの同期を停止します。
    </p>
  );
}

function CreateConflict({
  session,
  operation,
  disabled,
  resolve,
}: {
  session: SyncSession | null;
  operation: ResourceOperationComparison;
  disabled: boolean;
  resolve: (input: unknown) => Promise<void>;
}) {
  const [value, setValue] = useState(() => structuredClone(operation.local));
  const [confirmed, setConfirmed] = useState(false);
  return (
    <fieldset disabled={disabled}>
      <legend>
        {value.kind === "battle" ? "開始要求の確認" : "新規作成の修正"}
      </legend>
      <p>
        {value.kind === "battle"
          ? "開始コピーは保存されていません。内容を確認して要求を取り下げ、構築の最新版から開始し直せます。"
          : operation.server
            ? "同じIDの内容が存在します。保存した入力を修正し、別IDで作成できます。"
            : "作成先を確認できません。所属ボックスや参照先のIDを確認・修正してください。"}
      </p>
      {value.kind === "individual" && session ? (
        <CollectionCatalogEditor
          session={session}
          value={value}
          change={setValue}
        />
      ) : (
        value.kind !== "battle" && (
          <CollectionFields value={value} change={setValue} />
        )
      )}
      {value.kind !== "battle" && (
        <button
          type="button"
          onClick={() => {
            const id = operation.server ? crypto.randomUUID() : value.id;
            void resolve({
              ...value,
              id,
              ...(value.kind === "individual"
                ? { build: { ...value.build, id } }
                : {}),
            });
          }}
        >
          修正した内容を再作成
        </button>
      )}
      <label>
        <input
          type="checkbox"
          checked={confirmed}
          onChange={(event) => setConfirmed(event.target.checked)}
        />
        この新規作成要求と端末の入力を取り下げることを確認しました
      </label>
      <button
        type="button"
        disabled={!confirmed}
        onClick={() => void resolve(null)}
      >
        確認した要求を取り下げる
      </button>
    </fieldset>
  );
}

function ConflictResolution({
  comparison,
  disabled,
  retry,
  adopt,
}: {
  comparison: ConflictComparison | CollectionOperationComparison;
  disabled: boolean;
  retry?: (input: unknown) => Promise<void>;
  adopt: (input: unknown | null) => Promise<void>;
}) {
  const [input, setInput] = useState(() =>
    JSON.stringify(comparison.local, null, 2),
  );
  const [confirmed, setConfirmed] = useState(false);
  const [error, setError] = useState("");
  async function apply(rescue: boolean) {
    try {
      setError("");
      if (!rescue) return await adopt(null);
      const payload = JSON.parse(input);
      const id = crypto.randomUUID();
      await adopt({
        ...payload,
        id,
        revision: 0,
        ...(payload.kind === "individual"
          ? { build: { ...payload.build, id, revision: 0 } }
          : {}),
      });
    } catch {
      setError(
        "入力または競合状態を確認してください。端末の内容は保持しています。",
      );
    }
  }
  if ((comparison.local as { kind?: string }).kind === "battle")
    return <BattleConflictNotice />;
  return (
    <fieldset disabled={disabled}>
      <legend>比較した競合の解消</legend>
      <label>
        修正する端末の内容（JSON）
        <textarea
          value={input}
          onChange={(event) => setInput(event.target.value)}
        />
      </label>
      {retry && (
        <button
          type="button"
          disabled={!comparison.server || !!comparison.deleted}
          onClick={async () => {
            try {
              setError("");
              await retry(JSON.parse(input));
            } catch {
              setError("入力または競合状態を確認し、再比較してください。");
            }
          }}
        >
          修正した内容を比較した版へ再送
        </button>
      )}
      <label>
        <input
          type="checkbox"
          checked={confirmed}
          onChange={(event) => setConfirmed(event.target.checked)}
        />
        確認したサーバー状態を採用し、この要求を取り下げます
      </label>
      <button
        type="button"
        disabled={!confirmed}
        onClick={() => void apply(false)}
      >
        サーバー状態を採用して要求を取り下げる
      </button>
      {!!(comparison.local as { kind?: string }).kind && (
        <button
          type="button"
          disabled={!confirmed}
          onClick={() => void apply(true)}
        >
          端末の内容を別IDで救出してサーバー状態を採用する
        </button>
      )}
      {error && <p role="alert">{error}</p>}
    </fieldset>
  );
}

export function SyncStatus({
  workspacePage,
  onNavigate,
  onUpdateSafety,
  onBattleState,
}: {
  workspacePage: WorkspacePage;
  onNavigate: (page: WorkspacePage) => void;
  onUpdateSafety: (safe: boolean) => void;
  onBattleState: (id: string, active: boolean) => void;
}) {
  const onWorkspaceBattleState = useCallback(
    (id: string, active: boolean) => onBattleState(`workspace:${id}`, active),
    [onBattleState],
  );
  const onTemporaryBattleState = useCallback(
    (id: string, active: boolean) => onBattleState(`temporary:${id}`, active),
    [onBattleState],
  );
  const [state, setState] = useState<Status>({ status: "offline" });
  const [authenticated, setAuthenticated] = useState(false);
  const [comparisons, setComparisons] = useState<ConflictComparison[]>([]);
  const [operations, setOperations] = useState<ResourceOperationComparison[]>(
    [],
  );
  const [error, setError] = useState("");
  const [resourceId, setResourceId] = useState("");
  const [draft, setDraft] = useState<BuildDraft | null>(null);
  const [level, setLevel] = useState(50);
  const editing = useRef(false);
  const temporaryEditing = useRef(false);
  const collectionEditing = useRef(false);
  const battleEditing = useRef(false);
  const battleRecovering = useRef(true);
  const [battleRecoveryMessage, setBattleRecoveryMessage] = useState("");
  const calculationUnsaved = useRef(false);
  const publishUpdateSafety = useCallback(
    (value: Status) => {
      const session = current.current;
      const imported = historyImport.current;
      const calculation = historyCalculationUnsaved.current;
      const activeImport =
        !!imported &&
        !!session &&
        imported.owner === session.owner &&
        imported.generation === session.generation
          ? imported.state
          : null;
      const activeCalculation =
        !!calculation &&
        !!session &&
        calculation.owner === session.owner &&
        calculation.generation === session.generation &&
        calculation.value;
      onUpdateSafety(
        value.status === "ready" &&
          (value.pending ?? 0) === 0 &&
          (value.conflicts ?? 0) === 0 &&
          (value.blocked ?? 0) === 0 &&
          !editing.current &&
          !collectionEditing.current &&
          !battleEditing.current &&
          !battleRecovering.current &&
          !calculationUnsaved.current &&
          !(
            activeImport &&
            (activeImport.importing ||
              activeImport.preview === "reading" ||
              hasHistoryImportCandidate(activeImport))
          ) &&
          !activeCalculation &&
          !temporaryEditing.current,
      );
    },
    [onUpdateSafety],
  );
  const onBattleEditing = useCallback(
    (value: boolean) => {
      battleEditing.current = value;
      if (value) onUpdateSafety(false);
    },
    [onUpdateSafety],
  );
  const onCalculationUnsaved = useCallback(
    (value: boolean) => {
      calculationUnsaved.current = value;
      if (value) onUpdateSafety(false);
    },
    [onUpdateSafety],
  );
  const onHistoryCalculationUnsaved = useCallback(
    (value: boolean, generation: number, owner: string | null) => {
      const session = current.current;
      if (
        !session ||
        owner === null ||
        session.generation !== generation ||
        session.owner !== owner
      )
        return;
      historyCalculationUnsaved.current = { owner, generation, value };
      publishUpdateSafety(statusRef.current);
    },
    [publishUpdateSafety],
  );
  const [resolving, setResolving] = useState(false);
  const current = useRef<SyncSession | null>(null);
  const historyImport = useRef<{
    owner: string;
    generation: number;
    state: HistoryImportState;
  } | null>(null);
  const [, setHistoryImportRevision] = useState(0);
  const onHistoryImportState = useCallback(
    (state: HistoryImportState, generation: number, owner: string | null) => {
      const session = current.current;
      if (
        !session ||
        owner === null ||
        session.generation !== generation ||
        session.owner !== owner
      )
        return;
      historyImport.current = { owner, generation, state };
      setHistoryImportRevision((value) => value + 1);
      publishUpdateSafety(statusRef.current);
    },
    [publishUpdateSafety],
  );
  const loggedOut = useRef(false);
  const broadcast = useRef<BroadcastChannel | null>(null);
  const pendingMove = useRef<PendingTrashMove | null>(null);
  const pendingRestore = useRef<PendingTrashRestore | null>(null);
  const historyEpoch = useRef(0);
  const statusRef = useRef<Status>({ status: "offline" });
  const historyCalculationUnsaved = useRef<{
    owner: string;
    generation: number;
    value: boolean;
  } | null>(null);
  const [syncAttempt, setSyncAttempt] = useState<SyncAttempt>("idle");
  const retrySync = useRef<() => void>(() => {});
  const onTemporaryEditing = useCallback(
    (value: boolean) => {
      temporaryEditing.current = value;
      if (value) onUpdateSafety(false);
    },
    [onUpdateSafety],
  );
  const onCollectionEditing = useCallback(
    (value: boolean) => {
      collectionEditing.current = value;
      if (value) onUpdateSafety(false);
    },
    [onUpdateSafety],
  );
  useEffect(() => {
    let active = true;
    const session = new SyncSession({
      onUnsafe: () => {
        if (!active) return;
        statusRef.current = { status: "offline" };
        onUpdateSafety(false);
      },
      notify: (value) => {
        if (!active) return;
        statusRef.current = value;
        if (value.status !== "ready") {
          historyEpoch.current++;
          if (historyImport.current?.state.preview === "reading")
            historyImport.current = null;
        }
        setState(value);
        if (value.status === "ready") {
          setAuthenticated(true);
          const imported = historyImport.current;
          if (
            imported &&
            (imported.owner !== session.owner ||
              imported.generation !== session.generation)
          )
            historyImport.current = null;
          const calculation = historyCalculationUnsaved.current;
          if (
            calculation &&
            (calculation.owner !== session.owner ||
              calculation.generation !== session.generation)
          )
            historyCalculationUnsaved.current = null;
        }
        if (value.status === "signed_out") {
          battleRecovering.current = true;
          setSyncAttempt("idle");
          setBattleRecoveryMessage("");
          pendingMove.current = null;
          pendingRestore.current = null;
          setAuthenticated(false);
          setResolving(false);
          setError("");
          setComparisons([]);
          setOperations([]);
          setDraft(null);
          setResourceId("");
          editing.current = false;
          calculationUnsaved.current = false;
          historyCalculationUnsaved.current = null;
          historyImport.current = null;
        }
        publishUpdateSafety(value);
      },
    });
    current.current = session;
    let recovering = false;
    const tick = async () => {
      if (loggedOut.current || recovering) return;
      recovering = true;
      battleRecovering.current = true;
      setSyncAttempt("syncing");
      onUpdateSafety(false);
      let failed = false;
      try {
        await session.tick();
        const owner = session.owner;
        if (!owner || !active || loggedOut.current) return;
        const local = await openBattleLocal(owner);
        try {
          if (!active || loggedOut.current || session.owner !== owner) return;
          const result = await recoverSavedBattles(
            session,
            local,
            () => active && !loggedOut.current,
          );
          if (!active || loggedOut.current || session.owner !== owner) return;
          battleRecovering.current = result.unsynced;
          setBattleRecoveryMessage(
            result.unsynced
              ? "対戦の端末編集・終了処理に送信待ちまたは競合があります。内容は保持しています。"
              : "",
          );
          await session.tick();
        } finally {
          local.close();
        }
      } catch {
        failed = true;
        if (active && !loggedOut.current)
          setBattleRecoveryMessage(
            "対戦の保存・終了処理を確認できません。端末の内容を保持し、再接続時に再試行します。",
          );
      } finally {
        recovering = false;
        if (active && !loggedOut.current)
          setSyncAttempt(failed ? "failed" : "idle");
      }
    };
    retrySync.current = () => void tick();
    const channel =
      typeof BroadcastChannel === "undefined"
        ? null
        : new BroadcastChannel("poke-ciel-session");
    broadcast.current = channel;
    if (channel)
      channel.onmessage = () => {
        loggedOut.current = true;
        session.hide();
      };
    const triggerTick = () => void tick();
    window.addEventListener("online", triggerTick);
    const timer = window.setInterval(triggerTick, 5000);
    triggerTick();
    return () => {
      active = false;
      window.clearInterval(timer);
      window.removeEventListener("online", triggerTick);
      channel?.close();
      broadcast.current = null;
      current.current = null;
      retrySync.current = () => {};
      session.hide();
    };
  }, [onUpdateSafety, publishUpdateSafety]);
  const historySession = current.current;
  const activeHistoryImport =
    historySession &&
    historyImport.current?.owner === historySession.owner &&
    historyImport.current.generation === historySession.generation
      ? historyImport.current.state
      : emptyHistoryImportState;
  return (
    <section aria-label="保存と同期">
      <AuthControls
        signedIn={state.status !== "signed_out"}
        onSignOut={() => {
          loggedOut.current = true;
          current.current?.hide();
          broadcast.current?.postMessage("signed_out");
        }}
      />
      <WorkspaceNavigation
        current={workspacePage}
        onNavigate={onNavigate}
        dataNotice={
          !!(state.conflicts || state.blocked) && (
            <p role="alert">
              競合 {state.conflicts} 件、保存停止 {state.blocked} 件。
              端末の編集を保持しています。データ管理でサーバーの最新版と比較して解決してください。
            </p>
          )
        }
        statistics={<MetaStatistics authenticated={state.status === "ready"} />}
        history={
          import.meta.env.MODE === "private-trial" &&
          state.status === "ready" &&
          current.current?.owner === "poke-ciel-private-trial" ? (
            <BattleHistory
              pendingMove={pendingMove}
              pendingRestore={pendingRestore}
              key={`${current.current.owner}:${historyEpoch.current}`}
              session={current.current}
              visible={workspacePage === "history"}
              importState={activeHistoryImport}
              onImportState={onHistoryImportState}
              onCalculationUnsaved={onHistoryCalculationUnsaved}
            />
          ) : null
        }
        calculation={
          authenticated &&
          current.current && (
            <FreeCalculation
              session={current.current}
              onUnsaved={onCalculationUnsaved}
            />
          )
        }
        collection={
          authenticated &&
          current.current && (
            <CollectionManager
              session={current.current}
              onEditing={onCollectionEditing}
            />
          )
        }
        battle={
          authenticated &&
          current.current?.owner && (
            <BattleWorkspace
              key={current.current.owner}
              session={current.current}
              owner={current.current.owner}
              onEditing={onBattleEditing}
              onBattleState={onWorkspaceBattleState}
              visible={workspacePage === "battle"}
            />
          )
        }
        data={
          <div className="data-management">
            <DataManagementStatus
              state={state.status}
              pending={state.pending}
              conflicts={state.conflicts}
              blocked={state.blocked}
              attempt={syncAttempt}
              notice={battleRecoveryMessage}
              onRetry={
                state.status === "signed_out"
                  ? undefined
                  : () => retrySync.current()
              }
            />
            {state.status === "ready" && (
              <>
                {!!(state.conflicts || state.blocked) && (
                  <div className="data-management-actions">
                    <button
                      type="button"
                      disabled={resolving}
                      onClick={async () => {
                        setResolving(true);
                        setError("");
                        setComparisons([]);
                        setOperations([]);
                        const session = current.current;
                        const generation = session?.generation;
                        const owner = session?.owner;
                        const active = () =>
                          !!session &&
                          current.current === session &&
                          session.generation === generation &&
                          session.owner === owner;
                        try {
                          const results = await Promise.allSettled([
                            session?.conflicts(),
                            session?.collectionOperationConflicts(),
                          ]);
                          if (active()) {
                            const [edits, actions] = results;
                            if (edits.status === "fulfilled")
                              setComparisons(edits.value ?? []);
                            if (actions.status === "fulfilled")
                              setOperations(actions.value ?? []);
                            if (
                              results.some(
                                (result) => result.status === "rejected",
                              )
                            )
                              setError(
                                "一部の最新版を取得できませんでした。取得できた競合は比較できます。",
                              );
                          }
                        } catch {
                          if (active())
                            setError(
                              "最新版を取得できませんでした。端末の編集は保持しています。",
                            );
                        } finally {
                          if (active()) setResolving(false);
                        }
                      }}
                    >
                      最新版と比較
                    </button>
                  </div>
                )}
                <div className="data-management-conflicts">
                  {comparisons.map((comparison) => (
                    <div
                      className="data-management-conflict"
                      key={comparison.mutationId}
                    >
                      <p>端末の編集</p>
                      <pre>{JSON.stringify(comparison.local, null, 2)}</pre>
                      <p>
                        サーバー revision{" "}
                        {comparison.server?.revision ?? "なし"} /{" "}
                        {comparison.deleted
                          ? "ゴミ箱内"
                          : comparison.server
                            ? "保存中"
                            : "削除済み・参照不可"}
                      </p>
                      <pre>
                        {JSON.stringify(comparison.server?.payload, null, 2)}
                      </pre>
                      <ConflictResolution
                        comparison={comparison}
                        disabled={resolving}
                        retry={async (input) => {
                          setResolving(true);
                          try {
                            await current.current?.retryConflict(
                              comparison,
                              input,
                            );
                            setComparisons([]);
                          } finally {
                            setResolving(false);
                          }
                        }}
                        adopt={async (input) => {
                          setResolving(true);
                          try {
                            await current.current?.adoptConflict(
                              comparison,
                              input,
                            );
                            setComparisons([]);
                          } finally {
                            setResolving(false);
                          }
                        }}
                      />
                    </div>
                  ))}
                  {operations.map((operation) => (
                    <div
                      className="data-management-conflict"
                      key={operation.mutationId}
                    >
                      <p>
                        保存操作の競合:{" "}
                        {
                          {
                            create: "新規作成",
                            trash: "ゴミ箱へ移動",
                            restore: "復元",
                          }[operation.operation]
                        }
                      </p>
                      <p>端末に保持した内容</p>
                      <pre>{JSON.stringify(operation.local, null, 2)}</pre>
                      {operation.server ? (
                        <>
                          <p>クラウドの現在の内容</p>
                          <p>
                            revision {operation.server.revision} /{" "}
                            {operation.deleted ? "ゴミ箱内" : "保存中"}
                          </p>
                          <pre>
                            {JSON.stringify(operation.server.payload, null, 2)}
                          </pre>
                        </>
                      ) : (
                        <p>
                          クラウドの内容を読み取れません（HTTP{" "}
                          {operation.httpStatus}
                          ）。削除状態や復元期限の判定はサーバーが行います。
                        </p>
                      )}
                      {isBattleOperation(operation) &&
                      !(
                        operation.operation === "create" &&
                        !operation.server &&
                        operation.httpStatus === 404 &&
                        operation.local.revision === 0 &&
                        operation.local.status === "preparing"
                      ) ? (
                        <BattleConflictNotice />
                      ) : operation.operation === "create" ? (
                        <CreateConflict
                          session={current.current}
                          operation={operation}
                          disabled={resolving}
                          resolve={async (input) => {
                            setResolving(true);
                            setError("");
                            try {
                              await current.current?.resolveCreateConflict(
                                operation,
                                input,
                              );
                              setOperations((rows) =>
                                rows.filter((row) => row !== operation),
                              );
                            } catch {
                              setError(
                                "要求を変更できませんでした。入力・競合状態を確認してください。保存内容は保持しています。",
                              );
                            } finally {
                              setResolving(false);
                            }
                          }}
                        />
                      ) : (
                        <button
                          type="button"
                          disabled={
                            resolving ||
                            !operation.server ||
                            (operation.operation === "restore" &&
                              !operation.deleted)
                          }
                          onClick={async () => {
                            setResolving(true);
                            setError("");
                            try {
                              if (isBattleOperation(operation)) return;
                              await current.current?.retryCollectionOperation(
                                operation,
                              );
                              setOperations([]);
                            } catch {
                              setError(
                                "保存操作を再送できませんでした。再比較してください。端末の内容は保持しています。",
                              );
                            } finally {
                              setResolving(false);
                            }
                          }}
                        >
                          {operation.operation === "trash"
                            ? "比較したクラウドの版をゴミ箱へ移動する"
                            : "確認した削除状態の版で復元を再試行する"}
                        </button>
                      )}
                      {!isBattleOperation(operation) &&
                        operation.operation !== "create" && (
                          <ConflictResolution
                            comparison={operation}
                            disabled={resolving}
                            adopt={async (input) => {
                              setResolving(true);
                              try {
                                await current.current?.adoptConflict(
                                  operation,
                                  input,
                                );
                                setOperations([]);
                              } finally {
                                setResolving(false);
                              }
                            }}
                          />
                        )}
                    </div>
                  ))}
                </div>
                {!!state.blocked && (
                  <p role="alert">
                    保存停止 {state.blocked}{" "}
                    件。自動再送せず端末の編集を保持しています。
                  </p>
                )}
              </>
            )}
            {error && <p role="alert">{error}</p>}
            {state.status !== "signed_out" && current.current && (
              <DiscardTemporaryPending session={current.current} />
            )}
            {state.status !== "signed_out" && current.current && (
              <TemporaryInfo
                available={state.status === "ready"}
                session={current.current}
                onEditing={onTemporaryEditing}
                onBattleState={onTemporaryBattleState}
              />
            )}
            {state.status === "ready" && (
              <fieldset
                className="ui-card data-management-build"
                disabled={resolving}
              >
                <legend>保存済み構築の編集</legend>
                <label>
                  構築ID
                  <input
                    value={resourceId}
                    onChange={(event) => setResourceId(event.target.value)}
                  />
                </label>
                <button
                  type="button"
                  disabled={!!draft}
                  onClick={async () => {
                    setResolving(true);
                    setError("");
                    try {
                      const session = current.current;
                      const loaded = await session?.loadBuild(resourceId);
                      if (
                        loaded &&
                        session === current.current &&
                        !loggedOut.current
                      ) {
                        setDraft(loaded);
                        editing.current = true;
                        setLevel(loaded.payload.level);
                        onUpdateSafety(false);
                      }
                    } catch {
                      setError("構築を取得できませんでした。");
                    } finally {
                      setResolving(false);
                    }
                  }}
                >
                  構築を開く
                </button>
                {draft && (
                  <>
                    <p>{draft.payload.speciesId}</p>
                    <label>
                      レベル
                      <input
                        type="number"
                        min={1}
                        max={100}
                        value={level}
                        onChange={(event) =>
                          setLevel(event.target.valueAsNumber)
                        }
                      />
                    </label>
                    <button
                      type="button"
                      onClick={async () => {
                        setResolving(true);
                        setError("");
                        try {
                          await current.current?.saveBuild(draft, {
                            ...draft.payload,
                            level,
                          });
                          setDraft(null);
                          editing.current = false;
                          await current.current?.tick();
                        } catch {
                          setError(
                            "保存できませんでした。編集を保持しています。リースまたは未同期状態を確認してください。",
                          );
                        } finally {
                          setResolving(false);
                        }
                      }}
                    >
                      端末に保存して同期
                    </button>
                  </>
                )}
              </fieldset>
            )}
          </div>
        }
      />
    </section>
  );
}
