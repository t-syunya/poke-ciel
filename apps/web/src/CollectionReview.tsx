import { useEffect, useState } from "react";
import type { CollectionResource } from "../../../packages/domain/src/index";
import type { SyncSession } from "../../../packages/sync/src/session.mjs";
import { reviewCollection } from "./collectionReviewModel";
import { legalitySummary } from "./freeCalculationPresentation";

export function CollectionReview({
  session,
  value,
}: {
  session: SyncSession;
  value: CollectionResource;
}) {
  const [request, setRequest] = useState<{
    value: Extract<CollectionResource, { kind: "party" }>;
  } | null>(null);
  const [report, setReport] = useState<Awaited<
    ReturnType<typeof reviewCollection>
  > | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const current = request?.value === value;
  useEffect(() => {
    setReport(null);
    setError("");
    if (!request || !current) {
      setBusy(false);
      if (request) setRequest(null);
      return;
    }
    let active = true;
    setBusy(true);
    void reviewCollection(session, request.value, {
      dataVersion: "",
      rulesetId: "",
    })
      .then((result) => {
        if (active) setReport(result);
      })
      .catch(() => {
        if (active) {
          setError(
            "検査できません。版・ルール・参照個体・接続を確認してください。開始時コピーは作成していません。",
          );
        }
      })
      .finally(() => {
        if (active) setBusy(false);
      });
    return () => {
      active = false;
    };
  }, [session, request, current]);
  if (value.kind !== "party") return null;
  return (
    <section aria-label="保存前の合法性検査">
      <h3>合法性検査</h3>
      <p>形式の保存と合法性は別です。入力変更後は再検査してください。</p>
      <button
        type="button"
        disabled={current && busy}
        onClick={() => {
          setReport(null);
          setError("");
          setRequest({ value });
        }}
      >
        合法性を検査して開始時コピーを作る
      </button>
      {current && busy && <output>検査中</output>}
      {current && error && <p role="alert">{error}</p>}
      {current && report && (
        <>
          {report.stale && <p>端末の保存版を使用しています。</p>}
          {report.status === "ready" ? (
            <details open>
              <summary>開始時コピー（対戦は作成していません）</summary>
              <pre>{JSON.stringify(report.snapshot, null, 2)}</pre>
            </details>
          ) : (
            <output>
              合法性:{" "}
              {report.legality.status === "unrestricted"
                ? "ルール未指定（合法性制約なし）"
                : legalitySummary(report.legality)}{" "}
              {report.legality.status === "illegal" &&
                "ルール違反だけでは保存・同期を制限しません。"}
            </output>
          )}
        </>
      )}
    </section>
  );
}
