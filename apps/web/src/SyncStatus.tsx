import { useCallback, useEffect, useRef, useState } from "react";
import {
  type BuildDraft,
  type ConflictComparison,
  type SyncStatus as Status,
  SyncSession,
} from "../../../packages/sync/src/session.mjs";
import { AuthControls } from "./AuthControls";
import { DiscardTemporaryPending } from "./DiscardTemporaryPending";
import { MetaStatistics } from "./MetaStatistics";
import { TemporaryInfo } from "./TemporaryInfo";

export function SyncStatus({
  onUpdateSafety,
  onBattleState,
}: {
  onUpdateSafety: (safe: boolean) => void;
  onBattleState: (id: string, active: boolean) => void;
}) {
  const [state, setState] = useState<Status>({ status: "offline" });
  const [comparisons, setComparisons] = useState<ConflictComparison[]>([]);
  const [error, setError] = useState("");
  const [resourceId, setResourceId] = useState("");
  const [draft, setDraft] = useState<BuildDraft | null>(null);
  const [level, setLevel] = useState(50);
  const editing = useRef(false);
  const temporaryEditing = useRef(false);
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
  useEffect(() => {
    let active = true;
    const session = new SyncSession({
      onUnsafe: () => {
        if (active) onUpdateSafety(false);
      },
      notify: (value) => {
        if (!active) return;
        setState(value);
        if (value.status === "signed_out") {
          setComparisons([]);
          setDraft(null);
          setResourceId("");
          editing.current = false;
        }
        onUpdateSafety(
          value.status === "ready" &&
            value.pending === 0 &&
            value.conflicts === 0 &&
            value.blocked === 0 &&
            !editing.current &&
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
      <MetaStatistics authenticated={state.status === "ready"} />
      <AuthControls
        signedIn={state.status !== "signed_out"}
        onSignOut={() => {
          loggedOut.current = true;
          current.current?.hide();
          broadcast.current?.postMessage("signed_out");
        }}
      />
      {state.status === "signed_out" ? (
        <p>同期には承認済みアカウントでのログインが必要です。</p>
      ) : state.status === "offline" ? (
        <p>同期の接続を確認できません。端末の未同期データは保持されます。</p>
      ) : (
        <>
          <p>未同期 {state.pending} 件</p>
          {!!state.conflicts && (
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
                  try {
                    const session = current.current;
                    const result = await session?.conflicts();
                    if (current.current === session && session && result)
                      setComparisons(result);
                  } catch {
                    setError(
                      "最新版を取得できませんでした。端末の編集は保持しています。",
                    );
                  } finally {
                    setResolving(false);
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
              <p>サーバー revision {comparison.server.revision}</p>
              <pre>{JSON.stringify(comparison.server.payload, null, 2)}</pre>
              <button
                type="button"
                disabled={resolving}
                onClick={async () => {
                  setResolving(true);
                  setError("");
                  try {
                    await current.current?.retryConflict(comparison);
                    setComparisons([]);
                  } catch {
                    setError(
                      "再送できませんでした。再比較してください。端末の編集は保持しています。",
                    );
                  } finally {
                    setResolving(false);
                  }
                }}
              >
                比較した版に端末の編集を再送
              </button>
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
