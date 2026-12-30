import { useCallback, useEffect, useRef, useState } from "react";
import type { DamageMaster } from "../../../packages/battle-engine/src/damage";
import { ordinaryMoveRates } from "../../../packages/battle-engine/src/move-distribution";
import {
  calculateStats,
  validatePokemon,
} from "../../../packages/battle-engine/src/stats";
import { startMatchupWorker } from "../../../packages/battle-engine/src/worker-browser";
import {
  type Build,
  buildSchema,
  type CalculationResult,
  individualSchema,
} from "../../../packages/domain/src/index";
import type { SyncSession } from "../../../packages/sync/src/session.mjs";
import { CalculationCorrections } from "./CalculationCorrections";
import { CatalogChoice, type NamedEntry } from "./CatalogChoice";
import {
  type CalculationSide,
  calculationContext,
  calculationSide,
  createFreeCalculationRunner,
  type FreeDraft,
  importCalculationIndividual,
  refreshCalculationHp,
  restoreCalculationDraft,
  statKeys,
  summarizeCalculation,
  swapCalculation,
} from "./freeCalculationModel";
import {
  catalogDisplayName,
  correctionInputLabel,
  distributionConditionLabel,
  legalitySummary,
  presentCalculationResult,
  rankLabels,
  rulesetDisplayName,
  screenLabels,
  statLabels,
  statusLabels,
  terrainLabel,
  terrainLabels,
  validationReasonsLabel,
  weatherLabel,
  weatherLabels,
} from "./freeCalculationPresentation";
import { knownHistoryCalculationDiagnostic } from "./historyCalculationModel";
import { NatureChoice } from "./NatureChoice";
import { PlanningSupport } from "./PlanningSupport";

export type CatalogMaster = Omit<
  DamageMaster,
  "species" | "moves" | "rulesets"
> & {
  species: (DamageMaster["species"][number] & NamedEntry)[];
  moves: (DamageMaster["moves"][number] & NamedEntry)[];
  rulesets: (DamageMaster["rulesets"][number] & { nameJa?: string })[];
  abilities: NamedEntry[];
  items: NamedEntry[];
};

const resultTitles = [
  "通常（命中時）",
  "急所（命中時）",
  "命中・急所率を含む無条件分布",
];
const missingNameProps = {
  missingNameLabel: "名称不明",
  unknownValueLabel: "名称不明",
} as const;

function initialBuild(master: DamageMaster): Build {
  const species = master.species[0];
  if (!species) throw new Error("Empty catalog");
  return buildSchema.parse({
    schemaVersion: 1,
    revision: 0,
    id: crypto.randomUUID(),
    speciesId: species.id,
    level: 50,
    stats: { hp: 0, atk: 0, def: 0, spa: 0, spd: 0, spe: 0 },
    statPoints: { hp: 0, atk: 0, def: 0, spa: 0, spd: 0, spe: 0 },
    natureId: "hardy",
    abilityId: species.abilities[0] ?? null,
    itemId: species.requiredItems?.[0] ?? null,
    moves: species.learnset.slice(0, 4),
  });
}

