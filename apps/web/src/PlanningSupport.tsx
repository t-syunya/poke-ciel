import { useEffect, useMemo, useState } from "react";
import type { DamageMaster } from "../../../packages/battle-engine/src/damage";
import type { MetaResult } from "../../../packages/meta/src/index";
import { parseMetaResponse } from "../../../packages/meta/src/response";
import {
  createPlanningRunner,
  type PlanningMessage,
  type PlanningPort,
} from "../../../packages/planning/src/client";
import type {
  PlanningInput,
  PlanningReport,
  PlanningSide,
} from "../../../packages/planning/src/index";
import {
  calculationContext,
  type FreeDraft,
  statKeys,
} from "./freeCalculationModel";
import { MetaContent } from "./MetaStatistics";
import PlanningWorker from "./planning.worker?worker";

const decisions: Record<string, string> = {
  met: "達成（実機未検証）",
  "not-met": "未達",
  unknown: "未対応・不明",
  before: "先行",
  after: "後行",
  tie: "同速",
};
const percent = (n: number) => `${(100 * n).toFixed(2)}%`;

function EnvironmentComparison({ speciesId }: { speciesId: string }) {
  const [response, setResponse] = useState<{
    id: string;
    result: MetaResult;
  } | null>(null);
  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    void fetch(`/api/meta?speciesId=${encodeURIComponent(speciesId)}`, {
      credentials: "same-origin",
      cache: "no-store",
      signal: controller.signal,
    })
      .then(async (result) => {
        if (!result.ok) throw new Error("Unavailable");
        return parseMetaResponse(await result.json(), speciesId);
      })
      .then((result) => {
        if (active) setResponse({ id: speciesId, result });
      })
      .catch(() => {
        if (active)
          setResponse({
            id: speciesId,
            result: { status: "unavailable", version: null, data: null },
          });
      });
    return () => {
      active = false;
      controller.abort();
    };
  }, [speciesId]);
  return response?.id === speciesId ? (
    <MetaContent result={response.result} />
  ) : (
    <p>環境統計を確認中</p>
  );
}

