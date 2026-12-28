import { type ReactNode, useEffect, useState } from "react";
import type { DamageMaster } from "../../../packages/battle-engine/src/damage";
import { startMatchupWorker } from "../../../packages/battle-engine/src/worker-browser";
import type { Battle } from "../../../packages/domain/src/battle";
import type { BattleEditor } from "../../../packages/domain/src/battle-editor";
import type {
  Build,
  CalculationResult,
} from "../../../packages/domain/src/index";
import {
  battleCalculations,
  battleSelectionEntries,
  type CalculationTargets,
  createBattleCalculationRunner,
  opponentBaseline,
} from "./battleCalculationModel";
import { CatalogChoice, type NamedEntry } from "./CatalogChoice";
import { catalogDisplayName, statLabels } from "./freeCalculationPresentation";
import { NatureChoice } from "./NatureChoice";

export type BattleCatalog = Omit<DamageMaster, "species" | "moves"> & {
  species: (DamageMaster["species"][number] & NamedEntry)[];
  moves: (DamageMaster["moves"][number] & NamedEntry)[];
  abilities: NamedEntry[];
  items: NamedEntry[];
};

function calculationErrorMessage(error: unknown) {
  const invalidInput =
    "計算入力を確認してください。相手のレベル・配分などを確認してください。対戦の入力は保持しています。";
  if (!(error instanceof Error)) return invalidInput;
  if (error.message === "Stale opponent assumption")
    return "相手の計算用仮定が古くなりました。計算対象を選び直して再試行してください。";
  if (error.message === "Catalog version mismatch")
    return "カタログの版が一致しません。カタログを更新して再試行してください。";
  if (
    /^(自分|相手)の入力最大HP \d+ と計算用構築の最大HP \d+ が一致しません。最大HPまたは計算用構築を修正してください。$/.test(
      error.message,
    )
  )
    return error.message;
  return invalidInput;
}

