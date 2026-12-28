import { useCallback, useEffect, useRef, useState } from "react";
import { exportHistoryCsv } from "../../../packages/history/src/export-csv.ts";
import { exportHistoryJson } from "../../../packages/history/src/export-json.ts";
import {
  HISTORY_JSON_MAX_BYTES,
  parseHistoryJson,
} from "../../../packages/history/src/import-json.ts";
import type { HistoryFilter } from "../../../packages/history/src/search.ts";
import type { SyncSession } from "../../../packages/sync/src/session.mjs";
import { HistoryAnalysis } from "./HistoryAnalysis";
import { HistoryCalculation } from "./HistoryCalculation";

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

const fields = {
  from: "開始日時（下限）",
  to: "開始日時（上限）",
  partyId: "構築UUID",
  opponent: "相手の種族ID",
  rulesetId: "ルールID",
  tag: "タグ",
};

function instant(value: string) {
  const match =
    /^(\d{4}|\+(?!00)\d{6}|-(?!000000)\d{6})-(\d\d)-(\d\d)T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?(?:Z|[+-](?:(?:0\d|1[0-3]):[0-5]\d|14:00))$/.exec(
      value,
    );
  if (!match) return Number.NaN;
  const cycleYear = 2000 + (Number(match[1]) % 400);
  const month = Number(match[2]);
  const lastDay = new Date(Date.UTC(cycleYear, month, 0)).getUTCDate();
  return Number(match[3]) > lastDay ? Number.NaN : Date.parse(value);
}

export function validPeriod({ from, to }: HistoryFilter) {
  return (from ? instant(from) : -Infinity) <= (to ? instant(to) : Infinity);
}

function downloadHistory(filename: string, type: string, content: string) {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  try {
    link.click();
  } finally {
    URL.revokeObjectURL(url);
  }
}

