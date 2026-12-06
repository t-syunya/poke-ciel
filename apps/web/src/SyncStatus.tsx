import { useCallback, useEffect, useRef, useState } from "react";
import {
  type BuildDraft,
  type CollectionOperationComparison,
  type ConflictComparison,
  type SyncStatus as Status,
  SyncSession,
} from "../../../packages/sync/src/session.mjs";
import { AuthControls } from "./AuthControls";
import { CollectionFields, CollectionManager } from "./CollectionManager";
import { DiscardTemporaryPending } from "./DiscardTemporaryPending";
import { FreeCalculation } from "./FreeCalculation";
import { TemporaryInfo } from "./TemporaryInfo";

function CreateConflict({
  operation,
  disabled,
  resolve,
}: {
  operation: CollectionOperationComparison;
  disabled: boolean;
  resolve: (input: unknown) => Promise<void>;
}) {
  const [value, setValue] = useState(() => structuredClone(operation.local));
  const [confirmed, setConfirmed] = useState(false);
  return (
    <fieldset disabled={disabled}>
      <legend>新規作成の修正</legend>
      <p>
        {operation.server
          ? "同じIDの内容が存在します。保存した入力を修正し、別IDで作成できます。"
          : "作成先を確認できません。所属ボックスや参照先のIDを確認・修正してください。"}
      </p>
      <CollectionFields value={value} change={setValue} />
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
  onUpdateSafety,
  onBattleState,
}: {
  onUpdateSafety: (safe: boolean) => void;
  onBattleState: (id: string, active: boolean) => void;
}) {
  const [state, setState] = useState<Status>({ status: "offline" });
  const [authenticated, setAuthenticated] = useState(false);
  const [comparisons, setComparisons] = useState<ConflictComparison[]>([]);
  const [operations, setOperations] = useState<CollectionOperationComparison[]>(
    [],
  );
  const [error, setError] = useState("");
  const [resourceId, setResourceId] = useState("");
  const [draft, setDraft] = useState<BuildDraft | null>(null);
  const [level, setLevel] = useState(50);
  const editing = useRef(false);
  const temporaryEditing = useRef(false);
  const collectionEditing = useRef(false);
  const calculationUnsaved = useRef(false);
  const onCalculationUnsaved = useCallback(
    (value: boolean) => {
      calculationUnsaved.current = value;
      if (value) onUpdateSafety(false);
    },
    [onUpdateSafety],
  );
  const [resolving, setResolving] = useState(false);
  const current = useRef<SyncSession | null>(null);
  const loggedOut = useRef(false);
  const broadcast = useRef<BroadcastChannel | null>(null);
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
        if (active) onUpdateSafety(false);
      },
      notify: (value) => {
        if (!active) return;
        setState(value);
        if (value.status === "ready") setAuthenticated(true);
        if (value.status === "signed_out") {
          setAuthenticated(false);
          setResolving(false);
          setError("");
          setComparisons([]);
          setOperations([]);
          setDraft(null);
          setResourceId("");
          editing.current = false;
          calculationUnsaved.current = false;
        }
        onUpdateSafety(
          value.status === "ready" &&
            value.pending === 0 &&
            value.conflicts === 0 &&
            value.blocked === 0 &&
            !editing.current &&
            !collectionEditing.current &&
            !calculationUnsaved.current &&
            !temporaryEditing.current,
        );
      },
    });
    current.current = session;
    const tick = () => {
      if (!loggedOut.current) void session.tick();
    };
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
    window.addEventListener("online", tick);
    const timer = window.setInterval(tick, 5000);
    tick();
    return () => {
      active = false;
      window.clearInterval(timer);
      window.removeEventListener("online", tick);
      channel?.close();
      broadcast.current = null;
      current.current = null;
      session.hide();
    };
  }, [onUpdateSafety]);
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
      {authenticated && current.current && (
        <FreeCalculation
          session={current.current}
          onUnsaved={onCalculationUnsaved}
        />
      )}
      {authenticated && current.current && (
        <CollectionManager
          session={current.current}
          onEditing={onCollectionEditing}
        />
      )}
      {state.status === "signed_out" ? (
        <p>同期には承認済みアカウントでのログインが必要です。</p>
      ) : state.status === "offline" ? (
        <p>同期の接続を確認できません。端末の未同期データは保持されます。</p>
      ) : (
        <>
          <p>未同期 {state.pending} 件</p>
          {!!(state.conflicts || state.blocked) && (
            <>
              <p role="alert">
                競合 {state.conflicts} 件。端末の編集を保持しています。
                サーバーの最新版と比較して解決してください。
              </p>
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
                        results.some((result) => result.status === "rejected")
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
            </>
          )}
          {comparisons.map((comparison) => (
            <div key={comparison.mutationId}>
              <p>端末の編集</p>
              <pre>{JSON.stringify(comparison.local, null, 2)}</pre>
              <p>
                サーバー revision {comparison.server?.revision ?? "なし"} /{" "}
                {comparison.deleted
                  ? "ゴミ箱内"
                  : comparison.server
                    ? "保存中"
                    : "削除済み・参照不可"}
              </p>
              <pre>{JSON.stringify(comparison.server?.payload, null, 2)}</pre>
              <ConflictResolution
                comparison={comparison}
                disabled={resolving}
                retry={async (input) => {
                  setResolving(true);
                  try {
                    await current.current?.retryConflict(comparison, input);
                    setComparisons([]);
                  } finally {
                    setResolving(false);
                  }
                }}
                adopt={async (input) => {
                  setResolving(true);
                  try {
                    await current.current?.adoptConflict(comparison, input);
                    setComparisons([]);
                  } finally {
                    setResolving(false);
                  }
                }}
              />
            </div>
          ))}
          {operations.map((operation) => (
            <div key={operation.mutationId}>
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
                  <pre>{JSON.stringify(operation.server.payload, null, 2)}</pre>
                </>
              ) : (
                <p>
                  クラウドの内容を読み取れません（HTTP {operation.httpStatus}
                  ）。削除状態や復元期限の判定はサーバーが行います。
                </p>
              )}
              {operation.operation === "create" ? (
                <CreateConflict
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
                    (operation.operation === "restore" && !operation.deleted)
                  }
                  onClick={async () => {
                    setResolving(true);
                    setError("");
                    try {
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
              {operation.operation !== "create" && (
                <ConflictResolution
                  comparison={operation}
                  disabled={resolving}
                  adopt={async (input) => {
                    setResolving(true);
                    try {
                      await current.current?.adoptConflict(operation, input);
                      setOperations([]);
                    } finally {
                      setResolving(false);
                    }
                  }}
                />
              )}
            </div>
          ))}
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
          onBattleState={onBattleState}
        />
      )}
      {state.status === "ready" && (
        <fieldset disabled={resolving}>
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
                  onChange={(event) => setLevel(event.target.valueAsNumber)}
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
    </section>
  );
}
