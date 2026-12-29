import { useEffect, useRef, useState } from "react";
import type { CollectionResource } from "../../../packages/domain/src/index";
import type { SyncSession } from "../../../packages/sync/src/session.mjs";
import { reviewCollection } from "./collectionReviewModel";

export type IndividualLegalityResult = {
  value: Extract<CollectionResource, { kind: "individual" }>;
  rulesetId: string;
  reasons: string[];
};

export function CollectionReview({
  session,
  value,
  rulesetId: controlledRulesetId,
  onRulesetIdChange,
  onIndividualLegality,
}: {
  session: SyncSession;
  value: CollectionResource;
  rulesetId?: string;
  onRulesetIdChange?: (rulesetId: string) => void;
  onIndividualLegality?: (result: IndividualLegalityResult | null) => void;
}) {
  const dataVersion = "";
  const [localRulesetId, setLocalRulesetId] = useState("");
  const rulesetId = controlledRulesetId ?? localRulesetId;
  const setRulesetId = (next: string) => {
    if (onRulesetIdChange) onRulesetIdChange(next);
    else setLocalRulesetId(next);
  };
  const [request, setRequest] = useState<{
    value: CollectionResource;
    dataVersion: string;
    rulesetId: string;
  } | null>(null);
  const [report, setReport] = useState<Awaited<
    ReturnType<typeof reviewCollection>
  > | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const onIndividualLegalityRef = useRef(onIndividualLegality);
  onIndividualLegalityRef.current = onIndividualLegality;
  const current =
    request?.value === value &&
    request.dataVersion === dataVersion &&
    request.rulesetId === rulesetId;
  useEffect(() => {
    setReport(null);
    setError("");
    if (!request || !current) {
      setBusy(false);
      if (request) {
        if (request.value.kind === "individual")
          onIndividualLegalityRef.current?.(null);
        setRequest(null);
      }
      return;
    }
    let active = true;
    setBusy(true);
    void reviewCollection(session, request.value, request)
      .then((result) => {
        if (!active) return;
        setReport(result);
        if (result.status === "reviewed" && request.value.kind === "individual")
          onIndividualLegalityRef.current?.({
            value: request.value,
            rulesetId: request.rulesetId,
            reasons: result.legality.reasons,
          });
      })
      .catch(() => {
        if (active) {
          setError(
            "検査できません。版・ルール・参照個体・接続を確認してください。開始時コピーは作成していません。",
          );
          if (request.value.kind === "individual")
            onIndividualLegalityRef.current?.(null);
        }
      })
      .finally(() => {
        if (active) setBusy(false);
      });
    return () => {
      active = false;
    };
  }, [session, request, current]);
  if (value.kind === "box") return null;
  return (
    <section aria-label="保存前の合法性検査">
      <h3>合法性検査</h3>
      <p>形式の保存と合法性は別です。入力変更後は再検査してください。</p>
      {value.kind === "individual" && (
        <label>
          検査ルールID
          <input
            value={rulesetId}
            onChange={(event) => setRulesetId(event.target.value)}
          />
        </label>
      )}
      <button
        type="button"
        disabled={current && busy}
        onClick={() => {
          if (value.kind === "individual") onIndividualLegality?.(null);
          setReport(null);
          setError("");
          setRequest({ value, dataVersion, rulesetId });
        }}
      >
        {value.kind === "party"
          ? "合法性を検査して開始時コピーを作る"
          : "個体の合法性を検査"}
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
                : report.legality.status}{" "}
              {report.legality.status === "illegal" &&
                "ルール違反だけでは保存・同期を制限しません。"}
              {report.legality.reasons.join(" / ")}
            </output>
          )}
        </>
      )}
    </section>
  );
}
