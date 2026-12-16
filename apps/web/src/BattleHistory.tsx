import { useEffect, useState } from "react";
import type { SyncSession } from "../../../packages/sync/src/session.mjs";

type History = Awaited<ReturnType<SyncSession["searchHistory"]>>;
const outcomes = {
  win: "勝ち",
  loss: "負け",
  draw: "引き分け",
  unknown: "不明",
};

function team(members: History[number]["own"]) {
  return members.map((member) => member?.speciesId ?? "不明").join("・");
}

export function BattleHistory({ session }: { session: SyncSession }) {
  const [rows, setRows] = useState<History | "failed" | null>(null);
  useEffect(() => {
    let request: AbortController | undefined;
    function refresh() {
      request?.abort();
      setRows(null);
      if (document.hidden) return;
      request = new AbortController();
      const { signal } = request;
      const generation = session.generation;
      const publish = (result: History | "failed") => {
        if (!signal.aborted && generation === session.generation)
          setRows(result);
      };
      void session
        .searchHistory({}, signal)
        .then(publish, () => publish("failed"));
    }
    document.addEventListener("visibilitychange", refresh);
    refresh();
    return () => {
      document.removeEventListener("visibilitychange", refresh);
      request?.abort();
    };
  }, [session]);

  if (rows === null) return <output>対戦履歴を取得中です。</output>;
  if (rows === "failed")
    return (
      <p role="alert">対戦履歴を取得できません。画面を開き直してください。</p>
    );
  if (!rows.length) return <p>同期済みの終了した対戦はありません。</p>;
  return (
    <ol>
      {rows.map(
        ({ id, startedAt, partyId, versions, own, opponent, result }) => (
          <li key={String(id)}>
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
          </li>
        ),
      )}
    </ol>
  );
}