function SideEditor({
  label,
  value,
  master,
  rulesetId,
  change,
  itemEmpty = "なし",
}: {
  label: string;
  value: CalculationSide;
  master: CatalogMaster;
  rulesetId: string;
  change: (side: CalculationSide) => void;
  itemEmpty?: string;
}) {
  const species = master.species.find(
    (row) => row.id === value.build.speciesId,
  );
  const rule = master.rulesets.find((row) => row.id === rulesetId);
  const stats = calculateStats(master, rulesetId, value.build);
  const legality = validatePokemon(master, rulesetId, value.build);
  const buildChange = (patch: Partial<Build>) =>
    change({ ...value, build: { ...value.build, ...patch } });
  return (
    <fieldset>
      <legend>{label}</legend>
      <CatalogChoice
        {...missingNameProps}
        label="種族・フォルム"
        entries={master.species}
        value={value.build.speciesId}
        onChange={(id) => {
          const next = master.species.find((row) => row.id === id);
          if (!next || next.id === value.build.speciesId) return;
          const { level } = value.build;
          change(
            calculationSide(
              buildSchema.parse({
                ...value.build,
                level:
                  Number.isInteger(level) && level >= 1 && level <= 100
                    ? level
                    : 50,
                speciesId: next.id,
                abilityId: next.abilities[0] ?? null,
                itemId: next.requiredItems?.[0] ?? null,
                moves: next.learnset.slice(0, 4),
              }),
            ),
          );
        }}
      />
      <label>
        レベル
        <input
          type="number"
          min={1}
          max={100}
          value={value.build.level || ""}
          onChange={(event) =>
            buildChange({ level: Number(event.target.value) })
          }
        />
      </label>
      <NatureChoice
        value={value.build.natureId}
        onChange={(natureId) =>
          buildChange({ natureId: natureId as Build["natureId"] })
        }
        {...missingNameProps}
      />
      <CatalogChoice
        {...missingNameProps}
        unknownValueLabel={catalogDisplayName(
          master.abilities,
          value.build.abilityId,
        )}
        label="特性"
        empty="不明"
        entries={master.abilities.filter((row) =>
          species?.abilities.includes(row.id),
        )}
        value={value.build.abilityId ?? ""}
        onChange={(id) => {
          const abilityId = (id || null) as Build["abilityId"];
          change({
            ...value,
            build: { ...value.build, abilityId },
            state: { ...value.state, abilityId },
          });
        }}
      />
      <CatalogChoice
        {...missingNameProps}
        unknownValueLabel={catalogDisplayName(master.items, value.build.itemId)}
        label="持ち物"
        entries={master.items.filter((row) => rule?.items.includes(row.id))}
        empty={itemEmpty}
        value={value.build.itemId ?? ""}
        onChange={(id) => {
          const itemId = (id || null) as Build["itemId"];
          change({
            ...value,
            build: { ...value.build, itemId },
            state: { ...value.state, itemId },
          });
        }}
      />
      {statKeys.map((key) => (
        <label key={key}>
          {statLabels[key]}配分
          <input
            type="number"
            min={0}
            max={32}
            value={value.build.statPoints?.[key] ?? 0}
            onChange={(event) => {
              const points = Number(event.target.value);
              if (!Number.isInteger(points) || points < 0 || points > 32)
                return;
              buildChange({
                statPoints: {
                  hp: 0,
                  atk: 0,
                  def: 0,
                  spa: 0,
                  spd: 0,
                  spe: 0,
                  ...value.build.statPoints,
                  [key]: points,
                },
              });
            }}
          />
        </label>
      ))}
      <p>合法性: {legalitySummary(legality)}</p>
      {stats.status === "success" ? (
        <p>
          実数値（実機未検証）:{" "}
          {statKeys
            .map((key) => `${statLabels[key]} ${stats.stats[key]}`)
            .join(" / ")}
        </p>
      ) : (
        <p>実数値未対応: {validationReasonsLabel(stats.reasons)}</p>
      )}
      {[0, 1, 2, 3].map((slot) => (
        <CatalogChoice
          {...missingNameProps}
          unknownValueLabel={catalogDisplayName(
            master.moves,
            value.build.moves[slot] ?? null,
          )}
          key={slot}
          label={`技${slot + 1}`}
          entries={master.moves.filter((row) =>
            species?.learnset.includes(row.id),
          )}
          empty="空枠"
          value={value.build.moves[slot] ?? ""}
          onChange={(id) => {
            const moves = [...value.build.moves];
            moves[slot] = id as Build["moves"][number];
            const build = { ...value.build, moves: moves.filter(Boolean) };
            change({
              ...value,
              build,
              moveId: build.moves.includes(
                value.moveId as Build["moves"][number],
              )
                ? value.moveId
                : (build.moves[0] ?? ""),
            });
          }}
        />
      ))}
      <label>
        使用技
        <select
          value={value.moveId}
          onChange={(event) => change({ ...value, moveId: event.target.value })}
        >
          <option value="">未指定</option>
          {value.moveId &&
            !value.build.moves.includes(
              value.moveId as Build["moves"][number],
            ) && (
              <option value={value.moveId}>
                {catalogDisplayName(master.moves, value.moveId)}
              </option>
            )}
          {value.build.moves.map((id, i) => (
            <option key={`${i}-${id}`} value={id}>
              {catalogDisplayName(master.moves, id)}
            </option>
          ))}
        </select>
      </label>
      <label>
        現在HP（空欄は満タン）
        <input
          type="number"
          min={0}
          max={stats.status === "success" ? stats.stats.hp : undefined}
          value={
            value.state.currentHp?.kind === "exact"
              ? value.state.currentHp.value
              : ""
          }
          onChange={(event) => {
            const hp = Number(event.target.value);
            change({
              ...value,
              state: {
                ...value.state,
                currentHp:
                  event.target.value === ""
                    ? null
                    : {
                        kind: "exact",
                        value: hp,
                        full:
                          stats.status === "success" && hp === stats.stats.hp,
                        fainted: hp === 0,
                      },
              },
            });
          }}
        />
      </label>
      <label>
        状態
        <select
          value={value.state.status ?? ""}
          onChange={(event) =>
            change({
              ...value,
              state: {
                ...value.state,
                status: (event.target.value ||
                  null) as CalculationSide["state"]["status"],
              },
            })
          }
        >
          {(["healthy", "brn", "par", "slp", "psn", "tox", "frz"] as const).map(
            (id) => (
              <option key={id} value={id}>
                {statusLabels[id]}
              </option>
            ),
          )}
          <option value="">不明</option>
        </select>
      </label>
      {Object.keys(value.state.ranks).map((key) => {
        const rank = key as keyof CalculationSide["state"]["ranks"];
        return (
          <label key={rank}>
            {rankLabels[rank]}ランク
            <input
              type="number"
              min={-6}
              max={6}
              value={value.state.ranks[rank] ?? ""}
              onChange={(event) =>
                change({
                  ...value,
                  state: {
                    ...value.state,
                    ranks: {
                      ...value.state.ranks,
                      [rank]:
                        event.target.value === ""
                          ? null
                          : Number(event.target.value),
                    },
                  },
                })
              }
            />
          </label>
        );
      })}
      {(["reflect", "lightScreen", "auroraVeil"] as const).map((key) => (
        <label key={key}>
          {screenLabels[key]}
          <input
            type="checkbox"
            checked={value.screens[key] === true}
            onChange={(event) =>
              change({
                ...value,
                screens: { ...value.screens, [key]: event.target.checked },
              })
            }
          />
        </label>
      ))}
    </fieldset>
  );
}

