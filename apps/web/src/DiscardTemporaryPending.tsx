import { useEffect, useState } from "react";
import type { SyncSession } from "../../../packages/sync/src/session.mjs";

export function DiscardTemporaryPending({ session }: { session: SyncSession }) {
  const [battleId, setBattleId] = useState("");
  return (
    <section aria-label="端末の一時情報の保留要求">
      <label>
        破棄する保留要求の対戦ID
        <input
          value={battleId}
          onChange={(event) => setBattleId(event.target.value)}
        />
      </label>
      <DiscardConfirmation
        key={battleId}
        session={session}
        battleId={battleId}
      />
    </section>
  );
}

function DiscardConfirmation({
  session,
  battleId,
}: {
  session: SyncSession;
  battleId: string;
}) {
  const [token, setToken] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [retired, setRetired] = useState(false);
  useEffect(() => () => session.cancelTemporaryDiscard(), [session]);
  return (
    <>
      <button
        type="button"
        disabled={busy || !battleId}
        onClick={async () => {
          setBusy(true);
          setToken(null);
          setRetired(false);
          setMessage("");
          try {
            const next = await session.prepareTemporaryDiscard(battleId);
            setToken(next);
            if (!next) setMessage("この対戦の保留要求はありません。");
          } catch {
            setMessage("保留要求を確認できませんでした。再確認してください。");
          } finally {
            setBusy(false);
          }
        }}
      >
        保留要求の破棄を確認
      </button>
      <button
        type="button"
        disabled={busy || !battleId}
        onClick={async () => {
          setBusy(true);
          setToken(null);
          setRetired(false);
          setMessage("");
          try {
            const confirmation =
              await session.prepareRetiredTemporaryCreate(battleId);
            if (confirmation) {
              setToken(confirmation.token);
              setRetired(true);
              setMessage(
                confirmation.reason === "deleted"
                  ? "サーバーの墓標を確認しました。"
                  : "サーバーの保持期限到達を確認しました。",
              );
            } else
              setMessage(
                "作成要求を同期しました。保留要求を再確認してください。",
              );
          } catch {
            setMessage(
              "作成拒否と終了状態を確認できませんでした。原本を保持します。",
            );
          } finally {
            setBusy(false);
          }
        }}
      >
        作成競合の期限・墓標を確認
      </button>
      {token && (
        <>
          <p>
            対戦 {battleId} の要求をこの端末の再送待ちから取り除きます。
            取り消せません。応答不明の要求はサーバーで受理済みの可能性があります。
            サーバー上の対戦の削除や編集の取り消しは行いません。
          </p>
          {retired && (
            <p>
              確認した終了状態を採用し、この端末の保存済み一時情報も取り除きます。
            </p>
          )}
          <button
            type="button"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              setMessage("");
              try {
                await session.discardTemporaryPending(battleId, token);
                setToken(null);
                setMessage("この端末の保留要求を破棄しました。");
              } catch {
                setToken(null);
                setMessage("破棄を完了できませんでした。再確認してください。");
              } finally {
                setBusy(false);
              }
            }}
          >
            確認した保留要求をこの端末から破棄
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              session.cancelTemporaryDiscard();
              setToken(null);
            }}
          >
            破棄をやめる
          </button>
        </>
      )}
      {message && <output aria-label="保留要求の破棄結果">{message}</output>}
    </>
  );
}