function Results({
  master,
  battle,
  assumption,
  expand,
  title,
  targets,
}: {
  master: BattleCatalog;
  battle: Battle;
  assumption: Build;
  expand: boolean;
  title: string;
  targets: CalculationTargets;
}) {
  const fingerprint = JSON.stringify([battle, assumption, expand, targets]);
  const [display, setDisplay] = useState<{
    fingerprint: string;
    results: CalculationResult[] | null;
    failed: boolean;
  } | null>(null);
  useEffect(() => {
    const [snapshot, opponent, allMoves, selected] = JSON.parse(
      fingerprint,
    ) as [Battle, Build, boolean, CalculationTargets];
    const runner = createBattleCalculationRunner(
      () =>
        startMatchupWorker(master, snapshot.versions, () => {}, undefined, {
          distribution: "conditional",
        }),
      (results, failed) => setDisplay({ fingerprint, results, failed }),
    );
    try {
      void runner.run(
        battleCalculations(master, snapshot, opponent, allMoves, selected),
      );
    } catch {
      setDisplay({ fingerprint, results: null, failed: true });
    }
    return runner.cancel;
  }, [master, fingerprint]);
  let rows: ReturnType<typeof battleCalculations>;
  try {
    rows = battleCalculations(master, battle, assumption, expand, targets);
  } catch (error) {
    return <p role="alert">{calculationErrorMessage(error)}</p>;
  }
  const current = display?.fingerprint === fingerprint ? display : null;
  return (
    <section aria-label={title}>
      <h4>{title}</h4>
      {!rows.length && (
        <p>
          計算できる技がありません。相手の判明技を入力するか、「相手の全習得技を展開」を有効にしてください。
        </p>
      )}
      {current?.failed && (
        <p role="alert">
          計算できませんでした。対戦の入力は保持しています。「相手の全習得技を展開」を切り替えるか、状態を変更して再試行してください。
        </p>
      )}
      {rows.length > 0 && !current?.results && !current?.failed && (
        <p>計算中</p>
      )}
      <table>
        <thead>
          <tr>
            <th>方向</th>
            <th>技</th>
            <th>命中時</th>
            <th>ダメージ</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row, index) => {
            const result = current?.results?.[index];
            const damage =
              result && result.status !== "unsupported"
                ? result.distribution.outcomes
                    .filter((outcome) => outcome.probability > 0)
                    .map((outcome) => outcome.damage)
                : [];
            return (
              <tr key={`${row.side}-${row.moveId}-${row.critical}`}>
                <td>{row.side === "own" ? "与ダメージ" : "被ダメージ"}</td>
                <td>{catalogDisplayName(master.moves, row.moveId)}</td>
                <td>{row.critical ? "急所" : "通常"}</td>
                <td>
                  {!result
                    ? "—"
                    : result.status === "unsupported"
                      ? "未対応・候補を除外しません"
                      : damage.length
                        ? `${Math.min(...damage)}–${Math.max(...damage)}`
                        : "結果なし"}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {current?.results?.some(
        (result) =>
          result.status === "partial" ||
          (result.status === "success" && !result.verified),
      ) && <p role="alert">未検証の条件を含みます。計算結果は参考値です。</p>}
    </section>
  );
}

function Comparison({
  editor,
  master,
  baseline,
  targets,
}: {
  editor: BattleEditor;
  master: BattleCatalog;
  baseline: Build;
  targets: CalculationTargets;
}) {
  const [overrides, setAssumption] = useState<Partial<Build>>({});
  const assumption = { ...baseline, ...overrides };
  const [expand, setExpand] = useState(false);
  return (
    <section aria-label="対戦計算の比較">
      <p>
        未検証の計算は参考値です。統計は使用していません。相手の計算用仮定は判明情報へ保存されません。
      </p>
      <p>
        未確認のHPは満タン、ランクは0、状態異常・壁・天候・フィールドはなしとして計算します。特性・持ち物は個体の計算用値を使用します。
      </p>
      <fieldset>
        <legend>相手の計算用仮定</legend>
        <label>
          レベル
          <input
            type="number"
            min={1}
            max={100}
            value={assumption.level}
            onChange={(event) =>
              setAssumption({
                ...overrides,
                level: Number(event.target.value),
              })
            }
          />
        </label>
        <NatureChoice
          value={assumption.natureId}
          missingNameLabel="名称不明"
          unknownValueLabel="名称不明"
          onChange={(natureId) =>
            setAssumption({
              ...overrides,
              natureId: natureId as Build["natureId"],
            })
          }
        />
        {(["hp", "atk", "def", "spa", "spd", "spe"] as const).map((stat) => (
          <label key={stat}>
            {statLabels[stat]}配分
            <input
              type="number"
              min={0}
              max={32}
              value={assumption.statPoints?.[stat] ?? 0}
              onChange={(event) =>
                setAssumption({
                  ...overrides,
                  statPoints: {
                    ...(assumption.statPoints ?? {
                      hp: 0,
                      atk: 0,
                      def: 0,
                      spa: 0,
                      spd: 0,
                      spe: 0,
                    }),
                    [stat]: Number(event.target.value),
                  },
                })
              }
            />
          </label>
        ))}
        <CatalogChoice
          label="仮定の特性"
          entries={master.abilities}
          value={assumption.abilityId ?? ""}
          empty="なし"
          missingNameLabel="名称不明"
          unknownValueLabel="名称不明"
          onChange={(value) =>
            setAssumption({
              ...overrides,
              abilityId: (value || null) as Build["abilityId"],
            })
          }
        />
        <CatalogChoice
          label="仮定の持ち物"
          entries={master.items}
          value={typeof assumption.itemId === "string" ? assumption.itemId : ""}
          empty="なし"
          missingNameLabel="名称不明"
          unknownValueLabel="名称不明"
          onChange={(value) =>
            setAssumption({
              ...overrides,
              itemId: (value || null) as Build["itemId"],
            })
          }
        />
        <p>
          初期仮定:
          レベル50・配分0・がんばりや。未判明特性は先頭候補、未判明持ち物はなし。
        </p>
        <label>
          <input
            type="checkbox"
            checked={expand}
            onChange={(event) => setExpand(event.target.checked)}
          />
          相手の全習得技を展開（未対応技も表示）
        </label>
      </fieldset>
      <div className="battle-comparisons">
        <Results
          targets={targets}
          title="実際の状態で計算"
          battle={editor.battle}
          master={master}
          assumption={assumption}
          expand={expand}
        />
        {editor.virtual && (
          <Results
            targets={targets}
            title="仮想の状態で計算"
            battle={{ ...editor.battle, latest: editor.virtual }}
            master={master}
            assumption={assumption}
            expand={expand}
          />
        )}
      </div>
    </section>
  );
}

export function BattleCalculation({
  editor,
  master,
}: {
  editor: BattleEditor;
  master: BattleCatalog;
}) {
  // View-only targets never change actual active slots or persisted selections.
  const [selected, setSelected] = useState<CalculationTargets>({
    own: editor.battle.latest?.activeSlots.own[0] ?? "",
    opponent: editor.battle.latest?.activeSlots.opponent[0] ?? "",
  });
  const targets = {
    own: editor.battle.own.some((row) => row?.id === selected.own)
      ? selected.own
      : "",
    opponent: editor.battle.opponent.some(
      (row) => row?.id === selected.opponent,
    )
      ? selected.opponent
      : "",
  };
  let comparison: ReactNode;
  if (!targets.own || !targets.opponent) {
    comparison = <p>計算対象を選んでください。準備中も計算できます。</p>;
  } else {
    try {
      const baseline = opponentBaseline(
        master,
        editor.battle,
        targets.opponent,
      );
      comparison = (
        <Comparison
          key={JSON.stringify([
            editor.battle.id,
            baseline.id,
            baseline.speciesId,
          ])}
          editor={editor}
          master={master}
          baseline={baseline}
          targets={targets}
        />
      );
    } catch {
      comparison = (
        <p role="alert">
          固定版カタログの対象を確認できないため計算できません。
        </p>
      );
    }
  }
  return (
    <section aria-label="計算対象">
      <p>計算対象の変更では、実際の場・選出・判明情報は変更しません。</p>
      {(["own", "opponent"] as const).map((side) => (
        <fieldset key={side}>
          <legend>
            {side === "own" ? "自分の計算対象" : "相手の計算対象"}
          </legend>
          {battleSelectionEntries(editor.battle[side]).map(
            ({ member, slot, order, lead }) => {
              const name = catalogDisplayName(master.species, member.speciesId);
              const marker =
                member.selection.status === "selected"
                  ? lead
                    ? "先発"
                    : order === null
                      ? ""
                      : `選出順${order}`
                  : "";
              return (
                <button
                  key={member.id}
                  type="button"
                  aria-label={`${slot}: ${name}${marker ? `（${marker}）` : ""}`}
                  aria-pressed={targets[side] === member.id}
                  onClick={() => setSelected({ ...targets, [side]: member.id })}
                >
                  {`${slot}: ${name}${marker ? `（${marker}）` : ""}`}
                </button>
              );
            },
          )}
        </fieldset>
      ))}
      {comparison}
    </section>
  );
}
