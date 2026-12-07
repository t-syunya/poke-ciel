import { useEffect, useState } from "react";
import type { DamageMaster } from "../../../packages/battle-engine/src/damage";
import { startMatchupWorker } from "../../../packages/battle-engine/src/worker-browser";
import type { Battle } from "../../../packages/domain/src/battle";
import type {
  CalculationResult,
  InferenceResult,
  TemporaryEnvelope,
} from "../../../packages/domain/src/index";
import { selectCandidates } from "../../../packages/inference/src/search";
import type { SyncSession } from "../../../packages/sync/src/session.mjs";
import { createBattleCalculationRunner } from "./battleCalculationModel";
import {
  type InferenceCalculationMode,
  inferenceCalculationExpiry,
  inferenceCalculations,
  inferenceCalculationVersions,
  watchInferenceCalculationExpiry,
} from "./inferenceCalculationModel";

export function InferenceCalculation({
  envelope,
  result,
  session,
}: {
  envelope: TemporaryEnvelope;
  result: InferenceResult;
  session: SyncSession;
}) {
  const [mode, setMode] = useState<InferenceCalculationMode>("most-likely");
  const [specified, setSpecified] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [conditions, setConditions] = useState<"observed" | "latest">(
    "observed",
  );
  const [display, setDisplay] = useState<{
    results: CalculationResult[] | null;
    failed: boolean;
    reason?: string;
  } | null>(null);
  useEffect(() => {
    setDisplay(null);
    if (!attempt) return;
    let stopped = false;
    let runner: ReturnType<typeof createBattleCalculationRunner> | undefined;
    let snapshot: Battle | undefined;
    let verifying = false;
    const stop = () => {
      stopped = true;
      runner?.cancel();
    };
    const verify = async () => {
      if (conditions !== "latest") return;
      const current = await session.loadLocalBattle(envelope.battleId);
      if (
        !snapshot ||
        JSON.stringify(current.payload) !== JSON.stringify(snapshot)
      )
        throw new TypeError("Battle changed; apply again");
    };
    const refresh = window.setInterval(() => {
      if (conditions !== "latest" || !snapshot || stopped || verifying) return;
      verifying = true;
      void verify()
        .catch(() => {
          stop();
          setDisplay(null);
        })
        .finally(() => {
          verifying = false;
        });
    }, 250);
    const cancelExpiry = watchInferenceCalculationExpiry(
      inferenceCalculationExpiry(envelope, result),
      () => {
        stop();
        setDisplay(null);
      },
    );
    void (async () => {
      try {
        const catalog = await session.loadCatalog(result.versions.dataVersion);
        if (conditions === "latest")
          snapshot = (await session.loadLocalBattle(envelope.battleId)).payload;
        if (stopped) return;
        const rows = inferenceCalculations(
          envelope,
          result,
          mode,
          specified || undefined,
          Date.now(),
          snapshot,
          catalog.master as DamageMaster,
        );
        if (catalog.dataVersion !== result.versions.dataVersion || !rows.length)
          throw new TypeError("No available calculation candidates");
        runner = createBattleCalculationRunner(
          () =>
            startMatchupWorker(
              catalog.master as DamageMaster,
              inferenceCalculationVersions(result),
              () => {},
              undefined,
              { distribution: "conditional" },
            ),
          (results, failed) => {
            if (stopped) return;
            if (results === null && !failed) return;
            void (async () => {
              await verify();
              if (stopped) return;
              inferenceCalculations(
                envelope,
                result,
                mode,
                specified || undefined,
                Date.now(),
                snapshot,
                catalog.master as DamageMaster,
              );
              setDisplay({ results, failed });
            })().catch(() => {
              stop();
              setDisplay(null);
            });
          },
        );
        await runner.run(rows);
      } catch (error) {
        if (!stopped)
          setDisplay({
            results: null,
            failed: true,
            reason: error instanceof Error ? error.message : "",
          });
      }
    })();
    return () => {
      cancelExpiry();
      window.clearInterval(refresh);
      stop();
    };
  }, [session, envelope, result, mode, specified, attempt, conditions]);
  return (
    <section aria-label="推定候補の計算比較">
      <p>
        観測時の技を使い、選択した状態で候補を比較します。最新状態では端末の同期済み対戦を使い、相手側の比較対象の構築がない場合は観測時の構築を仮定します。未同期の編集がある場合は同期後に再適用してください。状態不明は不明のまま計算します。実際の状態・判明情報・観測は変更しません。
        「全候補」は探索済みの表示候補だけです。未探索・未検証条件があり、耐久の保証には使えません。
      </p>
      <label>
        比較する状態
        <select
          value={conditions}
          onChange={(event) => {
            setAttempt(0);
            setDisplay(null);
            setConditions(
              event.target.value === "latest" ? "latest" : "observed",
            );
          }}
        >
          <option value="observed">観測時の状態</option>
          <option value="latest">端末の最新対戦状態</option>
        </select>
      </label>
      <label>
        計算モード
        <select
          value={mode}
          onChange={(event) => {
            setAttempt(0);
            setDisplay(null);
            setMode(event.target.value as InferenceCalculationMode);
          }}
        >
          <option value="most-likely">最有力候補</option>
          <option value="likely">有力候補（先頭スコアの10%以上）</option>
          <option value="all">全候補</option>
          <option value="specified">指定候補</option>
        </select>
      </label>
      {mode === "specified" && (
        <label>
          指定候補
          <select
            value={specified}
            onChange={(event) => {
              setAttempt(0);
              setDisplay(null);
              setSpecified(event.target.value);
            }}
          >
            <option value="">候補を選択</option>
            {result.candidates.map(({ build, weight }) => (
              <option key={build.id} value={build.id}>
                {build.id}（近似スコア {weight}）
              </option>
            ))}
          </select>
        </label>
      )}
      <button
        type="button"
        disabled={
          !result.candidates.length || (mode === "specified" && !specified)
        }
        onClick={() => setAttempt((n) => n + 1)}
      >
        選択したモードを計算入力に適用
      </button>
      {display?.failed && (
        <p role="alert">
          計算できませんでした。対象・期限・版を確認してください。
          {display.reason}
        </p>
      )}
      {attempt > 0 && display === null && (
        <p>
          計算の準備中、または期限・対戦状態が変わりました。変更後は再適用してください。
        </p>
      )}
      {display?.results && (
        <>
          <p>未検証の参考値です。未対応の結果で推定候補を除外しません。</p>
          <ol>
            {display.results.map((row, index) => {
              const candidate =
                selectCandidates(result, mode, specified)[index]?.build.id ??
                String(index + 1);
              const damage =
                row.status === "unsupported"
                  ? []
                  : row.distribution.outcomes
                      .filter((v) => v.probability > 0)
                      .map((v) => v.damage);
              return (
                <li key={candidate}>
                  {candidate}:{" "}
                  {row.status === "unsupported"
                    ? "未対応"
                    : damage.length
                      ? `命中時 ${Math.min(...damage)}〜${Math.max(...damage)}`
                      : "結果なし"}
                </li>
              );
            })}
          </ol>
        </>
      )}
    </section>
  );
}
