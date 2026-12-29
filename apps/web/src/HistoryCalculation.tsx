import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { type Battle, battleSchema } from "../../../packages/domain/src/battle";
import type { SyncSession } from "../../../packages/sync/src/session.mjs";
import { type CatalogMaster, FreeCalculation } from "./FreeCalculation";
import {
  type HistoryCalculationTargets,
  historyCalculationDraft,
  historyCalculationTargets,
  historyOpponentAssumptions,
} from "./historyCalculationModel";

type HistoryBattle = Awaited<ReturnType<SyncSession["searchHistory"]>>[number];

export function HistoryCalculation({
  session,
  battle,
  onClose,
  onUnsaved,
}: {
  session: SyncSession;
  battle: Battle | HistoryBattle;
  onClose: () => void;
  onUnsaved?: ((value: boolean) => void) | undefined;
}) {
  const stableBattle = useMemo(() => battleSchema.parse(battle), [battle]);
  const candidates = useMemo(
    () => historyCalculationTargets(stableBattle),
    [stableBattle],
  );
  const [targets, setTargets] = useState<HistoryCalculationTargets>(
    candidates.initial,
  );
  const recordedUnsaved = useRef(false);
  const latestUnsaved = useRef(false);
  const reportUnsaved = useCallback(
    (side: "recorded" | "latest", value: boolean) => {
      if (side === "recorded") recordedUnsaved.current = value;
      else latestUnsaved.current = value;
      onUnsaved?.(recordedUnsaved.current || latestUnsaved.current);
    },
    [onUnsaved],
  );
  const reportRecordedUnsaved = useCallback(
    (value: boolean) => reportUnsaved("recorded", value),
    [reportUnsaved],
  );
  const reportLatestUnsaved = useCallback(
    (value: boolean) => reportUnsaved("latest", value),
    [reportUnsaved],
  );
  const resetUnsaved = useCallback(() => {
    recordedUnsaved.current = false;
    latestUnsaved.current = false;
    onUnsaved?.(false);
  }, [onUnsaved]);
  useEffect(() => resetUnsaved, [resetUnsaved]);
  const assumptions = useMemo(
    () =>
      historyOpponentAssumptions(
        stableBattle.opponent.find((row) => row?.id === targets.opponent) ??
          null,
      ),
    [stableBattle, targets.opponent],
  );
  const opponentUnknownItem = useMemo(() => {
    const opponent = stableBattle.opponent.find(
      (row) => row?.id === targets.opponent,
    );
    return (
      typeof opponent?.revealed.itemId === "object" &&
      opponent.revealed.itemId !== null
    );
  }, [stableBattle, targets.opponent]);
  const recordedDraft = useCallback(
    (master: CatalogMaster) =>
      historyCalculationDraft(stableBattle, master, "recorded", targets),
    [stableBattle, targets],
  );
  const latestDraft = useCallback(
    (master: CatalogMaster) =>
      historyCalculationDraft(stableBattle, master, "latest", targets),
    [stableBattle, targets],
  );
  const ready =
    candidates.own.some((row) => row.id === targets.own) &&
    candidates.opponent.some((row) => row.id === targets.opponent);
  return (
    <section aria-label="履歴の当時版と最新版の計算比較">
      <h3>当時版と最新版の計算比較</h3>
      <p>
        保存済み履歴の開始構築と判明情報を複製し、未判明部分は計算用の仮定で補います。期限切れの推定結果は再現しません。
      </p>
      <p>
        版を取得できない場合、別の版で代用しません。当時版と最新版は独立した仮想下書きです。
      </p>
      <button
        type="button"
        onClick={() => {
          resetUnsaved();
          onClose();
        }}
      >
        比較を閉じる
      </button>
      <fieldset>
        <legend>履歴の計算対象</legend>
        <label>
          自分の個体
          <select
            aria-label="履歴の自分の個体"
            value={targets.own}
            onChange={(event) => {
              resetUnsaved();
              setTargets((current) => ({
                ...current,
                own: event.target.value,
              }));
            }}
          >
            {candidates.own.map((row) => (
              <option key={row.id} value={row.id}>
                第{row.slot}枠・{row.speciesId}
              </option>
            ))}
          </select>
        </label>
        <label>
          相手の個体
          <select
            aria-label="履歴の相手の個体"
            value={targets.opponent}
            onChange={(event) => {
              resetUnsaved();
              setTargets((current) => ({
                ...current,
                opponent: event.target.value,
              }));
            }}
          >
            {candidates.opponent.map((row) => (
              <option key={row.id} value={row.id}>
                第{row.slot}枠・{row.speciesId}
              </option>
            ))}
          </select>
        </label>
      </fieldset>
      {!ready ? (
        <p role="alert">
          履歴に計算できる自分の開始構築と相手の個体がありません。
        </p>
      ) : (
        <div
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(auto-fit, minmax(28rem, 1fr))",
            gap: "1rem",
            alignItems: "start",
          }}
        >
          <FreeCalculation
            key={`recorded:${stableBattle.id}:${targets.own}:${targets.opponent}`}
            session={session}
            embedded
            heading={`当時版（${stableBattle.versions.dataVersion}）`}
            version={stableBattle.versions.dataVersion}
            initialDraft={recordedDraft}
            assumptionNote={assumptions}
            opponentUnknownItem={opponentUnknownItem}
            onUnsaved={reportRecordedUnsaved}
          />
          <FreeCalculation
            key={`latest:${stableBattle.id}:${targets.own}:${targets.opponent}`}
            session={session}
            embedded
            heading="最新版"
            version={null}
            initialDraft={latestDraft}
            assumptionNote={assumptions}
            opponentUnknownItem={opponentUnknownItem}
            onUnsaved={reportLatestUnsaved}
          />
        </div>
      )}
    </section>
  );
}