function Result({
  title,
  result,
  draft,
  master,
}: {
  title: string;
  result: CalculationResult;
  draft: FreeDraft;
  master: CatalogMaster;
}) {
  const summary = summarizeCalculation(master, draft, result);
  const presented = presentCalculationResult(result, master);
  if (!summary || presented.status === "unsupported")
    return (
      <section aria-label={title}>
        <h4>{title}</h4>
        <output>
          数値未対応:{" "}
          {presented.status === "unsupported"
            ? presented.reason
            : "入力・版・HPを確認してください"}
        </output>
      </section>
    );
  const rates =
    presented.distribution.condition === "unconditional"
      ? ordinaryMoveRates(master, calculationContext(draft, false, master))
      : null;
  return (
    <section aria-label={title}>
      <h4>{title}</h4>
      {!presented.verified && (
        <p role="alert">
          実機未検証の計算です。候補除外の根拠には使用しないでください。
        </p>
      )}
      {presented.status === "partial" && (
        <p>
          {[
            ...presented.assumptions.filter(
              (line) => !line.startsWith("補正内訳（"),
            ),
            ...presented.warnings,
          ].join(" / ")}
        </p>
      )}
      <CalculationCorrections result={presented} />
      <p>
        ダメージ {summary.min}〜{summary.max}（最大HPの{" "}
        {summary.minPercent.toFixed(1)}〜{summary.maxPercent.toFixed(1)}%）
      </p>
      <meter
        aria-label="現在HP"
        min={0}
        max={summary.maxHp}
        value={summary.remainingHp}
      />
      <p>
        HP {summary.remainingHp} / {summary.maxHp}
      </p>
      <p>
        分布条件: {distributionConditionLabel(presented.distribution.condition)}
        。同一条件の独立反復、回復・定数ダメージ・途中の状態変化なし。
      </p>
      <p>
        最短撃破:{" "}
        {summary.possibleHits === null
          ? "撃破不可"
          : `${summary.possibleHits}回`}{" "}
        / 確定数:{" "}
        {summary.guaranteedHits === null
          ? "有限回では保証なし"
          : `${summary.guaranteedHits}回`}
      </p>
      {rates && (
        <p>
          最終命中率（実機未検証）: {(100 * rates.hitProbability).toFixed(2)}% /
          命中した各打の急所率: {(100 * rates.criticalGivenHit).toFixed(2)}%
        </p>
      )}
      {summary.ko.map((row) => (
        <p key={row.hits}>
          {row.hits}回の撃破率 {(100 * row.probability).toFixed(2)}%
          {summary.guaranteedHits !== null && row.hits >= summary.guaranteedHits
            ? "（確定）"
            : ""}
        </p>
      ))}
      <p>
        撃破率は小数第2位までの丸め表示です。確定の判定は分布の最小ダメージに基づきます。
      </p>
      <details>
        <summary>ダメージ分布</summary>
        <table>
          <thead>
            <tr>
              <th>ダメージ</th>
              <th>確率</th>
            </tr>
          </thead>
          <tbody>
            {presented.distribution.outcomes.map((row) => (
              <tr key={row.damage}>
                <td>{row.damage}</td>
                <td>{(100 * row.probability).toFixed(3)}%</td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
      <p>補正入力: {correctionInputLabel(draft, master)}</p>
    </section>
  );
}

function Calculator({
  master,
  stale,
  session,
  onUnsaved,
  initialDraft,
  persist = true,
  assumptionNote,
  opponentUnknownItem = false,
}: {
  master: CatalogMaster;
  stale: boolean;
  session: SyncSession;
  onUnsaved?: ((value: boolean) => void) | undefined;
  initialDraft?: FreeDraft | undefined;
  persist?: boolean;
  assumptionNote?: string[] | undefined;
  opponentUnknownItem?: boolean;
}) {
  const [initial] = useState(() => {
    if (initialDraft) {
      if (initialDraft.versions.dataVersion !== master.dataVersion)
        throw new Error("Catalog version mismatch");
      return {
        draft: structuredClone(initialDraft),
        message:
          "履歴から複製した仮想下書きです。保存済みの履歴やほかの版には反映しません",
      };
    }
    let message = "未保存の下書き";
    try {
      const saved = session.loadCalculationDraft(master.dataVersion);
      if (saved) {
        if (saved.context.versions.engineVersion !== "m02-v2")
          throw new Error("Unknown engine");
        return {
          draft: restoreCalculationDraft(saved),
          message: "この端末の下書きを復元しました",
        };
      }
    } catch {
      message = "下書きを復元できません。以前の保存値は保持しています";
    }
    return {
      draft: {
        versions: {
          dataVersion: master.dataVersion,
          rulesetId: master.rulesets[0]?.id ?? "",
          engineVersion: "m02-v2",
        },
        attacker: calculationSide(initialBuild(master)),
        defender: calculationSide(initialBuild(master)),
        weather: "none",
        terrain: "none",
      } as FreeDraft,
      message,
    };
  });
  const [persistence, setPersistence] = useState(initial.message);
  const [unsaved, setUnsaved] = useState(false);
  const [persisted, setPersisted] = useState(() =>
    structuredClone(initial.draft),
  );
  const [draft, setDraft] = useState<FreeDraft>(() =>
    structuredClone(initial.draft),
  );
  const [report, setReport] = useState<{
    draft: FreeDraft;
    results: CalculationResult[];
  } | null>(null);
  const [error, setError] = useState("");
  const [individualId, setIndividualId] = useState("");
  const [importSide, setImportSide] = useState<"attacker" | "defender">(
    "attacker",
  );
  const [importError, setImportError] = useState("");
  const [importing, setImporting] = useState(false);
  const importToken = useRef(0);
  const [unknownItemSide, setUnknownItemSide] = useState<
    "attacker" | "defender" | null
  >(opponentUnknownItem ? "defender" : null);
  const change = useCallback(
    (next: FreeDraft) => {
      importToken.current++;
      setImporting(false);
      next = {
        ...next,
        attacker: refreshCalculationHp(
          master,
          next.versions.rulesetId,
          next.attacker,
        ),
        defender: refreshCalculationHp(
          master,
          next.versions.rulesetId,
          next.defender,
        ),
      };
      setReport(null);
      setError("");
      setDraft(next);
      if (!persist) {
        setUnsaved(true);
        setPersistence(
          "仮想下書きを編集しています。保存済みの履歴やほかの版には反映しません",
        );
        onUnsaved?.(true);
        return;
      }
      onUnsaved?.(true);
      setUnsaved(true);
      try {
        session.saveCalculationDraft({
          schemaVersion: 1,
          context: calculationContext(next, false),
          defenderMoveId: next.defender.moveId,
        });
        setPersistence("下書きをこの端末に保存しました（所有者・データ版別）");
        onUnsaved?.(false);
        setUnsaved(false);
        setPersisted(structuredClone(next));
      } catch {
        setPersistence(
          "下書きを保存できません。入力・端末の保存領域を確認してください。以前の保存値は保持しています",
        );
      }
    },
    [session, onUnsaved, master, persist],
  );
  useEffect(() => {
    if (!importing) return;
    let active = true;
    const token = ++importToken.current;
    void session
      .loadCollection(individualId)
      .then((loaded) => {
        if (!active || token !== importToken.current) return;
        // Parse before the state updater so invalid resources follow the error path.
        const individual = individualSchema.parse(loaded.payload);
        setImporting(false);
        setReport(null);
        setUnknownItemSide((current) =>
          current === importSide ? null : current,
        );
        change(importCalculationIndividual(draft, importSide, individual));
        setImportError("");
      })
      .catch(() => {
        if (active && token === importToken.current)
          setImportError(
            "個体を読み込めません。個体ID・接続・ログインを確認してください。入力は保持しています。",
          );
      })
      .finally(() => {
        if (active && token === importToken.current) setImporting(false);
      });
    return () => {
      active = false;
    };
  }, [importing, session, individualId, importSide, draft, change]);
  useEffect(() => {
    const runner = createFreeCalculationRunner(
      (value) => {
        if (value.versions.engineVersion === "m02-v1") {
          return startMatchupWorker(
            structuredClone(master),
            value.versions,
            () => {},
            undefined,
            { summarizeKO: true },
          );
        }
        const conditional = startMatchupWorker(
          structuredClone(master),
          value.versions,
          () => {},
          undefined,
          { summarizeKO: true },
        );
        let unconditional: ReturnType<typeof startMatchupWorker>;
        try {
          unconditional = startMatchupWorker(
            structuredClone(master),
            value.versions,
            () => {},
            undefined,
            { distribution: "unconditional", summarizeKO: true },
          );
        } catch (error) {
          conditional.dispose();
          throw error;
        }
        return {
          async run(requests) {
            const [comparison, combined] = await Promise.all([
              conditional.run(requests.slice(0, 2)),
              unconditional.run(requests.slice(2)),
            ]);
            return {
              status:
                comparison.status === "completed" &&
                combined.status === "completed"
                  ? "completed"
                  : "failed",
              results: [...comparison.results, ...combined.results],
            };
          },
          dispose() {
            conditional.dispose();
            unconditional.dispose();
          },
        };
      },
      (results, failed) => {
        setReport(results ? { draft, results } : null);
        setError(failed ? "計算できません。入力・版を確認してください。" : "");
      },
      master,
    );
    void runner.run(draft);
    return runner.cancel;
  }, [draft, master]);
  const move = master.moves.find((row) => row.id === draft.attacker.moveId);
  const defender = master.species.find(
    (row) => row.id === draft.defender.build.speciesId,
  );
  const chart = master.types.find((row) => row.id === move?.type);
  const effectiveness = defender?.types.reduce(
    (factor, type) => factor * (chart?.effectiveness[type] ?? Number.NaN),
    1,
  );
  const changeSide = (key: "attacker" | "defender", side: CalculationSide) => {
    if (
      key === unknownItemSide &&
      side.build.speciesId !== draft[key].build.speciesId
    )
      setUnknownItemSide(null);
    change({ ...draft, [key]: side });
  };
  return (
    <>
      <div className="free-calculation-toolbar">
        <div className="free-calculation-status">
          {stale && <p>端末の保存版・オフライン</p>}
          <details>
            <summary>計算に使う版の詳細</summary>
            <p>
              データ版 {master.dataVersion} / エンジン{" "}
              {draft.versions.engineVersion}
            </p>
          </details>
          <p>仮想計算の変更は登録個体へ保存されません。</p>
          {!persist &&
            !unsaved &&
            assumptionNote?.map((line) => <p key={line}>{line}</p>)}
          <output>{persistence}。クラウド同期はしません。</output>
        </div>
        <div className="free-calculation-actions">
          {unsaved && persist && (
            <>
              <button type="button" onClick={() => change(draft)}>
                下書きの保存を再試行
              </button>
              <button
                type="button"
                onClick={() => {
                  if (!window.confirm("未保存の自由計算の変更を破棄しますか？"))
                    return;
                  importToken.current++;
                  setImporting(false);
                  setDraft(structuredClone(persisted));
                  setReport(null);
                  setUnsaved(false);
                  onUnsaved?.(false);
                  setPersistence("未保存の変更を破棄しました");
                }}
              >
                未保存の変更を破棄
              </button>
            </>
          )}
          {unsaved && !persist && (
            <button
              type="button"
              onClick={() => {
                importToken.current++;
                setImporting(false);
                setDraft(structuredClone(persisted));
                setUnknownItemSide(opponentUnknownItem ? "defender" : null);
                setReport(null);
                setError("");
                setUnsaved(false);
                onUnsaved?.(false);
                setPersistence(
                  "複製時点の仮想下書きへ戻しました。保存済みの履歴は変更していません",
                );
              }}
            >
              仮想編集を複製時点へ戻す
            </button>
          )}
        </div>
      </div>
      <div className="free-calculation-toolbar">
        <fieldset disabled={importing}>
          <legend>登録個体から読み込む</legend>
          <label>
            個体ID
            <input
              value={individualId}
              onChange={(event) => setIndividualId(event.target.value)}
            />
          </label>
          <label>
            読込先
            <select
              value={importSide}
              onChange={(event) =>
                setImportSide(event.target.value as "attacker" | "defender")
              }
            >
              <option value="attacker">攻撃側</option>
              <option value="defender">防御側</option>
            </select>
          </label>
          <button type="button" onClick={() => setImporting(true)}>
            個体を仮想下書きへ読み込む
          </button>
        </fieldset>
        <label>
          ルール
          <select
            value={draft.versions.rulesetId}
            disabled={!persist}
            onChange={(event) =>
              change({
                ...draft,
                versions: {
                  ...draft.versions,
                  rulesetId: event.target.value,
                },
              })
            }
          >
            {!master.rulesets.some(
              (rule) => rule.id === draft.versions.rulesetId,
            ) && <option value={draft.versions.rulesetId}>名称不明</option>}
            {master.rulesets.map((rule, index) => (
              <option key={rule.id} value={rule.id}>
                {rulesetDisplayName(
                  rule,
                  master.rulesets.length > 1 ? index + 1 : undefined,
                )}
              </option>
            ))}
          </select>
        </label>
      </div>
      {importError && <p role="alert">{importError}</p>}
      <div className="free-calculation-layout">
        <section
          className="free-calculation-panel free-calculation-attacker"
          aria-label="攻撃側の入力"
        >
          <SideEditor
            label="攻撃側"
            master={master}
            rulesetId={draft.versions.rulesetId}
            value={draft.attacker}
            itemEmpty={
              unknownItemSide === "attacker" ? "未判明（計算用になし）" : "なし"
            }
            change={(side) => changeSide("attacker", side)}
          />
        </section>
        <section
          className="free-calculation-panel free-calculation-defender"
          aria-label="防御側と計算条件"
        >
          <SideEditor
            label="防御側"
            master={master}
            rulesetId={draft.versions.rulesetId}
            value={draft.defender}
            itemEmpty={
              unknownItemSide === "defender" ? "未判明（計算用になし）" : "なし"
            }
            change={(side) => changeSide("defender", side)}
          />
          <div className="free-calculation-actions">
            <button
              type="button"
              onClick={() => {
                change(swapCalculation(draft));
                if (unknownItemSide)
                  setUnknownItemSide(
                    unknownItemSide === "attacker" ? "defender" : "attacker",
                  );
              }}
            >
              攻守を入れ替え
            </button>
          </div>
          <label>
            天候
            <select
              value={draft.weather ?? ""}
              onChange={(event) =>
                change({ ...draft, weather: event.target.value || null })
              }
            >
              {(["none", "sun", "rain", "sandstorm", "snow"] as const).map(
                (id) => (
                  <option key={id} value={id}>
                    {weatherLabels[id]}
                  </option>
                ),
              )}
              {draft.weather !== null &&
                !Object.hasOwn(weatherLabels, draft.weather) && (
                  <option value={draft.weather}>
                    {weatherLabel(draft.weather)}
                  </option>
                )}
              <option value="">不明</option>
            </select>
          </label>
          <label>
            フィールド
            <select
              value={draft.terrain ?? ""}
              onChange={(event) =>
                change({ ...draft, terrain: event.target.value || null })
              }
            >
              {(
                [
                  "none",
                  "electricterrain",
                  "grassyterrain",
                  "psychicterrain",
                  "mistyterrain",
                ] as const
              ).map((id) => (
                <option key={id} value={id}>
                  {terrainLabels[id]}
                </option>
              ))}
              {draft.terrain !== null &&
                !Object.hasOwn(terrainLabels, draft.terrain) && (
                  <option value={draft.terrain}>
                    {terrainLabel(draft.terrain)}
                  </option>
                )}
              <option value="">不明</option>
            </select>
          </label>
        </section>
        <section
          className="free-calculation-panel free-calculation-results"
          aria-label="計算結果"
        >
          <h3>計算結果</h3>
          <p>
            技の基礎命中:{" "}
            {move?.accuracy === true
              ? "必中"
              : move?.accuracy === undefined
                ? "不明"
                : `${move.accuracy}%`}
            {draft.versions.engineVersion === "m02-v2" &&
              "（最終命中・急所率を含む無条件分布は計算時に判定します）"}
          </p>
          <p>
            タイプ相性:{" "}
            {effectiveness !== undefined && Number.isFinite(effectiveness)
              ? `${effectiveness}倍`
              : "不明"}
          </p>
          {error && <p role="alert">{error}</p>}
          {!error && report?.draft !== draft && (
            <p className="free-calculation-pending">計算中</p>
          )}
          {report?.draft === draft &&
            report.results.map((result, i) => (
              <Result
                key={resultTitles[i]}
                title={resultTitles[i] ?? "計算結果"}
                result={result}
                draft={draft}
                master={master}
              />
            ))}
        </section>
        <div className="free-calculation-panel free-calculation-planning">
          {draft.versions.engineVersion === "m02-v2" ? (
            <PlanningSupport master={master} draft={draft} />
          ) : (
            <p>この版では育成・構築支援を利用できません。</p>
          )}
        </div>
      </div>
    </>
  );
}

export function FreeCalculation({
  session,
  onUnsaved,
  embedded = false,
  heading = "自由計算",
  version,
  initialDraft,
  assumptionNote,
  opponentUnknownItem = false,
}: {
  session: SyncSession;
  onUnsaved?: ((value: boolean) => void) | undefined;
  embedded?: boolean;
  heading?: string;
  version?: string | null;
  initialDraft?: (master: CatalogMaster) => FreeDraft;
  assumptionNote?: string[];
  opponentUnknownItem?: boolean;
}) {
  const fixed = initialDraft !== undefined;
  const requestedVersion = fixed ? (version ?? null) : null;
  const [unsaved, setUnsaved] = useState(false);
  const reportUnsaved = useCallback(
    (value: boolean) => {
      setUnsaved(value);
      onUnsaved?.(value);
    },
    [onUnsaved],
  );
  const [catalog, setCatalog] = useState<{
    master: CatalogMaster;
    stale: boolean;
    draft?: FreeDraft;
  } | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [draftVersions, setDraftVersions] = useState<string[]>([]);
  const [draftError, setDraftError] = useState("");
  const [selection, setSelection] = useState<{ version: string | null }>({
    version: requestedVersion,
  });
  useEffect(() => {
    let active = true;
    setLoading(true);
    setCatalog(null);
    if (!fixed) {
      try {
        setDraftVersions(session.listCalculationDraftVersions());
        setDraftError("");
      } catch {
        setDraftError(
          "保存済み下書きの一覧を取得できません。端末の保存領域を確認してください。",
        );
      }
    }
    void session
      .loadCatalog(selection.version)
      .then((value) => {
        if (!active) return;
        // loadCatalog verifies the complete M01 schema, version and SHA-256.
        const master = value.master as CatalogMaster;
        if (!master.species.length || !master.rulesets.length)
          throw new Error("Empty catalog");
        if (
          selection.version !== null &&
          value.dataVersion !== selection.version
        )
          throw new Error("Catalog version mismatch");
        if (fixed && selection.version === null && value.status === "stale")
          throw new Error("Latest catalog unconfirmed");
        let draft: FreeDraft | undefined;
        if (initialDraft) {
          try {
            draft = initialDraft(master);
          } catch (reason) {
            if (active)
              setError(
                knownHistoryCalculationDiagnostic(reason) ??
                  "履歴の計算入力を準備できません。データ版と入力内容を確認してください。",
              );
            return;
          }
        }
        setCatalog(
          draft
            ? { master, stale: value.status === "stale", draft }
            : { master, stale: value.status === "stale" },
        );
        setError("");
      })
      .catch(() => {
        if (active)
          setError(
            fixed && selection.version === null
              ? "最新版の検証済みマスターを取得できません。別の版で代用しません。版・接続・ログインを確認してください。"
              : fixed
                ? "この版の検証済みマスターを取得できません。別の版で代用しません。版・接続・ログインを確認してください。"
                : "検証済みのマスターを取得できません。版・接続・ログインを確認してください。",
          );
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [session, selection, fixed, initialDraft]);
  return (
    <section
      className="free-calculation"
      aria-label={embedded ? heading : "自由計算"}
    >
      {embedded && <h3>{heading}</h3>}
      {!fixed && (
        <>
          <label>
            保存済み下書き
            <select
              value={selection.version ?? ""}
              disabled={loading || unsaved}
              onChange={(event) =>
                setSelection({ version: event.target.value || null })
              }
            >
              <option value="">最新版を自動取得</option>
              {draftVersions.map((version, index) => (
                <option key={version} value={version}>
                  下書き {index + 1}
                </option>
              ))}
            </select>
          </label>
          {draftVersions.length > 0 && (
            <details>
              <summary>下書きの版を確認する</summary>
              <ol>
                {draftVersions.map((version) => (
                  <li key={version}>{version}</li>
                ))}
              </ol>
            </details>
          )}
          {draftError && <p role="alert">{draftError}</p>}
        </>
      )}
      {error && (
        <button
          type="button"
          disabled={loading || unsaved}
          onClick={() => setSelection({ version: selection.version })}
        >
          カタログ取得を再試行
        </button>
      )}
      {loading && <output>マスター検証中</output>}
      {error && <p role="alert">{error}</p>}
      {catalog && (
        <Calculator
          key={`${catalog.master.dataVersion}:${selection.version ?? "latest"}`}
          master={catalog.master}
          stale={catalog.stale}
          session={session}
          onUnsaved={reportUnsaved}
          initialDraft={catalog.draft}
          persist={!fixed}
          assumptionNote={assumptionNote}
          opponentUnknownItem={opponentUnknownItem}
        />
      )}
    </section>
  );
}