export function BattleHistory({
  session,
  visible,
}: {
  session: SyncSession;
  visible: boolean;
}) {
  const [filter, setFilter] = useState<HistoryFilter | null>({});
  const [rows, setRows] = useState<History | "failed" | null>(null);
  const [comparison, setComparison] = useState<History[number] | null>(null);
  const [importPreview, setImportPreview] = useState<
    number | "failed" | "too-large" | "unreadable" | null
  >(null);
  const importRequest = useRef(0);
  useEffect(() => {
    let request: AbortController | undefined;
    function search() {
      request?.abort();
      setRows(null);
      if (!visible || document.hidden || !filter) return;
      request = new AbortController();
      const { signal } = request;
      const generation = session.generation;
      const publish = (result: History | "failed") => {
        if (!signal.aborted && generation === session.generation)
          setRows(result);
      };
      void session
        .searchHistory(filter, signal)
        .then(publish, () => publish("failed"));
    }
    document.addEventListener("visibilitychange", search);
    search();
    return () => {
      document.removeEventListener("visibilitychange", search);
      request?.abort();
    };
  }, [session, filter, visible]);
  const generation = session.generation;
  const onAuthenticationLost = useCallback(() => {
    if (session.generation === generation) session.hide();
  }, [session, generation]);
  async function previewHistoryJson(file: File | undefined) {
    const request = ++importRequest.current;
    setImportPreview(null);
    if (!file) return;
    if (file.size > HISTORY_JSON_MAX_BYTES) {
      setImportPreview("too-large");
      return;
    }
    let bytes: ArrayBuffer;
    try {
      bytes = await file.arrayBuffer();
    } catch {
      if (request === importRequest.current) setImportPreview("unreadable");
      return;
    }
    try {
      const parsed = parseHistoryJson(
        new TextDecoder("utf-8", { fatal: true }).decode(bytes),
      );
      if (request === importRequest.current)
        setImportPreview(parsed.battles.length);
    } catch {
      if (request === importRequest.current) setImportPreview("failed");
    }
  }

  return (
    <>
      <form
        autoComplete="off"
        onSubmit={(event) => {
          event.preventDefault();
          const criteria = Object.fromEntries(
            new FormData(event.currentTarget),
          );
          setRows(null);
          setComparison(null);
          setFilter(validPeriod(criteria) ? criteria : null);
        }}
      >
        <p>
          開始日時は両端を含みます。例：2026-12-06T09:00:00.000+09:00（Zも可）
        </p>
        {Object.entries(fields).map(([name, label]) => (
          <label key={name}>
            {label}
            <input name={name} />
          </label>
        ))}
        <label>
          勝敗
          <select name="outcome">
            <option value="">すべて</option>
            {Object.entries(outcomes).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <button type="submit">履歴を検索</button>
      </form>
      {filter ? (
        <>
          {results(rows, setComparison, onAuthenticationLost)}
          {rows !== null && rows !== "failed" && (
            <>
              <button
                type="button"
                onClick={() =>
                  downloadHistory(
                    "battle-history.csv",
                    "text/csv;charset=utf-8",
                    exportHistoryCsv(
                      rows as Parameters<typeof exportHistoryCsv>[0],
                      filter,
                    ),
                  )
                }
              >
                CSVをダウンロード
              </button>
              <button
                type="button"
                onClick={() =>
                  downloadHistory(
                    "battle-history.json",
                    "application/json;charset=utf-8",
                    exportHistoryJson(
                      rows as Parameters<typeof exportHistoryJson>[0],
                    ),
                  )
                }
              >
                JSONをダウンロード
              </button>
            </>
          )}
          {comparison && (
            <HistoryCalculation
              key={String(comparison.id)}
              session={session}
              battle={comparison}
              onClose={() => setComparison(null)}
            />
          )}
        </>
      ) : (
        <p role="alert">
          開始日時の形式・時差・範囲と上下限の順序を確認してください。
        </p>
      )}
      <section aria-label="履歴JSONの取込プレビュー">
        <h3>履歴JSONの取込プレビュー</h3>
        <label>
          履歴JSONファイル
          <input
            accept=".json,application/json"
            type="file"
            onChange={(event) => {
              const file = event.currentTarget.files?.[0];
              event.currentTarget.value = "";
              void previewHistoryJson(file);
            }}
          />
        </label>
        {importPreview === "failed" ? (
          <p role="alert">
            履歴JSONを読み込めません。形式・版・項目を確認してください。
          </p>
        ) : importPreview === "unreadable" ? (
          <p role="alert">
            履歴JSONファイルを読み込めません。ファイルの状態を確認して再選択してください。
          </p>
        ) : importPreview === "too-large" ? (
          <p role="alert">
            履歴JSONが大きすぎます（上限: {HISTORY_JSON_MAX_BYTES}
            バイト）。検索条件を絞って出力し直してください。
          </p>
        ) : importPreview !== null ? (
          <output>取込候補: {importPreview}件</output>
        ) : null}
        {importPreview !== null && (
          <button
            type="button"
            onClick={() => {
              importRequest.current++;
              setImportPreview(null);
            }}
          >
            取消
          </button>
        )}
      </section>
    </>
  );
}

function results(
  rows: History | "failed" | null,
  setComparison: (battle: History[number] | null) => void,
  onAuthenticationLost: () => void,
) {
  if (rows === null) return <output>対戦履歴を取得中です。</output>;
  if (rows === "failed")
    return (
      <p role="alert">対戦履歴を取得できません。画面を開き直してください。</p>
    );
  if (!rows.length)
    return (
      <>
        <p>条件に一致する同期済みの終了した対戦はありません。</p>
        <HistoryAnalysis
          battles={rows}
          onAuthenticationLost={onAuthenticationLost}
        />
      </>
    );
  const list = (
    <ol>
      {rows.map((battle) => {
        const { id, startedAt, partyId, versions, own, opponent, result } =
          battle;
        return (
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
            <button type="button" onClick={() => setComparison(battle)}>
              当時版と最新版を比較
            </button>
          </li>
        );
      })}
    </ol>
  );
  return (
    <>
      <HistoryAnalysis
        battles={rows}
        onAuthenticationLost={onAuthenticationLost}
      />
      {list}
    </>
  );
}