function Coverage({ rows }: { rows: PlanningReport["coverage"] }) {
  return (
    <table>
      <caption>
        タイプ補完（種族タイプのみ。特性・持ち物・テラスタル等は含みません）
      </caption>
      <thead>
        <tr>
          <th>攻撃タイプ</th>
          <th>各枠の倍率</th>
          <th>弱点</th>
          <th>耐性</th>
          <th>無効</th>
          <th>不明</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => (
          <tr key={r.type}>
            <th>{r.type}</th>
            <td>
              {r.factors
                .map((n) => (n === null ? "不明" : `${n}倍`))
                .join(" / ")}
            </td>
            <td>{r.weak}</td>
            <td>{r.resist}</td>
            <td>{r.immune}</td>
            <td>{r.unknown}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function PlanningResults({
  report,
  input,
  name,
}: {
  report: PlanningReport;
  input: PlanningInput;
  name: (id: string) => string;
}) {
  const [sort, setSort] = useState<"slot" | "damage" | "ko">("slot");
  const matrix = [...report.matrix].sort((a, b) => {
    if (sort === "slot") return 0;
    if (a.result.status === "unsupported")
      return b.result.status === "unsupported" ? 0 : 1;
    if (b.result.status === "unsupported") return -1;
    return sort === "damage"
      ? b.result.max - a.result.max
      : b.result.ko - a.result.ko;
  });
  const foeLabel = (i: number) =>
    `${i + 1}: ${name(input.foes[i]?.build.speciesId ?? "")}`;
  const survive = input.goal === "survive";
  const koLabel = survive ? "自分の被撃破率" : "相手の撃破率";
  const survivalLabel = survive ? "自分の生存率" : "相手の生存率";
  return (
    <>
      <p role="alert">
        すべて実機未検証の仮想比較です。未対応の数値は表示せず、推定候補の除外や登録個体の変更には使いません。
      </p>
      <p>
        版: {report.versions.dataVersion} / {report.versions.rulesetId} /{" "}
        {report.versions.engineVersion}
      </p>
      <p>
        分布:{" "}
        {input.distribution === "conditional"
          ? "通常・命中時"
          : "命中・急所率を含む無条件"}
        。各仮想敵に対する同一条件の独立反復 {input.hits}
        回。途中の回復・定数ダメージ・状態変化なし。
      </p>
      <p>
        全仮想敵で指定条件を満たす最小配分:{" "}
        {report.minimumPoints ?? "確認できず（未対応を含む）"} /
        全仮想敵に厳密に先行する最小配分:{" "}
        {report.minimumSpeedPoints ?? "確認できず"}
      </p>
      <table>
        <caption>
          自分の {input.axis} 配分0〜32（他の配分を固定、総量上限を検証）。
          {survive ? "相手から自分への攻撃" : "自分から相手への攻撃"}
        </caption>
        <thead>
          <tr>
            <th>配分</th>
            <th>実数値</th>
            <th>物理/特殊耐久指数</th>
            <th>補正後速度</th>
            <th>相手順の行動順</th>
            <th>条件</th>
            <th>
              相手別ダメージ・{koLabel}・{survivalLabel}
            </th>
          </tr>
        </thead>
        <tbody>
          {report.candidates.map((c) => (
            <tr key={c.points}>
              <th>{c.points}</th>
              <td>
                {c.stats.status === "success"
                  ? Object.entries(c.stats.stats)
                      .map(([s, value]) => `${s}:${value}`)
                      .join(" / ")
                  : c.stats.reasons.join(" / ")}
              </td>
              <td>
                {c.bulk ? `${c.bulk.physical} / ${c.bulk.special}` : "未対応"}
              </td>
              <td>
                {c.speed.status === "success"
                  ? c.speed.speed
                  : c.speed.reasons.join(" / ")}
              </td>
              <td>{c.relations.map((r) => decisions[r]).join(" / ")}</td>
              <td>{decisions[c.decision]}</td>
              <td>
                {c.targets.map((r, i) => (
                  <div key={foeLabel(i)}>
                    {foeLabel(i)}:{" "}
                    {r.status === "unsupported" ? (
                      `未対応: ${r.reason}`
                    ) : (
                      <>
                        {r.min}〜{r.max} / {koLabel} {percent(r.ko)} /{" "}
                        {survivalLabel} {percent(1 - r.ko)}{" "}
                        <meter
                          aria-label={`配分${c.points} 相手${i + 1} ${koLabel}`}
                          min={0}
                          max={1}
                          value={r.ko}
                        />
                        <details>
                          <summary>警告・仮定</summary>
                          {r.warnings.join(" / ")}
                        </details>
                      </>
                    )}
                  </div>
                ))}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <p>
        耐久指数は最大HP×防御、最大HP×特防です。確定判定は丸めた確率でなく分布の端点から判定します。
      </p>
      <h4>素早さランキング</h4>
      <p>
        同速は同速のまま表示します。技の優先度・行動順特性を含まない速度比較です。
        {input.trickRoom ? "トリックルーム順" : "通常順"}
      </p>
      <ol>
        {report.ranking.map((r) => (
          <li key={`${r.side}-${r.index}`}>
            {r.side === "ally" ? "自分" : "相手"}
            {r.index + 1}:{" "}
            {r.result.status === "success"
              ? r.result.speed
              : `未対応: ${r.result.reasons.join(" / ")}`}
          </li>
        ))}
      </ol>
      <h4>一括対面比較</h4>
      <label>
        並べ替え
        <select
          value={sort}
          onChange={(e) => setSort(e.target.value as typeof sort)}
        >
          <option value="slot">枠・技順</option>
          <option value="damage">最大ダメージ順</option>
          <option value="ko">撃破率順</option>
        </select>
      </label>
      <p>
        全習得技モードは、技を1つずつ仮に採用した比較です。同時に全技を覚えた個体ではありません。
      </p>
      <table>
        <thead>
          <tr>
            <th>自分</th>
            <th>相手</th>
            <th>技</th>
            <th>ダメージ / 撃破率 / 根拠</th>
          </tr>
        </thead>
        <tbody>
          {matrix.map((r) => (
            <tr key={`${r.ally}-${r.foe}-${r.moveId}`}>
              <td>
                {r.ally + 1}:{" "}
                {name(input.allies[r.ally]?.build.speciesId ?? "")}
              </td>
              <td>{foeLabel(r.foe)}</td>
              <td>{name(r.moveId)}</td>
              <td>
                {r.result.status === "unsupported" ? (
                  `未対応: ${r.result.reason}`
                ) : (
                  <>
                    {r.result.min}〜{r.result.max} / {percent(r.result.ko)}
                    <details>
                      <summary>警告・仮定</summary>
                      {r.result.warnings.join(" / ")}
                    </details>
                  </>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <h4>選出検討</h4>
      <Coverage rows={report.coverage} />
      <p>
        選出候補: {input.selection.map((n) => n + 1).join(" / ") || "未選択"}
      </p>
      <Coverage rows={report.selectedCoverage} />
      <p>
        合算は選択した各枠の「使用技」を1回ずつ、同じ相手の固定HPに独立に当てる仮定です。交代・行動可能性・途中の補正変化は評価しません。異なる相手へのダメージは合算しません。
      </p>
      {report.aggregate.map((r, i) => (
        <p key={foeLabel(i)}>
          {foeLabel(i)}:{" "}
          {r.status === "unsupported"
            ? `合算未対応: ${r.reason}`
            : `合算 ${r.min}〜${r.max} / 撃破率 ${percent(r.ko)}`}
        </p>
      ))}
    </>
  );
}

export function PlanningSupport({
  master,
  draft,
}: {
  master: DamageMaster;
  draft: FreeDraft;
}) {
  const [allies, setAllies] = useState<PlanningSide[]>([]);
  const [foes, setFoes] = useState<PlanningSide[]>([]);
  const [settings, setSettings] = useState({
    axis: "spe" as PlanningInput["axis"],
    goal: "attack" as PlanningInput["goal"],
    probability: 100,
    hits: 1,
    allMoves: false,
    distribution: "conditional" as PlanningInput["distribution"],
    tailwind: false,
    foeTailwind: false,
    trickRoom: false,
    selection: [] as number[],
  });
  const [message, setMessage] = useState<PlanningMessage | null>(null);
  const [job, setJob] = useState<{
    config: object;
    input: PlanningInput;
  } | null>(null);
  const [error, setError] = useState("");
  const [runner] = useState(() =>
    createPlanningRunner(
      () => new PlanningWorker() as unknown as PlanningPort,
      setMessage,
    ),
  );
  const config = useMemo(
    () => ({ draft, allies, foes, settings, master }),
    [draft, allies, foes, settings, master],
  );
  useEffect(() => {
    runner.cancel();
    setJob((prior) => (prior?.config === config ? prior : null));
    setMessage(null);
    setError("");
    return runner.cancel;
  }, [runner, config]);
  const currentAllies = allies.length ? allies : [draft.attacker];
  const currentFoes = foes.length ? foes : [draft.defender];
  const [environmentSlot, setEnvironmentSlot] = useState(0);
  const environmentBuild =
    currentFoes[Math.min(environmentSlot, currentFoes.length - 1)]?.build;
  const current = job?.config === config;
  const name = (id: string) => {
    const entry = [...master.species, ...master.moves].find((s) => s.id === id);
    return entry && "nameJa" in entry ? String(entry.nameJa) : id;
  };
  return (
    <section aria-label="育成・構築支援">
      <h3>育成・構築支援</h3>
      <p>
        上の攻撃側を調整します。複数個体・型・配分は、上の入力または登録個体の読込後に比較枠へ追加してください。比較枠はこの画面だけのコピーです。枠が空なら現在の入力を使います。
      </p>
      {(["ally", "foe"] as const).map((which) => {
        const own = which === "ally";
        const rows = own ? allies : foes;
        const setRows = own ? setAllies : setFoes;
        return (
          <fieldset key={which}>
            <legend>{own ? "自分" : "仮想敵"}比較枠（最大6）</legend>
            <button
              type="button"
              disabled={rows.length >= 6}
              onClick={() =>
                setRows([
                  ...rows,
                  structuredClone(own ? draft.attacker : draft.defender),
                ])
              }
            >
              現在の{own ? "攻撃側" : "防御側"}を追加
            </button>
            <ol>
              {rows.map((s, i) => (
                <li key={`${i}-${s.build.id}`}>
                  {name(s.build.speciesId)} / {s.build.natureId} /{" "}
                  {JSON.stringify(s.build.statPoints)} / 使用技 {name(s.moveId)}
                  <button
                    type="button"
                    onClick={() => {
                      setRows(rows.filter((_, n) => n !== i));
                      if (own) setSettings({ ...settings, selection: [] });
                    }}
                  >
                    枠{i + 1}を外す
                  </button>
                </li>
              ))}
            </ol>
          </fieldset>
        );
      })}
      <label>
        調整する能力
        <select
          value={settings.axis}
          onChange={(e) =>
            setSettings({
              ...settings,
              axis: e.target.value as PlanningInput["axis"],
            })
          }
        >
          {statKeys.map((s) => (
            <option key={s}>{s}</option>
          ))}
        </select>
      </label>
      <label>
        目標
        <select
          value={settings.goal}
          onChange={(e) =>
            setSettings({
              ...settings,
              goal: e.target.value as PlanningInput["goal"],
            })
          }
        >
          <option value="attack">相手を撃破</option>
          <option value="survive">相手の使用技を耐える</option>
        </select>
      </label>
      <label>
        指定確率（100%は確定）
        <input
          type="number"
          min={0}
          max={100}
          value={settings.probability}
          onChange={(e) =>
            setSettings({ ...settings, probability: Number(e.target.value) })
          }
        />
      </label>
      <label>
        同じ攻撃の回数
        <input
          type="number"
          min={1}
          max={4}
          value={settings.hits}
          onChange={(e) =>
            setSettings({ ...settings, hits: Number(e.target.value) })
          }
        />
      </label>
      <label>
        分布
        <select
          value={settings.distribution}
          onChange={(e) =>
            setSettings({
              ...settings,
              distribution: e.target.value as PlanningInput["distribution"],
            })
          }
        >
          <option value="conditional">通常・命中時</option>
          <option value="unconditional">命中・急所率を含む</option>
        </select>
      </label>
      {(
        [
          ["allMoves", "全習得攻撃技を比較"],
          ["tailwind", "自分のおいかぜ"],
          ["foeTailwind", "相手のおいかぜ"],
          ["trickRoom", "トリックルーム順"],
        ] as const
      ).map(([key, label]) => (
        <label key={key}>
          {label}
          <input
            type="checkbox"
            checked={settings[key]}
            onChange={(e) =>
              setSettings({ ...settings, [key]: e.target.checked })
            }
          />
        </label>
      ))}
      <fieldset>
        <legend>選出候補（最大3、確定した選出情報は変更しません）</legend>
        {currentAllies.map((s, i) => (
          <label key={`${i}-${s.build.id}`}>
            自分{i + 1} {name(s.build.speciesId)}
            <input
              type="checkbox"
              checked={settings.selection.includes(i)}
              disabled={
                !settings.selection.includes(i) &&
                settings.selection.length >= 3
              }
              onChange={(e) =>
                setSettings({
                  ...settings,
                  selection: e.target.checked
                    ? [...settings.selection, i]
                    : settings.selection.filter((n) => n !== i),
                })
              }
            />
          </label>
        ))}
      </fieldset>
      <button
        type="button"
        onClick={() => {
          try {
            const input: PlanningInput = {
              ...settings,
              probability: settings.probability / 100,
              context: calculationContext(draft, false, master),
              allies: currentAllies,
              foes: currentFoes,
            };
            setJob({ config, input: structuredClone(input) });
            setError("");
            runner.run(master, input);
          } catch {
            runner.cancel();
            setJob(null);
            setError("入力・HP・版を確認してください。");
          }
        }}
      >
        配分・対面を一括比較
      </button>
      <button
        type="button"
        onClick={() => {
          runner.cancel();
          setJob(null);
          setMessage(null);
        }}
      >
        比較をキャンセル
      </button>
      {error && <p role="alert">{error}</p>}
      {current && message?.kind === "progress" && (
        <output>
          比較中 {message.completed} / {message.total}
        </output>
      )}
      {current && message?.kind === "failed" && (
        <p role="alert">
          比較できません。入力・ルール・版・計算上限を確認してください。
        </p>
      )}
      {current && job && message?.kind === "result" && (
        <PlanningResults
          report={message.report}
          input={job.input}
          name={name}
        />
      )}
      <h4>仮想敵と最新環境の比較</h4>
      <label>
        環境を比較する相手
        <select
          value={Math.min(environmentSlot, currentFoes.length - 1)}
          onChange={(e) => setEnvironmentSlot(Number(e.target.value))}
        >
          {currentFoes.map((s, i) => (
            <option key={`${i}-${s.build.id}`} value={i}>
              {i + 1}: {name(s.build.speciesId)}
            </option>
          ))}
        </select>
      </label>
      <p>
        仮定した技・特性・持ち物・配分: {(() => {
          const build = environmentBuild;
          if (!build) return "未指定";
          return [
            build.moves.map(name).join("・"),
            build.abilityId ? name(build.abilityId) : "特性不明",
            build.itemId ? name(build.itemId) : "持ち物なし",
            build.natureId ?? "性格不明",
            build.statPoints
              ? Object.entries(build.statPoints)
                  .map(([key, value]) => `${key} ${value}`)
                  .join(" / ")
              : "配分不明",
          ].join(" / ");
        })()}
      </p>
      <EnvironmentComparison
        speciesId={
          environmentBuild?.speciesId ?? draft.defender.build.speciesId
        }
      />
    </section>
  );
}
