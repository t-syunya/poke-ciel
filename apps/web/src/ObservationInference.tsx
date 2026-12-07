import { useEffect, useMemo, useState } from "react";
import type { DamageMaster } from "../../../packages/battle-engine/src/damage";
import type {
  InferenceResult,
  RevealedInfo,
  TemporaryEnvelope,
} from "../../../packages/domain/src/index";
import { savedInferenceResult } from "../../../packages/domain/src/index";
import { startInferenceWorker } from "../../../packages/inference/src/browser";
import type { SyncSession } from "../../../packages/sync/src/session.mjs";
import { InferenceCalculation } from "./InferenceCalculation";
import { inferenceReason, inferenceStatRanges } from "./inferencePresentation";
import {
  type ProductSearchScope,
  runObservationInference,
} from "./observationInferenceModel";
import { newRevealedInfo, parseRevealedDraft } from "./temporaryView";

/** Finite allocation endpoints at the observed level/nature, not all builds. */
export function ObservationInference({
  session,
  envelope,
  save,
}: {
  session: SyncSession;
  envelope: TemporaryEnvelope;
  save: (result: InferenceResult, constraints: RevealedInfo) => Promise<void>;
}) {
  const [attempt, setAttempt] = useState(0);
  const [moves, setMoves] = useState("");
  const [ability, setAbility] = useState("");
  const [itemStatus, setItemStatus] = useState("unknown");
  const [item, setItem] = useState("");
  const [constraints, setConstraints] = useState(() =>
    newRevealedInfo(
      envelope.payload && "targetPokemonId" in envelope.payload
        ? envelope.payload.targetPokemonId
        : envelope.battleId,
    ),
  );
  const [invalidConstraints, setInvalidConstraints] = useState(false);
  const [visitLimit, setVisitLimit] = useState(128);
  const [activeVisitLimit, setActiveVisitLimit] = useState(128);
  const [message, setMessage] = useState("");
  const saved =
    envelope.payload && "eventId" in envelope.payload
      ? envelope.payload.savedInference
      : undefined;
  const savedResult = useMemo(
    () => (saved ? savedInferenceResult(saved) : null),
    [saved],
  );
  const [result, setResult] = useState<InferenceResult | null>(savedResult);
  const [scope, setScope] = useState<ProductSearchScope | null>(
    savedResult?.search.generation ?? null,
  );
  const [cancel, setCancel] = useState<(() => void) | null>(null);
  useEffect(() => {
    if (!result) return;
    let timer: ReturnType<typeof setTimeout>;
    const check = () => {
      const remaining = Date.parse(result.expiresAt) - Date.now();
      if (remaining <= 0) setResult(null);
      else timer = setTimeout(check, Math.min(remaining, 2 ** 31 - 1));
    };
    check();
    return () => clearTimeout(timer);
  }, [result]);
  useEffect(() => {
    if (!attempt) return;
    setResult(null);
    setScope(null);
    setMessage("推定を準備中です。");
    const stop = runObservationInference(
      envelope,
      (version) => session.loadCatalog(version),
      (snapshot, receive, failed) =>
        startInferenceWorker(
          { ...snapshot, master: snapshot.master as DamageMaster },
          receive,
          failed,
        ),
      (response) => {
        if (response.kind === "progress")
          setMessage(
            response.payload.cutoffReason === "candidate-generation"
              ? `候補生成の訪問数 ${response.payload.explored} 組`
              : `探索済み ${response.payload.explored} 件`,
          );
        else if (
          response.kind === "result" &&
          "targetPokemonId" in response.payload
        ) {
          setResult(response.payload);
          setScope(response.payload.search.generation ?? null);
          setMessage(
            response.payload.search.cutoffReason
              ? "探索は未完了です。未探索の候補が残っています。"
              : "指定範囲の候補を探索しました。",
          );
        } else if (response.kind === "error") {
          setResult(null);
          setMessage("推定できませんでした。");
        }
      },
      () => {
        setResult(null);
        setScope(null);
        setMessage("推定を停止しました。期限・対象・接続を確認してください。");
      },
      Date.now,
      undefined,
      async ({ battleId, revision, speciesId, signal }) => {
        const response = await fetch(
          `/api/temporary/${encodeURIComponent(battleId)}/meta?speciesId=${encodeURIComponent(speciesId)}&revision=${revision}`,
          { credentials: "same-origin", cache: "no-store", signal },
        );
        if (!response.ok) throw new Error("Reference unavailable");
        return response.json();
      },
      setScope,
      undefined,
      constraints,
      activeVisitLimit,
    );
    setCancel(() => stop);
    return stop;
  }, [session, envelope, attempt, constraints, activeVisitLimit]);
  return (
    <section aria-label="観測からの推定">
      <p>
        観測時のレベル・性格を固定し、保存時の配分・無配分・各能力だけに最大32点を配分した有限候補を交互に探索します。同じ版のカタログから合法な技・特性・道具を生成し、選択した訪問上限まで別Workerで評価します。配分はルールの合計上限以下とし、全能力配分の探索ではありません。カタログ欠損・未対応時は保存時の1候補を保持します。
        計算とHP丸めは未検証のため、ダメージによる候補除外は行いません。
        対戦参照の環境版を固定し、周辺統計の算術平均を近似事前重みに使用します（結合確率ではありません）。欠損時は未掲載候補として保持します。環境データは現在、検証用の合成データだけに対応しています。
      </p>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          try {
            setConstraints(
              parseRevealedDraft(constraints, moves, ability, itemStatus, item),
            );
            setInvalidConstraints(false);
            setActiveVisitLimit(visitLimit);
            setAttempt((n) => n + 1);
          } catch {
            setInvalidConstraints(true);
          }
        }}
      >
        <label>
          候補生成の訪問上限
          <select
            value={visitLimit}
            onChange={(event) => setVisitLimit(Number(event.target.value))}
          >
            <option value={128}>128組（初期範囲）</option>
            <option value={1024}>1024組</option>
            <option value={4096}>4096組</option>
          </select>
        </label>
        <p>
          未探索が残る場合は上限を広げて再推定できます。変更は次の推定時に適用します。
        </p>
        <fieldset>
          <legend>この推定に適用する判明情報</legend>
          <p>
            観測と同じ時点で確認できた情報を入力してください。推定結果を保存すると、この判明情報も観測と一緒に保存します。
          </p>
          <label>
            判明した技ID（空白区切り）
            <input
              value={moves}
              onChange={(event) => setMoves(event.target.value)}
            />
          </label>
          <label>
            特性ID（空欄は未判明）
            <input
              value={ability}
              onChange={(event) => setAbility(event.target.value)}
            />
          </label>
          <label>
            持ち物の判明状態
            <select
              value={itemStatus}
              onChange={(event) => setItemStatus(event.target.value)}
            >
              <option value="unknown">未判明</option>
              <option value="none">持ち物なし</option>
              <option value="known">持ち物IDを指定</option>
            </select>
          </label>
          <label>
            持ち物ID
            <input
              value={item}
              disabled={itemStatus !== "known"}
              onChange={(event) => setItem(event.target.value)}
            />
          </label>
        </fieldset>
        {invalidConstraints && (
          <p role="alert">判明情報の入力を確認してください。</p>
        )}
        <button type="submit">観測の推定を実行</button>
      </form>
      <button
        type="button"
        disabled={!cancel}
        onClick={() => {
          cancel?.();
          setCancel(null);
          setResult(null);
          setScope(null);
          setMessage("推定を取り消しました。");
        }}
      >
        推定を取り消す
      </button>
      <output aria-live="polite">
        {message ||
          (result
            ? result.search.cutoffReason
              ? "探索は未完了です。未探索の候補が残っています。"
              : "指定範囲の候補を探索しました。"
            : "")}
      </output>
      {scope && (
        <p>
          探索範囲:{" "}
          {scope.kind === "saved-build"
            ? "保存時の1候補（拡張できませんでした）"
            : "保存時の配分と有限の能力配分端点からの合法候補"}
          。生成訪問 {scope.visited} 組、供給 {scope.candidates} 件。
          {scope.complete
            ? "指定範囲の生成完了。"
            : "生成未完了・範囲外の候補があります。"}
        </p>
      )}
      {result && (
        <>
          <p>
            重みは近似スコアです。環境参照がある場合は周辺上位の組合せを近似仮説として優先します。実在構成や結合確率を示すものではなく、全合法候補の探索結果ではありません。
          </p>
          <p>候補数: {result.candidates.length}</p>
          {result.equivalenceGroups && (
            <details>
              <summary>観測した条件内の計算等価グループ</summary>
              <p>
                検証済みの計算と根拠が一致した候補だけをまとめます。
                未観測の条件での等価性は保証しません。元候補と根拠は保持します。
              </p>
              <ul>
                {result.equivalenceGroups.map((group) => (
                  <li key={group.candidateIds[0]}>
                    {group.candidateIds.join("、")}: 合算近似スコア{" "}
                    {group.weight}
                  </li>
                ))}
              </ul>
            </details>
          )}
          {result === savedResult && saved && (
            <p>
              保存結果の制約: 技{" "}
              {saved.revealedInfo.moves.join("、") || "未判明"}、 特性{" "}
              {saved.revealedInfo.abilityId ?? "未判明"}、 持ち物{" "}
              {typeof saved.revealedInfo.itemId === "string"
                ? saved.revealedInfo.itemId
                : saved.revealedInfo.itemId === null
                  ? "なし"
                  : "未判明"}
              。
              再推定する場合は、上の入力で適用する判明情報を指定してください。
            </p>
          )}
          <button
            type="button"
            disabled={
              result === savedResult ||
              envelope.finishedAt !== null ||
              !(
                envelope.payload &&
                "enabled" in envelope.payload &&
                envelope.payload.enabled
              )
            }
            onClick={() => {
              void save(result, constraints).catch(() =>
                setMessage(
                  "推定結果を保存できませんでした。再確認してください。",
                ),
              );
            }}
          >
            観測と推定結果を保存
          </button>
          {envelope.payload &&
            "enabled" in envelope.payload &&
            !envelope.payload.enabled && (
              <p>
                採用解除した観測の推定は保存できません。観測を採用して再推定してください。
              </p>
            )}
          <InferenceCalculation
            session={session}
            envelope={envelope}
            result={result}
          />
          <p>
            探索済み {result.search.explored} 件、供給済み未探索{" "}
            {result.search.unexplored} 件。
          </p>
          {result.contradictions.map((text) => (
            <p role="alert" key={text}>
              {text}
            </p>
          ))}
          <p>
            各能力値の範囲（端点が同じ候補で同時に成立する保証はありません）
          </p>
          <ul>
            {inferenceStatRanges(result).map(({ stat, label, range }) => (
              <li key={stat}>
                {label}: {range ? `${range.min}〜${range.max}` : "候補なし"}
              </li>
            ))}
          </ul>
          <details>
            <summary>観測ごとの適用根拠・未検証状態</summary>
            {result.evidence === undefined ? (
              <p>この旧形式の結果には根拠が保存されていません。</p>
            ) : result.evidence.length === 0 ? (
              <p>評価された観測はありません。</p>
            ) : (
              <ul>
                {result.evidence.map((row, index) => (
                  <li key={`${row.candidateId}:${index}`}>
                    候補 {row.candidateId} / イベント {row.eventId}:{" "}
                    {row.applied ? "適用" : "不適用"}、
                    {inferenceReason(row.reason)}
                    {row.applied && row.likelihood !== null
                      ? `（尤度 ${row.likelihood}）`
                      : ""}
                  </li>
                ))}
              </ul>
            )}
          </details>
          <ul>
            {result.candidates.map((candidate) => (
              <li key={candidate.build.id}>
                {candidate.build.speciesId}: {candidate.weight}
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
