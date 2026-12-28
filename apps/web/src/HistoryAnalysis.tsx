import { useEffect, useMemo, useState } from "react";
import type { Battle } from "../../../packages/domain/src/battle.ts";
import {
  summarizeBuildOutcomes,
  summarizeBuildSelections,
  summarizeEncounteredBuilds,
} from "../../../packages/history/src/build-outcomes.ts";
import type { SyncSession } from "../../../packages/sync/src/session.mjs";
import { MetaLookup } from "./MetaStatistics";

type History = Awaited<ReturnType<SyncSession["searchHistory"]>>;

function analyze(battles: History) {
  const input = battles as readonly Battle[];
  return {
    outcomes: summarizeBuildOutcomes(input),
    selections: summarizeBuildSelections(input),
    encounters: summarizeEncounteredBuilds(input),
  };
}

function buildKey(summary: { partyId: string; partyRevision: number }) {
  return `${summary.partyId}:${summary.partyRevision}`;
}

function rate(value: number | null) {
  return value === null ? "記録なし" : `${Math.round(value * 1000) / 10}%`;
}

export function HistoryAnalysis({
  battles,
  onAuthenticationLost,
}: {
  battles: History;
  onAuthenticationLost?: () => void;
}) {
  const analysis = useMemo(() => analyze(battles), [battles]);
  const options = analysis.outcomes.map((outcome) => ({
    key: buildKey(outcome),
    outcome,
    selection: analysis.selections.find(
      (selection) => buildKey(selection) === buildKey(outcome),
    ),
  }));
  const [selectedKey, setSelectedKey] = useState(options[0]?.key ?? "");
  const selected =
    options.find((option) => option.key === selectedKey) ?? options[0];
  const activeKey = selected?.key ?? "";
  useEffect(() => {
    if (selectedKey !== activeKey) setSelectedKey(activeKey);
  }, [activeKey, selectedKey]);
  const comparisonCandidates = useMemo(() => {
    const input = battles as readonly Battle[];
    const candidates = new Map<string, string>();
    const selectedBattles = input.filter(
      (battle) =>
        `${battle.partyId.toLowerCase()}:${battle.partyRevision}` === activeKey,
    );
    for (let index = 0; index < 6; index++) {
      for (const battle of selectedBattles) {
        const member = battle.own[index];
        if (member && !candidates.has(member.speciesId)) {
          candidates.set(
            member.speciesId,
            `第${index + 1}枠: ${member.speciesId}`,
          );
        }
      }
    }
    for (const encounter of analysis.encounters) {
      for (const speciesId of encounter.speciesIds) {
        if (!candidates.has(speciesId))
          candidates.set(speciesId, `遭遇: ${speciesId}`);
      }
    }
    return [...candidates].map(([speciesId, label]) => ({ speciesId, label }));
  }, [activeKey, analysis.encounters, battles]);
  const [selectedSpecies, setSelectedSpecies] = useState("");
  const comparisonSpecies =
    comparisonCandidates.find(
      (candidate) => candidate.speciesId === selectedSpecies,
    )?.speciesId ??
    comparisonCandidates[0]?.speciesId ??
    "";
  useEffect(() => {
    if (selectedSpecies !== comparisonSpecies)
      setSelectedSpecies(comparisonSpecies);
  }, [comparisonSpecies, selectedSpecies]);

  return (
    <section aria-label="本人の対戦分析">
      <h3>本人の対戦分析</h3>
      <p>
        本人の保存済み履歴のうち、終了済みの対戦だけを集計します。一時推定と環境統計は集計に含めません。
      </p>
      {selected && (
        <label>
          構築版
          <select
            aria-label="構築版"
            value={activeKey}
            onChange={(event) => setSelectedKey(event.target.value)}
          >
            {options.map(({ key, outcome }) => (
              <option key={key} value={key}>
                {outcome.partyId}（版 {outcome.partyRevision}）
              </option>
            ))}
          </select>
        </label>
      )}
      <div
        style={{
          display: "grid",
          gridTemplateColumns:
            "repeat(auto-fit, minmax(min(100%, 24rem), 1fr))",
          gap: "1rem",
          alignItems: "start",
        }}
      >
        <div>
          {selected ? (
            <>
              <section aria-label="勝率">
                <h4>勝率</h4>
                <p>
                  {`勝率: ${rate(selected.outcome.winRate)}（${selected.outcome.wins}/${selected.outcome.decided}）`}
                </p>
                <p>
                  {`終了 ${selected.outcome.total}件：勝ち ${selected.outcome.wins}、負け ${selected.outcome.losses}、引き分け ${selected.outcome.draws}、不明 ${selected.outcome.unknown}`}
                </p>
              </section>
              <section aria-label="選出率">
                <h4>選出率</h4>
                {selected.selection ? (
                  <>
                    <p>
                      確定 {selected.selection.known}件 / 不明{" "}
                      {selected.selection.unknown}件
                    </p>
                    {selected.selection.members.length ? (
                      <ul>
                        {selected.selection.members.map((member) => {
                          const decided = member.selected + member.notSelected;
                          return (
                            <li key={member.slot}>
                              {`第${member.slot}枠: ${rate(member.selectionRate)}（${member.selected}/${decided}）、不明 ${member.unknown}件`}
                            </li>
                          );
                        })}
                      </ul>
                    ) : (
                      <p>選出率: 記録なし</p>
                    )}
                    <h5>選出の組合せ</h5>
                    {selected.selection.combinations.length ? (
                      <ul>
                        {selected.selection.combinations.map((combination) => {
                          const slots = combination.slots.length
                            ? combination.slots
                                .map((slot) => `第${slot}枠`)
                                .join("・")
                            : "選出なし";
                          return (
                            <li
                              key={
                                combination.slots.length
                                  ? combination.slots.join(",")
                                  : "none"
                              }
                            >
                              {`${slots}: ${combination.count}回、${rate(combination.selectionRate)}（${combination.count}/${selected.selection?.known ?? 0}）`}
                            </li>
                          );
                        })}
                      </ul>
                    ) : (
                      <p>選出の組合せ: 記録なし</p>
                    )}
                  </>
                ) : (
                  <p>選出率: 記録なし</p>
                )}
              </section>
            </>
          ) : (
            <p>構築版の分析: 記録なし</p>
          )}
          <section aria-label="遭遇結果">
            <h4>遭遇結果</h4>
            <p>
              検索結果全体から、相手の6枠がそろった遭遇構築を集計しています。
            </p>
            {analysis.encounters.length ? (
              <ul>
                {analysis.encounters.map((encounter) => (
                  <li key={encounter.speciesIds.join(",")}>
                    {encounter.speciesIds.join("・")}：{encounter.count}件
                  </li>
                ))}
              </ul>
            ) : (
              <p>遭遇なし（6枠構築の記録なし）</p>
            )}
          </section>
        </div>
        <section aria-label="最新環境との比較">
          <h4>最新環境との比較</h4>
          <p>
            環境統計の欠損・旧版を0%として扱わず、取得できない場合も本人の対戦分析を消しません。
          </p>
          {comparisonCandidates.length ? (
            <>
              <label>
                比較する種族
                <select
                  aria-label="環境比較対象"
                  value={comparisonSpecies}
                  onChange={(event) => setSelectedSpecies(event.target.value)}
                >
                  {comparisonCandidates.map((candidate) => (
                    <option
                      key={candidate.speciesId}
                      value={candidate.speciesId}
                    >
                      {candidate.label}
                    </option>
                  ))}
                </select>
              </label>
              <MetaLookup
                speciesId={comparisonSpecies}
                {...(onAuthenticationLost === undefined
                  ? {}
                  : { onAuthenticationLost })}
              />
            </>
          ) : (
            <p>比較できる種族がありません。</p>
          )}
        </section>
      </div>
    </section>
  );
}
