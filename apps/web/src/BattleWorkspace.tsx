import {
  type ChangeEvent,
  type InputHTMLAttributes,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import {
  activateBattle,
  type Battle,
  type BattleMember,
  type BattleResult,
  type BattleState,
  battleSchema,
  checkBattleStart,
  finishBattle,
  revealBattleInfo,
  setLatestState,
  setOpponent,
  setSelection,
} from "../../../packages/domain/src/battle";
import {
  adoptBattleEditor,
  type BattleEditor,
  compareBattleState,
  createBattleEditor,
  editBattle,
  moveBattleHistory,
} from "../../../packages/domain/src/battle-editor";
import {
  type InferenceResult,
  type Party,
  partySchema,
  savedInferenceResult,
  showdownIdSchema,
  type TemporaryEnvelope,
} from "../../../packages/domain/src/index";
import { checkTeam } from "../../../packages/master/src/catalog.mjs";
import type {
  ConflictComparison,
  SyncSession,
} from "../../../packages/sync/src/session.mjs";
import { BattleCalculation, type BattleCatalog } from "./BattleCalculation";
import { BattleColumns } from "./BattleColumns";
import {
  BattlefieldPreview,
  BattleSelectionSummary,
  OpponentInference,
  type OpponentInferenceState,
  PokemonFrame,
  pokemonName,
} from "./BattlePresentation";
import {
  type CalculationTargets,
  resolveCalculationTargets,
} from "./battleCalculationModel";
import {
  type BattleLocal,
  type LocalBattle,
  openBattleLocal,
} from "./battleLocal";
import {
  activateSelectedBattle,
  type BattleWorkspaceInitialState,
  prepareSessionBattle,
} from "./battlePreparation";
import {
  battleConflictActions,
  canRecoverBattleConflict,
  synchronizeSavedBattle,
} from "./battleSync";
import { CatalogChoice, type NamedEntry } from "./CatalogChoice";
import {
  catalogDisplayName,
  rankLabels,
  screenLabels,
  statusLabels,
  terrainLabel,
  terrainLabels,
  validationReasonsLabel,
  weatherLabel,
  weatherLabels,
} from "./freeCalculationPresentation";
import { TemporaryView } from "./temporaryView";

export type BattleSelectionPolicy = {
  selectMember: (
    battle: Battle,
    pokemonId: string,
    selected: boolean,
  ) => Battle;
  startBlockedReason: (battle: Battle) => string | null;
  canChange: (battle: Battle, member: BattleMember) => boolean;
  labels: { unknown: string; notSelected: string };
  orderSummary: (member: BattleMember) => string;
};

const battleStatusLabels: Record<Battle["status"], string> = {
  preparing: "選出中",
  active: "対戦中",
  finished: "終了済み",
};
const battleOutcomeLabels: Record<BattleResult["outcome"], string> = {
  unknown: "不明",
  win: "勝ち",
  loss: "負け",
  draw: "引き分け",
};

function StateInput({
  value,
  onChange,
  ...props
}: Omit<InputHTMLAttributes<HTMLInputElement>, "onChange"> & {
  onChange?: (event: ChangeEvent<HTMLInputElement>) => boolean | undefined;
}) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  return (
    <input
      {...props}
      value={draft}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={(event) => {
        if (
          String(value ?? "") !== event.target.value &&
          onChange?.(event as unknown as ChangeEvent<HTMLInputElement>) ===
            false
        )
          setDraft(value);
      }}
    />
  );
}

function battleStateMemberLabel(
  battle: Battle,
  species: NamedEntry[],
  pokemonId: string,
) {
  for (const [side, sideLabel] of [
    ["own", "自分"],
    ["opponent", "相手"],
  ] as const) {
    const slot = battle[side].findIndex((member) => member?.id === pokemonId);
    if (slot >= 0)
      return `${sideLabel}の枠${slot + 1}：${pokemonName(species, battle[side][slot]?.speciesId)}`;
  }
  return "対象外の手動状態";
}

export function BattleStateFields({
  state,
  change,
  facts,
  battle,
  species,
}: {
  state: BattleState;
  change: (state: BattleState) => boolean | undefined;
  facts?: { abilities: NamedEntry[]; items: NamedEntry[] };
  battle: Battle;
  species: NamedEntry[];
}) {
  const inputPrefix = useId();
  const update = (
    index: number,
    patch: Partial<BattleState["pokemon"][number]>,
  ) =>
    change({
      ...state,
      pokemon: state.pokemon.map((row, i) =>
        i === index ? { ...row, ...patch } : row,
      ),
    });
  return (
    <>
      {state.pokemon.map((row, index) => (
        <fieldset key={row.pokemonId}>
          <legend>
            {battleStateMemberLabel(battle, species, row.pokemonId)}
          </legend>
          <label htmlFor={`${inputPrefix}-${index}-max`}>
            最大HP
            <StateInput
              id={`${inputPrefix}-${index}-max`}
              type="number"
              min={1}
              value={row.maxHp ?? ""}
              onChange={(e) =>
                update(index, {
                  maxHp: e.target.value === "" ? null : Number(e.target.value),
                })
              }
            />
          </label>
          {facts && (
            <>
              <CatalogChoice
                label="現在の特性"
                entries={facts.abilities}
                value={row.state.abilityId ?? ""}
                empty="不明（計算用値を使用）"
                missingNameLabel="名称不明"
                unknownValueLabel="名称不明"
                onChange={(value) =>
                  update(index, {
                    state: {
                      ...row.state,
                      abilityId: value ? showdownIdSchema.parse(value) : null,
                    },
                  })
                }
              />
              <CatalogChoice
                label="現在の持ち物"
                entries={facts.items}
                value={
                  typeof row.state.itemId === "string" ? row.state.itemId : ""
                }
                empty={
                  row.state.itemId === null ? "なし" : "不明（計算用値を使用）"
                }
                missingNameLabel="名称不明"
                unknownValueLabel="名称不明"
                onChange={(value) =>
                  update(index, {
                    state: {
                      ...row.state,
                      itemId: value
                        ? showdownIdSchema.parse(value)
                        : { kind: "unknown" },
                    },
                  })
                }
              />
              <button
                type="button"
                onClick={() =>
                  update(index, { state: { ...row.state, itemId: null } })
                }
              >
                現在の持ち物をなしにする
              </button>
              <button
                type="button"
                onClick={() =>
                  update(index, {
                    state: { ...row.state, itemId: { kind: "unknown" } },
                  })
                }
              >
                現在の持ち物を不明に戻す
              </button>
            </>
          )}
          <label htmlFor={`${inputPrefix}-${index}-exact`}>
            正確HP
            <StateInput
              id={`${inputPrefix}-${index}-exact`}
              type="number"
              min={0}
              max={row.maxHp ?? undefined}
              value={
                row.state.currentHp?.kind === "exact"
                  ? row.state.currentHp.value
                  : ""
              }
              onChange={(e) =>
                update(index, {
                  state: {
                    ...row.state,
                    currentHp:
                      e.target.value === ""
                        ? null
                        : {
                            kind: "exact",
                            value: Number(e.target.value),
                            full: null,
                            fainted: null,
                          },
                  },
                })
              }
            />
          </label>
          <label htmlFor={`${inputPrefix}-${index}-percent`}>
            割合HP（%）
            <StateInput
              id={`${inputPrefix}-${index}-percent`}
              type="number"
              min={0}
              max={100}
              value={
                row.state.currentHp?.kind === "rounded-percent"
                  ? row.state.currentHp.value
                  : ""
              }
              onChange={(e) =>
                update(index, {
                  state: {
                    ...row.state,
                    currentHp:
                      e.target.value === ""
                        ? null
                        : {
                            kind: "rounded-percent",
                            value: Number(e.target.value),
                            full: null,
                            fainted: null,
                          },
                  },
                })
              }
            />
          </label>
          {(row.state.currentHp?.kind === "rounded-percent" ||
            (row.maxHp !== null && row.state.currentHp?.kind === "exact")) && (
            <label htmlFor={`${inputPrefix}-${index}-gauge`}>
              {row.state.currentHp.kind === "exact"
                ? "HPゲージ"
                : "割合HPゲージ（%）"}
              <StateInput
                id={`${inputPrefix}-${index}-gauge`}
                type="range"
                min={0}
                max={
                  row.state.currentHp.kind === "exact"
                    ? (row.maxHp ?? undefined)
                    : 100
                }
                value={row.state.currentHp.value}
                onChange={(e) =>
                  update(index, {
                    state: {
                      ...row.state,
                      currentHp: {
                        kind:
                          row.state.currentHp?.kind === "exact"
                            ? "exact"
                            : "rounded-percent",
                        full: null,
                        fainted: null,
                        value: Number(e.target.value),
                      },
                    },
                  })
                }
              />
            </label>
          )}
          <label>
            状態異常
            <select
              value={row.state.status ?? ""}
              onChange={(e) =>
                update(index, {
                  state: {
                    ...row.state,
                    status: (e.target.value || null) as typeof row.state.status,
                  },
                })
              }
            >
              <option value="">不明</option>
              {(
                ["healthy", "brn", "par", "psn", "tox", "slp", "frz"] as const
              ).map((status) => (
                <option key={status} value={status}>
                  {statusLabels[status]}
                </option>
              ))}
            </select>
          </label>
          {Object.keys(row.state.ranks).map((key) => (
            <label key={key} htmlFor={`${inputPrefix}-${index}-${key}`}>
              {`${rankLabels[key as keyof typeof rankLabels]}ランク`}
              <StateInput
                id={`${inputPrefix}-${index}-${key}`}
                type="number"
                min={-6}
                max={6}
                value={
                  row.state.ranks[key as keyof typeof row.state.ranks] ?? ""
                }
                onChange={(e) =>
                  update(index, {
                    state: {
                      ...row.state,
                      ranks: {
                        ...row.state.ranks,
                        [key]:
                          e.target.value === "" ? null : Number(e.target.value),
                      },
                    },
                  })
                }
              />
            </label>
          ))}
        </fieldset>
      ))}
      {(["weather", "terrain"] as const).map((key) => (
        <label key={key} htmlFor={`${inputPrefix}-${key}`}>
          {key === "weather" ? "天候" : "フィールド"}
          <select
            id={`${inputPrefix}-${key}`}
            value={state[key] ?? ""}
            onChange={(e) =>
              change({ ...state, [key]: e.target.value || null })
            }
          >
            <option value="">不明</option>
            {Object.entries(
              key === "weather" ? weatherLabels : terrainLabels,
            ).map(([id, label]) => (
              <option key={id} value={id}>
                {label}
              </option>
            ))}
            {state[key] !== null &&
              !Object.hasOwn(
                key === "weather" ? weatherLabels : terrainLabels,
                state[key],
              ) && (
                <option value={state[key]}>
                  {key === "weather"
                    ? weatherLabel(state[key])
                    : terrainLabel(state[key])}
                </option>
              )}
          </select>
        </label>
      ))}
      {(["own", "opponent"] as const).map((side) => (
        <fieldset key={side}>
          <legend>{side === "own" ? "自分の壁" : "相手の壁"}</legend>
          {(["reflect", "lightScreen", "auroraVeil"] as const).map((key) => (
            <label key={key}>
              {screenLabels[key]}
              <select
                value={
                  state.screens[side][key] === null
                    ? "unknown"
                    : String(state.screens[side][key])
                }
                onChange={(e) =>
                  change({
                    ...state,
                    screens: {
                      ...state.screens,
                      [side]: {
                        ...state.screens[side],
                        [key]:
                          e.target.value === "unknown"
                            ? null
                            : e.target.value === "true",
                      },
                    },
                  })
                }
              >
                <option value="unknown">不明</option>
                <option value="true">あり</option>
                <option value="false">なし</option>
              </select>
            </label>
          ))}
        </fieldset>
      ))}
    </>
  );
}

export function BattleSummary({
  battle,
  species,
  facts,
}: {
  battle: Battle;
  species: NamedEntry[];
  facts?: { moves: NamedEntry[]; abilities: NamedEntry[]; items: NamedEntry[] };
}) {
  const name = (entries: NamedEntry[] | undefined, id: string) =>
    catalogDisplayName(entries ?? [], id);
  return (
    <section aria-label="保存した対戦結果">
      <p>
        終了:{" "}
        {battle.result
          ? battleOutcomeLabels[battle.result.outcome]
          : battleOutcomeLabels.unknown}{" "}
        / {battle.result?.reason} / {battle.result?.memo}
      </p>
      <p>終了日時: {battle.result?.finishedAt}</p>
      <p>タグ: {battle.result?.tags.join("、") || "なし"}</p>
      {(["own", "opponent"] as const).map((side) => (
        <section
          key={side}
          aria-label={
            side === "own" ? "保存した自分の構築" : "保存した相手の構築"
          }
        >
          <h3>{side === "own" ? "自分のパーティ" : "相手の判明情報・入力"}</h3>
          <ol>
            {battle[side].map((member, slot) => (
              <li key={member?.id ?? `empty-${slot}`}>
                {member ? (
                  <>
                    <p>{name(species, member.speciesId)}</p>
                    <p>
                      選出:{" "}
                      {member.selection.status === "unknown"
                        ? "不明"
                        : member.selection.status === "selected"
                          ? "選出"
                          : "非選出"}
                      {member.selection.order !== null &&
                        `（${member.selection.order}番目）`}
                    </p>
                    {member.startBuild && (
                      <p>
                        開始時の技:{" "}
                        {member.startBuild.moves
                          .map((id) => name(facts?.moves, id))
                          .join("、") || "不明"}
                      </p>
                    )}
                    <p>
                      判明技:{" "}
                      {member.revealed.moves
                        .map((id) => name(facts?.moves, id))
                        .join("、") || "不明"}
                    </p>
                    <p>
                      判明特性:{" "}
                      {member.revealed.abilityId
                        ? name(facts?.abilities, member.revealed.abilityId)
                        : "不明"}
                    </p>
                    <p>
                      判明持ち物:{" "}
                      {member.revealed.itemId === null
                        ? "なし"
                        : typeof member.revealed.itemId === "string"
                          ? name(facts?.items, member.revealed.itemId)
                          : "不明"}
                    </p>
                  </>
                ) : (
                  "未入力"
                )}
              </li>
            ))}
          </ol>
        </section>
      ))}
    </section>
  );
}

function BattleRegionNavigation({
  battle,
  workspaceId,
}: {
  battle: Battle;
  workspaceId: string;
}) {
  const regions = [
    ["own", "自分のパーティ"],
    ["center", "対面・HP・技比較"],
    ["mock", "推定"],
    ["known", "相手の判明情報"],
  ] as const;
  const ordered =
    battle.status === "preparing"
      ? regions.filter(([area]) => area === "own" || area === "known")
      : regions;
  return (
    <nav className="battle-navigation" aria-label="対戦編集の領域へ移動">
      {ordered.map(([area, label]) => (
        <a key={area} href={`#${workspaceId}-${area}`}>
          {label}
        </a>
      ))}
    </nav>
  );
}

function currentOpponent(battle: Battle) {
  const activeId = battle.latest?.activeSlots.opponent[0];
  const active = activeId
    ? battle.opponent.find((member) => member?.id === activeId)
    : undefined;
  return (
    active ??
    battle.opponent.find((member): member is BattleMember => member !== null) ??
    null
  );
}

function opponentIdentity(battle: Battle) {
  return battle.opponent
    .flatMap((member) => (member ? [`${member.id}:${member.speciesId}`] : []))
    .join(",");
}

function inferenceResultMatchesBattle(
  result: InferenceResult,
  versions: Battle["versions"],
  opponents: string,
) {
  const targetSpecies = opponents
    .split(",")
    .map((entry) => entry.split(":"))
    .find(([id]) => id === result.targetPokemonId)?.[1];
  return (
    !!targetSpecies &&
    result.versions.rulesetId === versions.rulesetId &&
    result.versions.dataVersion === versions.dataVersion &&
    result.versions.engineVersion === versions.engineVersion &&
    result.candidates.every(
      (candidate) => candidate.build.speciesId === targetSpecies,
    )
  );
}

function battleInferenceResult(
  envelope: TemporaryEnvelope,
  versions: Battle["versions"],
  opponents: string,
): InferenceResult | null {
  const payload = envelope.payload;
  if (!payload) return null;
  let result: InferenceResult | null = null;
  if ("eventId" in payload) {
    result = payload.savedInference
      ? savedInferenceResult(payload.savedInference)
      : null;
  } else if ("targetPokemonId" in payload) {
    result = payload;
  }
  return result && inferenceResultMatchesBattle(result, versions, opponents)
    ? result
    : null;
}

export function BattleEditorView({
  editor,
  change,
  persistLayout = true,
  enableCalculation = true,
  validateInference = true,
  species,
  facts,
  master,
  dispatch,
  reopenVersion,
  inference,
  onInferenceRetry,
  selectionPolicy,
  onNextBattle,
}: {
  editor: BattleEditor;
  change: (editor: BattleEditor) => void;
  persistLayout?: boolean;
  enableCalculation?: boolean;
  validateInference?: boolean;
  dispatch?: (action: (editor: BattleEditor) => BattleEditor) => void;
  species: NamedEntry[];
  facts?: { moves: NamedEntry[]; abilities: NamedEntry[]; items: NamedEntry[] };
  master?: BattleCatalog;
  reopenVersion?: number;
  inference?: OpponentInferenceState;
  onInferenceRetry?: () => void;
  selectionPolicy?: BattleSelectionPolicy;
  onNextBattle?: () => void;
}) {
  const battle = editor.battle;
  const preparingSelectionPolicy =
    battle.status === "preparing" ? selectionPolicy : undefined;
  const selectionPolicyFor = (side: "own" | "opponent") =>
    side === "own" ? preparingSelectionPolicy : undefined;
  const selectionBlockedReason =
    preparingSelectionPolicy?.startBlockedReason(battle) ?? null;
  const displayedInference =
    inference?.result &&
    (battle.status !== "active" ||
      (validateInference &&
        !inferenceResultMatchesBattle(
          inference.result,
          battle.versions,
          opponentIdentity(battle),
        )))
      ? { ...inference, result: null }
      : inference;
  const inferenceOpponent =
    !validateInference ||
    displayedInference?.result === null ||
    displayedInference?.result === undefined
      ? currentOpponent(battle)
      : (battle.opponent.find(
          (member) => member?.id === displayedInference.result?.targetPokemonId,
        ) ?? null);
  const workspaceId = useId();
  const startPending = useRef(false);
  if (battle.status === "preparing") startPending.current = false;
  const [selectionCalculationsOpen, setSelectionCalculationsOpen] =
    useState(false);
  const [error, setError] = useState<{
    message: string;
    catalogMissing?: boolean;
  } | null>(null);
  const [outcome, setOutcome] = useState<BattleResult["outcome"]>("unknown");
  const [reason, setReason] = useState("");
  const [memo, setMemo] = useState("");
  const [tags, setTags] = useState("");
  const [calculationTargets, setCalculationTargets] = useState<{
    values: CalculationTargets;
    followActual: Record<"own" | "opponent", boolean>;
  }>({
    values: {
      own: battle.latest?.activeSlots.own[0] ?? "",
      opponent: battle.latest?.activeSlots.opponent[0] ?? "",
    },
    followActual: { own: true, opponent: true },
  });
  const appliedReopenVersion = useRef(reopenVersion);
  useEffect(() => {
    if (master)
      setError((current) => (current?.catalogMissing ? null : current));
  }, [master]);
  useEffect(() => {
    if (appliedReopenVersion.current === reopenVersion) return;
    appliedReopenVersion.current = reopenVersion;
    setSelectionCalculationsOpen(false);
    setCalculationTargets({
      values: {
        own: battle.latest?.activeSlots.own[0] ?? "",
        opponent: battle.latest?.activeSlots.opponent[0] ?? "",
      },
      followActual: { own: true, opponent: true },
    });
  }, [battle, reopenVersion]);
  const targets = resolveCalculationTargets(battle, {
    own: calculationTargets.followActual.own
      ? (battle.latest?.activeSlots.own[0] ?? "")
      : calculationTargets.values.own,
    opponent: calculationTargets.followActual.opponent
      ? (battle.latest?.activeSlots.opponent[0] ?? "")
      : calculationTargets.values.opponent,
  });
  const calculationTargetSelected =
    !calculationTargets.followActual.own ||
    !calculationTargets.followActual.opponent;
  const apply = (action: (editor: BattleEditor) => BattleEditor) => {
    try {
      const next = action(editor);
      if (dispatch) dispatch(action);
      else change(next);
      setError(null);
      return true;
    } catch {
      setError({ message: "入力を確認してください。変更は採用していません。" });
      return false;
    }
  };
  const startBattle = () => {
    if (startPending.current) return;
    if (!master) {
      setError({
        message:
          "カタログを確認できないため、対戦を開始できません。記録版のカタログを取得してから再試行してください。選出と入力は保持しています。",
        catalogMissing: true,
      });
      return;
    }
    try {
      const legality = checkBattleStart(editor.battle, (rulesetId, builds) =>
        checkTeam(master, rulesetId, builds),
      );
      if (legality.status !== "legal" && legality.status !== "unrestricted") {
        setError({
          message: `対戦を開始できません。${validationReasonsLabel(legality.reasons) || "ルールを確認できません"}。選出と入力は保持しています。`,
        });
        return;
      }
    } catch {
      setError({
        message:
          "対戦開始前のルール確認に失敗しました。選出と入力は保持しています。",
      });
      return;
    }
    startPending.current = true;
    if (
      !apply((editor) => {
        if (!preparingSelectionPolicy)
          return editBattle(editor, activateBattle(editor.battle));
        return editBattle(editor, activateSelectedBattle(editor.battle));
      })
    )
      startPending.current = false;
  };
  const [ownSection, knownSection] = (["own", "opponent"] as const).map(
    (side) => (
      <section
        key={side}
        id={`${workspaceId}-${side === "own" ? "own" : "known"}`}
        tabIndex={-1}
        className={side === "own" ? "battle-own" : "battle-known"}
        aria-label={side === "own" ? "自分の6枠" : "相手の6枠"}
      >
        <h3>{side === "own" ? "自分のパーティ" : "相手の判明情報・入力"}</h3>
        <p className="battle-section-hint">
          {side === "own"
            ? "選出を確認し、場に出すポケモンを選びます。"
            : "確認できた情報だけを手動で記録します。推定とは別に保存されます。"}
        </p>
        <BattleSelectionSummary members={battle[side]} species={species} />
        {battle[side].map((member, slot) => (
          <fieldset key={member?.id ?? `empty-${slot}`}>
            <legend>枠{slot + 1}</legend>
            <PokemonFrame
              form={member?.speciesId}
              name={pokemonName(species, member?.speciesId)}
              hp={battle.latest?.pokemon.find(
                (row) => row.pokemonId === member?.id,
              )}
              hpLabel={
                member
                  ? `${side === "own" ? "自分" : "相手"}の枠${slot + 1}の現在HP`
                  : undefined
              }
            />
            {side === "opponent" && (
              <CatalogChoice
                label={`相手枠${slot + 1}`}
                entries={species}
                value={member?.speciesId ?? ""}
                empty="未入力"
                missingNameLabel="名称不明"
                unknownValueLabel="名称不明"
                keyboardSearch
                onChange={(id) => {
                  if ((member?.speciesId ?? "") === id) return;
                  const pokemonId = crypto.randomUUID();
                  apply((editor) =>
                    editBattle(
                      editor,
                      setOpponent(editor.battle, slot, id || null, pokemonId),
                    ),
                  );
                }}
              />
            )}
            {member && (
              <>
                <button
                  type="button"
                  onClick={() => {
                    if (
                      !apply((editor) => {
                        const latest = structuredClone(editor.battle.latest);
                        if (!latest) throw new Error("Finished");
                        latest.activeSlots[side] = [member.id];
                        return editBattle(
                          editor,
                          setLatestState(editor.battle, latest),
                        );
                      })
                    )
                      return;
                    setCalculationTargets({
                      values: { ...targets, [side]: member.id },
                      followActual: {
                        ...calculationTargets.followActual,
                        [side]: true,
                      },
                    });
                  }}
                >
                  {pokemonName(species, member.speciesId)}を場に出す
                </button>
                <label>
                  選出
                  <select
                    value={member.selection.status}
                    disabled={
                      selectionPolicyFor(side)?.canChange(battle, member) ===
                      false
                    }
                    onChange={(e) => {
                      const value = e.target.value;
                      apply((editor) =>
                        editBattle(
                          editor,
                          selectionPolicyFor(side)?.selectMember(
                            editor.battle,
                            member.id,
                            value === "selected",
                          ) ??
                            setSelection(editor.battle, side, member.id, {
                              status: value as typeof member.selection.status,
                              order: null,
                            }),
                        ),
                      );
                    }}
                  >
                    <option value="unknown">
                      {selectionPolicyFor(side)?.labels.unknown ?? "不明"}
                    </option>
                    <option value="selected">選出</option>
                    <option value="not-selected">
                      {selectionPolicyFor(side)?.labels.notSelected ?? "非選出"}
                    </option>
                  </select>
                </label>
                {selectionPolicyFor(side) ? (
                  <p>{selectionPolicyFor(side)?.orderSummary(member)}</p>
                ) : (
                  <label>
                    選出順
                    <select
                      disabled={member.selection.status !== "selected"}
                      value={member.selection.order ?? ""}
                      onChange={(e) => {
                        const value = e.target.value;
                        apply((editor) =>
                          editBattle(
                            editor,
                            setSelection(editor.battle, side, member.id, {
                              ...member.selection,
                              order: value ? Number(value) : null,
                            }),
                          ),
                        );
                      }}
                    >
                      <option value="">未指定</option>
                      {[1, 2, 3].map((n) => (
                        <option key={n}>{n}</option>
                      ))}
                    </select>
                  </label>
                )}
                <p>
                  判明技:{" "}
                  {member.revealed.moves
                    .map((id) => catalogDisplayName(facts?.moves ?? [], id))
                    .join("、") || "不明"}
                </p>
                {facts && (
                  <>
                    {[0, 1, 2, 3].map((index) => (
                      <CatalogChoice
                        key={index}
                        label={`枠${slot + 1}の判明技${index + 1}`}
                        entries={facts.moves}
                        value={member.revealed.moves[index] ?? ""}
                        empty="不明"
                        missingNameLabel="名称不明"
                        unknownValueLabel="名称不明"
                        onChange={(value) =>
                          apply((editor) => {
                            const moves = [...member.revealed.moves];
                            moves[index] = value as (typeof moves)[number];
                            return editBattle(
                              editor,
                              revealBattleInfo(editor.battle, {
                                ...member.revealed,
                                moves: moves.filter(Boolean),
                              }),
                            );
                          })
                        }
                      />
                    ))}
                    <CatalogChoice
                      label={`枠${slot + 1}の判明特性`}
                      entries={facts.abilities}
                      value={member.revealed.abilityId ?? ""}
                      empty="不明"
                      missingNameLabel="名称不明"
                      unknownValueLabel="名称不明"
                      onChange={(value) =>
                        apply((editor) =>
                          editBattle(
                            editor,
                            revealBattleInfo(editor.battle, {
                              ...member.revealed,
                              abilityId: (value ||
                                null) as typeof member.revealed.abilityId,
                            }),
                          ),
                        )
                      }
                    />
                    <CatalogChoice
                      label={`枠${slot + 1}の判明持ち物`}
                      entries={facts.items}
                      value={
                        typeof member.revealed.itemId === "string"
                          ? member.revealed.itemId
                          : ""
                      }
                      empty={member.revealed.itemId === null ? "なし" : "不明"}
                      missingNameLabel="名称不明"
                      unknownValueLabel="名称不明"
                      onChange={(value) =>
                        apply((editor) =>
                          editBattle(
                            editor,
                            revealBattleInfo(editor.battle, {
                              ...member.revealed,
                              itemId: value
                                ? (value as typeof member.speciesId)
                                : { kind: "unknown" },
                            }),
                          ),
                        )
                      }
                    />
                    <button
                      type="button"
                      onClick={() =>
                        apply((editor) =>
                          editBattle(
                            editor,
                            revealBattleInfo(editor.battle, {
                              ...member.revealed,
                              itemId: null,
                            }),
                          ),
                        )
                      }
                    >
                      持ち物なしを確認
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        apply((editor) =>
                          editBattle(
                            editor,
                            revealBattleInfo(editor.battle, {
                              ...member.revealed,
                              itemId: { kind: "unknown" },
                            }),
                          ),
                        )
                      }
                    >
                      判明持ち物を不明に戻す
                    </button>
                  </>
                )}
              </>
            )}
          </fieldset>
        ))}
      </section>
    ),
  );

  return (
    <section aria-label="対戦編集" data-phase={battle.status}>
      <style>{`
        [data-phase="preparing"] .battle-layout-controls,
        [data-phase="preparing"] .battle-mock { display: none; }
        [data-phase="preparing"] .battle-side-column { display: contents; }
        [data-phase="preparing"] .battle-virtual { grid-column: 1 / -1; grid-row: 3; }
        [data-phase="preparing"] .battle-columns { grid-template-columns: repeat(2, minmax(0, 1fr)) !important; }
        [data-phase="preparing"] .battle-known { grid-column: 2; grid-row: 1; }
        [data-phase="preparing"] .battle-center { grid-column: 1 / -1; grid-row: 2; }
        @media (max-width: 650px) {
          [data-phase="preparing"] .battle-columns { grid-template-columns: minmax(0, 1fr) !important; }
          [data-phase="preparing"] .battle-known { grid-column: 1; grid-row: 2; }
          [data-phase="preparing"] .battle-center { grid-row: 3; }
          [data-phase="preparing"] .battle-virtual { grid-row: 4; }
        }
      `}</style>
      <h2>
        {battle.status === "preparing"
          ? "選出"
          : battle.status === "active"
            ? "対戦中"
            : "対戦結果"}
      </h2>
      {battle.status === "preparing" && (
        <>
          <p>
            ゲームで相手のパーティが見えたら入力し、自分の選出を指定してください。入力は保存され、「対戦開始」で引き継ぎます。
          </p>
          <details
            className="selection-calculations"
            open={selectionCalculationsOpen}
            onToggle={(event) =>
              setSelectionCalculationsOpen(event.currentTarget.open)
            }
          >
            <summary
              aria-controls={`${workspaceId}-center ${workspaceId}-virtual`}
            >
              選出中の計算を表示
            </summary>
            <p>パーティ入力の下で、実際と仮想を区別して比較できます。</p>
          </details>
        </>
      )}
      <p>対戦状況: {battleStatusLabels[battle.status]}</p>
      <details>
        <summary>対戦の詳細</summary>
        <p>対戦ID: {battle.id}</p>
      </details>
      {error && <p role="alert">{error.message}</p>}
      {battle.status === "finished" ? (
        <>
          <BattleSummary
            battle={battle}
            species={species}
            {...(facts ? { facts } : {})}
          />
          {onNextBattle && (
            <button type="button" onClick={onNextBattle}>
              選出から次の対戦を始める
            </button>
          )}
        </>
      ) : (
        <>
          <button
            type="button"
            disabled={!editor.undo.length}
            onClick={() => apply((editor) => moveBattleHistory(editor, "undo"))}
          >
            元に戻す
          </button>
          <button
            type="button"
            disabled={!editor.redo.length}
            onClick={() => apply((editor) => moveBattleHistory(editor, "redo"))}
          >
            やり直す
          </button>
          <button
            type="button"
            disabled={
              battle.status === "active" ||
              (preparingSelectionPolicy !== undefined &&
                selectionBlockedReason !== null)
            }
            onClick={startBattle}
          >
            対戦開始
          </button>
          {preparingSelectionPolicy && selectionBlockedReason && (
            <output>{selectionBlockedReason}</output>
          )}
          <BattleRegionNavigation battle={battle} workspaceId={workspaceId} />
          <BattleColumns persistLayout={persistLayout}>
            {ownSection}
            <section
              id={`${workspaceId}-center`}
              tabIndex={-1}
              hidden={
                battle.status === "preparing" && !selectionCalculationsOpen
              }
              className="battle-center"
              aria-label="実際の場・計算・手動状態"
            >
              <h3>場・HP・技とダメージ</h3>
              <BattlefieldPreview
                battle={battle}
                species={species}
                {...(master && calculationTargetSelected ? { targets } : {})}
              />
              {master && (
                <BattleCalculation
                  editor={editor}
                  master={master}
                  targets={targets}
                  enableCalculation={enableCalculation}
                  change={(next, side) =>
                    setCalculationTargets({
                      values: next,
                      followActual: {
                        ...calculationTargets.followActual,
                        [side]: false,
                      },
                    })
                  }
                />
              )}
              {!master && (
                <p className="battle-section-hint">
                  技・ダメージ比較は、この対戦の検索カタログを取得すると利用できます。
                </p>
              )}
              <h4 className="battle-state-heading">実際の手動状態</h4>
              {battle.latest && (
                <BattleStateFields
                  state={battle.latest}
                  battle={battle}
                  species={species}
                  {...(facts ? { facts } : {})}
                  change={(state) =>
                    apply((editor) =>
                      editBattle(editor, setLatestState(editor.battle, state)),
                    )
                  }
                />
              )}
            </section>
            <div className="battle-side-column">
              <OpponentInference
                id={`${workspaceId}-mock`}
                {...(displayedInference
                  ? { inference: displayedInference }
                  : {})}
                opponent={inferenceOpponent}
                species={species}
                {...(facts ? { facts } : {})}
                {...(onInferenceRetry ? { onRetry: onInferenceRetry } : {})}
              />
              <section
                id={`${workspaceId}-virtual`}
                tabIndex={-1}
                className="battle-virtual"
                hidden={
                  battle.status === "preparing" && !selectionCalculationsOpen
                }
                aria-label="仮想条件"
              >
                <h3>仮想条件</h3>
                <p>仮想の変更は実際の状態・判明情報へ反映されません。</p>
                <button
                  type="button"
                  onClick={() =>
                    apply((editor) =>
                      compareBattleState(editor, editor.battle.latest),
                    )
                  }
                >
                  実際から仮想を作成
                </button>
                <button
                  type="button"
                  disabled={!editor.virtual}
                  onClick={() =>
                    apply((editor) => compareBattleState(editor, null))
                  }
                >
                  仮想を閉じる
                </button>
                {editor.virtual && (
                  <BattleStateFields
                    state={editor.virtual}
                    battle={battle}
                    species={species}
                    {...(facts ? { facts } : {})}
                    change={(state) =>
                      apply((editor) => compareBattleState(editor, state))
                    }
                  />
                )}
              </section>
            </div>
            {knownSection}
          </BattleColumns>
          <fieldset hidden={battle.status !== "active"}>
            <legend>対戦終了</legend>
            <label>
              勝敗
              <select
                value={outcome}
                onChange={(e) => setOutcome(e.target.value as typeof outcome)}
              >
                <option value="unknown">不明</option>
                <option value="win">勝ち</option>
                <option value="loss">負け</option>
                <option value="draw">引き分け</option>
              </select>
            </label>
            <label>
              理由
              <input
                maxLength={500}
                value={reason}
                onChange={(e) => setReason(e.target.value)}
              />
            </label>
            <label>
              タグ（カンマ区切り）
              <input value={tags} onChange={(e) => setTags(e.target.value)} />
            </label>
            <label>
              メモ
              <textarea
                maxLength={2000}
                value={memo}
                onChange={(e) => setMemo(e.target.value)}
              />
            </label>
            <button
              type="button"
              onClick={() => {
                if (
                  !window.confirm(
                    "結果を保存して対戦を終了しますか？終了すると「元に戻す」「やり直す」と仮想状態は使えなくなります。",
                  )
                )
                  return;
                apply((editor) =>
                  editBattle(
                    editor,
                    finishBattle(editor.battle, {
                      outcome,
                      reason,
                      memo,
                      tags: tags
                        .split(",")
                        .map((s) => s.trim())
                        .filter(Boolean),
                      finishedAt: new Date().toISOString(),
                    }),
                  ),
                );
              }}
            >
              結果を保存して終了
            </button>
          </fieldset>
        </>
      )}
    </section>
  );
}

export type BattlePreparationStep =
  | "build-unselected"
  | "opponent-empty"
  | "selection";

export function battlePreparationStep(
  editor: BattleEditor | null | undefined,
): BattlePreparationStep | null {
  if (!editor) return "build-unselected";
  if (editor.battle.status !== "preparing") return null;
  const opponentEmpty = editor.battle.opponent.every((slot) => slot === null);
  const ownSelectionUnstarted = editor.battle.own.every(
    (member) =>
      member === null ||
      (member.selection.status === "unknown" &&
        member.selection.order === null),
  );
  if (opponentEmpty && ownSelectionUnstarted) return "opponent-empty";
  return "selection";
}

function battleConflictComparisonIsCurrentForSaved(
  saved: LocalBattle | null,
  review: { sequence: number; battleId: string } | null,
) {
  return (
    !!saved &&
    !!review &&
    review.battleId === saved.id &&
    review.sequence === saved.sequence
  );
}

const battlePreparationCopy: Record<
  BattlePreparationStep,
  { heading: string; description: string; next: string }
> = {
  "build-unselected": {
    heading: "構築未選択",
    description:
      "対戦を開始する構築がまだ開かれていません。保存済みの対戦を復元することもできます。",
    next: "構築または保存対戦を選び、「開く」を押します。",
  },
  "opponent-empty": {
    heading: "相手未入力",
    description: "構築を開きましたが、相手の6枠はまだ入力されていません。",
    next: "「相手の6枠」に、ゲームで確認できたポケモンを入力します。",
  },
  selection: {
    heading: "選出途中",
    description: "相手の入力または自分の選出が始まっています。",
    next: "相手の入力と自分の選出・選出順を確認してから「対戦開始」を押します。",
  },
};

type LocalBattleStore = Pick<BattleLocal, "list" | "load" | "save" | "close"> &
  Partial<Pick<BattleLocal, "adopt" | "recover">> & {
    loadCatalog: (version: string) => ReturnType<SyncSession["loadCatalog"]>;
  };

/** IndexedDB completion is explicitly separate from cloud synchronization. */
export function BattleWorkspace({
  session,
  owner,
  onEditing,
  onBattleState,
  onBattleOpened,
  visible = true,
  localBattle,
  initialBattle,
  selectionPolicy,
  onNextBattle,
  enableCalculation = true,
  inference: externalInference,
  onInferenceRetry,
}: {
  session: SyncSession;
  owner: string;
  onEditing: (value: boolean) => void;
  onBattleState: (id: string, active: boolean) => void;
  onBattleOpened?: (id: string) => void;
  visible?: boolean;
  localBattle?: LocalBattleStore;
  initialBattle?: BattleWorkspaceInitialState;
  selectionPolicy?: BattleSelectionPolicy;
  onNextBattle?: () => void;
  enableCalculation?: boolean;
  inference?: OpponentInferenceState;
  onInferenceRetry?: () => void;
}) {
  const [openedDb, setOpenedDb] = useState<BattleLocal | null>(null);
  const db = localBattle ?? openedDb;
  const loadCatalog = (version: string) =>
    localBattle
      ? localBattle.loadCatalog(version)
      : session.loadCatalog(version);
  const [saved, setSaved] = useState<LocalBattle | null>(
    initialBattle?.saved ?? null,
  );
  const [partyId, setPartyId] = useState("");
  const [parties, setParties] = useState<Party[]>([]);
  const [partyCursor, setPartyCursor] = useState<string | null>(null);
  const [listedParties, setListedParties] = useState(false);
  const [battleId, setBattleId] = useState("");
  const [species, setSpecies] = useState<NamedEntry[]>(
    initialBattle?.catalog.species ?? [],
  );
  const [master, setMaster] = useState<BattleCatalog | undefined>(
    initialBattle?.catalog,
  );
  const [facts, setFacts] = useState<
    | {
        moves: NamedEntry[];
        abilities: NamedEntry[];
        items: NamedEntry[];
      }
    | undefined
  >(
    initialBattle
      ? {
          moves: initialBattle.catalog.moves,
          abilities: initialBattle.catalog.abilities,
          items: initialBattle.catalog.items,
        }
      : undefined,
  );
  const [message, setMessageState] = useState({ text: "", version: 0 });
  const setMessage = (text: string) =>
    setMessageState((current) => ({ text, version: current.version + 1 }));
  const [busy, setBusy] = useState(false);
  const [candidate, setCandidate] = useState<BattleEditor | null>(null);
  const [localReview, setLocalReview] = useState<LocalBattle | null>(null);
  const [localConflict, setLocalConflict] = useState(false);
  const [cloudMessage, setCloudMessage] = useState("");
  const [review, setReview] = useState<{
    comparison: ConflictComparison;
    sequence: number;
    battleId: string;
  } | null>(null);
  const [localBattles, setLocalBattles] = useState<LocalBattle[]>([]);
  const [listedLocalBattles, setListedLocalBattles] = useState(false);
  const generation = useRef(0);
  const locked = useRef(false);
  const editQueue = useRef<Promise<void>>(Promise.resolve());
  const latestSaved = useRef(saved);
  latestSaved.current = saved;
  const [savingEdits, setSavingEdits] = useState(false);
  const pendingEdits = useRef(0);
  const editFailed = useRef(false);
  const saveConflicted = useRef(false);
  const displayedEditor = useRef<BattleEditor | null>(null);
  displayedEditor.current = candidate ?? saved?.editor ?? null;
  const pendingStart = useRef<{ id: string; complete: () => void } | null>(
    null,
  );
  const [viewVersion, setViewVersion] = useState(0);
  const [reopenVersion, setReopenVersion] = useState(0);
  const [inference, setInference] = useState<OpponentInferenceState>({
    status: "idle",
    result: null,
  });
  const [inferenceAttempt, setInferenceAttempt] = useState(0);
  const inferenceGeneration = useRef(0);
  useEffect(() => {
    if (localBattle || initialBattle) return;
    let active = true;
    let opened: BattleLocal | null = null;
    void openBattleLocal(owner)
      .then((value) => {
        opened = value;
        if (active) setOpenedDb(value);
        else value.close();
      })
      .catch(() => {
        if (active)
          setMessageState((current) => ({
            text: "端末保存を開けません。対戦操作は開始していません。",
            version: current.version + 1,
          }));
      });
    return () => {
      active = false;
      generation.current++;
      opened?.close();
    };
  }, [owner, localBattle, initialBattle]);
  useEffect(() => {
    const battle = saved?.editor.battle;
    if (!battle || !saved) return;
    onBattleState(
      battle.id,
      !saved.recoveredAs && battle.status !== "finished",
    );
    return () => onBattleState(battle.id, false);
  }, [saved, onBattleState]);
  useEffect(() => {
    onEditing(busy || candidate !== null);
    return () => onEditing(false);
  }, [busy, candidate, onEditing]);
  useEffect(() => {
    if (localBattle || initialBattle || !saved || !db) return;
    let active = true;
    let running = false;
    const sync = async () => {
      if (!active || running) return;
      running = true;
      try {
        const status = await synchronizeSavedBattle(
          session,
          db,
          saved.id,
          () => active,
        );
        if (active)
          setCloudMessage(
            status === "synced"
              ? "クラウド保存済み"
              : status === "pending"
                ? "クラウド送信待ち（端末保存済み）"
                : "クラウド同期を停止しました。同期欄で競合・権限・ゴミ箱を確認してください。端末の編集は保持しています。",
          );
      } catch {
        if (active)
          setCloudMessage(
            "クラウド未保存。接続・権限・競合を確認してください。端末の編集は保持しています。",
          );
      } finally {
        running = false;
      }
    };
    void sync();
    const timer = setInterval(() => void sync(), 3000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [saved, session, db, localBattle, initialBattle]);
  const activeInferenceBattle =
    visible &&
    !localBattle &&
    !initialBattle &&
    externalInference === undefined &&
    saved &&
    !saved.recoveredAs &&
    displayedEditor.current?.battle.status === "active"
      ? displayedEditor.current.battle
      : null;
  const inferenceBattleId = activeInferenceBattle?.id;
  const inferenceRulesetId = activeInferenceBattle?.versions.rulesetId;
  const inferenceDataVersion = activeInferenceBattle?.versions.dataVersion;
  const inferenceEngineVersion = activeInferenceBattle?.versions.engineVersion;
  const inferenceOpponents = activeInferenceBattle
    ? opponentIdentity(activeInferenceBattle)
    : "";
  useEffect(() => {
    const generation = `${reopenVersion}:${inferenceAttempt}:${++inferenceGeneration.current}`;
    const current = () =>
      `${reopenVersion}:${inferenceAttempt}:${inferenceGeneration.current}`;
    if (
      !inferenceBattleId ||
      !inferenceRulesetId ||
      !inferenceDataVersion ||
      !inferenceEngineVersion
    ) {
      setInference({ status: "idle", result: null });
      return;
    }
    const battleId = inferenceBattleId;
    const versions = {
      rulesetId: inferenceRulesetId,
      dataVersion: inferenceDataVersion,
      engineVersion: inferenceEngineVersion,
    };
    let active = true;
    let expiryTimer: ReturnType<typeof setTimeout> | undefined;
    const clearExpiry = () => {
      if (expiryTimer !== undefined) clearTimeout(expiryTimer);
      expiryTimer = undefined;
    };
    const view = new TemporaryView(
      (id) => session.loadTemporary(id),
      (state) => {
        if (!active || generation !== current()) return;
        clearExpiry();
        if (state.status === "ready" && state.envelope) {
          const result = battleInferenceResult(
            state.envelope,
            versions,
            inferenceOpponents,
          );
          setInference({ status: "ready", result, battleId });
          if (result) {
            const waitForExpiry = () => {
              const remaining = Date.parse(result.expiresAt) - Date.now();
              if (remaining <= 0) view.check();
              else
                expiryTimer = setTimeout(
                  waitForExpiry,
                  Math.min(remaining, 2 ** 31 - 1),
                );
            };
            waitForExpiry();
          }
          return;
        }
        setInference({
          status: state.status === "loading" ? "loading" : "unavailable",
          result: null,
          battleId,
        });
      },
    );
    const host = typeof window === "undefined" ? undefined : window;
    const page = typeof document === "undefined" ? undefined : document;
    const allowed = () =>
      (typeof navigator === "undefined" || navigator.onLine !== false) &&
      !page?.hidden;
    let displayGeneration = 0;
    let verifying: number | null = null;
    const hide = () => {
      displayGeneration++;
      view.hide();
    };
    const refresh = () => {
      displayGeneration++;
      if (allowed()) void view.open(battleId);
      else view.hide();
    };
    const verify = async () => {
      if (verifying === displayGeneration) return;
      const displayAtStart = displayGeneration;
      verifying = displayAtStart;
      try {
        await view.verify();
      } finally {
        if (verifying === displayAtStart) verifying = null;
      }
    };
    setInference({
      status: "loading",
      result: null,
      battleId,
    });
    refresh();
    const expiry = setInterval(() => {
      if (allowed()) view.check();
      else hide();
    }, 250);
    const authority = setInterval(() => {
      if (allowed()) void verify();
      else hide();
    }, 5000);
    host?.addEventListener("offline", hide);
    host?.addEventListener("pagehide", hide);
    host?.addEventListener("online", refresh);
    host?.addEventListener("pageshow", refresh);
    page?.addEventListener("visibilitychange", refresh);
    return () => {
      active = false;
      clearExpiry();
      view.hide();
      clearInterval(expiry);
      clearInterval(authority);
      host?.removeEventListener("offline", hide);
      host?.removeEventListener("pagehide", hide);
      host?.removeEventListener("online", refresh);
      host?.removeEventListener("pageshow", refresh);
      page?.removeEventListener("visibilitychange", refresh);
      if (generation === current()) inferenceGeneration.current++;
    };
  }, [
    inferenceBattleId,
    inferenceRulesetId,
    inferenceDataVersion,
    inferenceEngineVersion,
    inferenceOpponents,
    inferenceAttempt,
    reopenVersion,
    session,
  ]);
  useEffect(() => {
    const id = saved?.editor.battle.id;
    if (id) onBattleOpened?.(id);
  }, [saved?.editor.battle.id, onBattleOpened]);
  const retryInference = () => {
    if (!inferenceBattleId) return;
    setInference({
      status: "loading",
      result: null,
      battleId: inferenceBattleId,
    });
    setInferenceAttempt((value) => value + 1);
  };
  const displayedInference: OpponentInferenceState =
    externalInference !== undefined
      ? externalInference.battleId === displayedEditor.current?.battle.id
        ? externalInference
        : {
            status: "loading",
            result: null,
            ...(displayedEditor.current?.battle.id && {
              battleId: displayedEditor.current.battle.id,
            }),
          }
      : inferenceBattleId
        ? inference.battleId === inferenceBattleId
          ? inference
          : { status: "loading", result: null, battleId: inferenceBattleId }
        : { status: "idle", result: null };
  const inferenceRetry =
    externalInference === undefined
      ? (onInferenceRetry ?? retryInference)
      : onInferenceRetry;
  async function perform(
    action: (active: () => boolean) => Promise<void>,
    failureMessage = localBattle
      ? "操作・保存に失敗しました。未保存の入力は画面に保持しています。保存対戦ID・合法性・デモ記録の競合を確認してください。"
      : "操作・保存に失敗しました。未保存の入力は画面に保持しています。ID・合法性・接続・別タブとの競合を確認してください。",
  ) {
    if (locked.current || !db) return;
    locked.current = true;
    setBusy(true);
    const token = generation.current;
    const active = () => generation.current === token;
    try {
      await action(active);
    } catch {
      if (active()) setMessage(failureMessage);
    } finally {
      if (active()) {
        locked.current = false;
        setBusy(false);
      }
    }
  }
  async function save(
    editor: BattleEditor,
    active: () => boolean,
    expected = saved?.sequence ?? null,
    adoption = false,
  ) {
    if (!db) throw new Error("Database unavailable");
    if (adoption && expected === null) throw new Error("Saved battle required");
    // Adoption retries must repeat the reviewed session operation, including
    // outbox resolution, rather than enter the ordinary editor save path.
    if (!adoption && pendingEdits.current === 0) setCandidate(editor);
    let row: LocalBattle;
    try {
      if (adoption) {
        if (!db.adopt) throw new Error("Local adoption unavailable");
        row = await db.adopt(editor.battle.id, expected as number, editor);
      } else {
        row = await db.save(editor.battle.id, expected, editor);
      }
    } catch (error) {
      if (
        !adoption &&
        error instanceof Error &&
        error.message === "Local battle conflict" &&
        active()
      ) {
        saveConflicted.current = true;
        setLocalConflict(true);
        setLocalReview(null);
      }
      throw error;
    }
    if (!active()) return;
    if (pendingStart.current?.id === row.id) {
      pendingStart.current.complete();
      pendingStart.current = null;
    }
    latestSaved.current = row;
    setSaved(row);
    if (pendingEdits.current === 0) setCandidate(null);
    setLocalConflict(false);
    setLocalReview(null);
    setMessage(
      localBattle
        ? "メモリ内のデモ記録に保存しました。デモ終了時に破棄されます。"
        : "端末に保存しました。",
    );
  }
  function dispatchEdit(action: (editor: BattleEditor) => BattleEditor) {
    if (!db || (initialBattle && !localBattle)) return;
    const token = generation.current;
    const id = latestSaved.current?.id;
    if (!id || (locked.current && pendingEdits.current === 0)) return;
    if (pendingEdits.current === 0) editFailed.current = false;
    if (!displayedEditor.current || editFailed.current) return;
    // Keep the optimistic view stable while durable writes run in order.
    const before = displayedEditor.current;
    const next = action(before);
    const startsBattle =
      selectionPolicy !== undefined &&
      before.battle.status === "preparing" &&
      next.battle.status === "active";
    displayedEditor.current = next;
    setCandidate(next);
    pendingEdits.current++;
    setSavingEdits(true);
    editQueue.current = editQueue.current
      .then(async () => {
        const row = latestSaved.current;
        if (
          generation.current !== token ||
          !row ||
          row.id !== id ||
          editFailed.current
        )
          return;
        let success = false;
        saveConflicted.current = false;
        await perform(async (active) => {
          await save(action(row.editor), active, row.sequence);
          success = true;
        });
        if (!success) {
          editFailed.current = true;
          if (startsBattle && !saveConflicted.current) {
            displayedEditor.current = row.editor;
            setCandidate(null);
          }
        }
      })
      .finally(() => {
        pendingEdits.current--;
        if (generation.current === token && pendingEdits.current === 0) {
          setSavingEdits(false);
          if (!editFailed.current) setCandidate(null);
        }
      });
  }
  const conflictActions =
    saved && review
      ? battleConflictActions(saved.editor, review.comparison)
      : null;
  const openFailureMessage = localBattle
    ? "保存した対戦をデモ記録から復元できませんでした。保存対戦IDを確認してください。保存済みのデータと未保存の入力は保持しています。"
    : partyId
      ? "対戦を準備できませんでした。構築ID・構築内容・接続状態を確認してください。未保存の入力は保持しています。"
      : "保存した対戦を復元できませんでした。保存対戦ID・接続状態を確認してください。保存済みのデータと未保存の入力は保持しています。";
  const readOnlyInitial = !!initialBattle && !localBattle;
  const manualDisabled =
    readOnlyInitial ||
    (!savingEdits && (busy || candidate !== null)) ||
    !!saved?.recoveredAs;
  const cloudConflictReview = battleConflictComparisonIsCurrentForSaved(
    saved,
    review,
  );
  const preparationStep =
    db &&
    !manualDisabled &&
    !localConflict &&
    !cloudConflictReview &&
    !(saved && !master)
      ? battlePreparationStep(candidate ?? saved?.editor)
      : null;
  const preparationCopy = preparationStep
    ? localBattle && preparationStep === "build-unselected"
      ? {
          heading: "対戦未選択",
          description: "開くデモの保存対戦がまだ選ばれていません。",
          next: "保存対戦を選び、「開く」を押します。",
        }
      : battlePreparationCopy[preparationStep]
    : null;
  return (
    <section aria-label="対戦ワークスペース">
      <h2>対戦ワークスペース</h2>
      {readOnlyInitial ? (
        <p>この対戦は保存・同期しない初期表示です。手動操作はできません。</p>
      ) : (
        <>
          <p>
            {localBattle
              ? "手動編集をメモリ内のデモ記録へ保存します。デモ終了時に破棄されます。"
              : "手動編集を端末へ保存し、認証後にクラウドへ非同期送信します。"}
          </p>
          <p>手動状態の文字・数値入力は、入力欄を離れると保存します。</p>
        </>
      )}
      {preparationStep && preparationCopy && (
        <section
          className="ui-card battle-preparation-guide"
          data-step={preparationStep}
          aria-label="対戦準備の状態"
          aria-live="polite"
        >
          <h3>{preparationCopy.heading}</h3>
          <p>{preparationCopy.description}</p>
          <p>次の操作: {preparationCopy.next}</p>
        </section>
      )}
      <output aria-live="polite">{cloudMessage}</output>
      {saved?.recoveredAs && (
        <output>
          この端末記録は読み取り専用で、同期を停止しています。復旧先ID:
          {saved.recoveredAs}
          。競合解消が途中で失敗した場合は再比較し、同じ復旧先への保存を再試行してください。
        </output>
      )}
      {saved && !localBattle && (
        <fieldset disabled={!db || busy || candidate !== null}>
          <legend>対戦の編集競合</legend>
          <button
            type="button"
            onClick={() =>
              void perform(async (active) => {
                setReview(null);
                const comparisons = await session.conflicts();
                if (!active()) return;
                const comparison = comparisons.find((row) => {
                  try {
                    return battleSchema.parse(row.local).id === saved.id;
                  } catch {
                    return false;
                  }
                });
                if (!comparison) {
                  setMessage("再送できる編集競合はありません。");
                  return;
                }
                setReview({
                  comparison,
                  sequence: saved.sequence,
                  battleId: saved.id,
                });
              })
            }
          >
            この対戦の最新版と比較
          </button>
          {review &&
            battleConflictComparisonIsCurrentForSaved(saved, review) && (
              <>
                <p>
                  端末の最新編集とサーバーの内容を確認してください。再送すると端末の実際の状態を採用します。操作履歴と仮想状態は端末に保持します。
                </p>
                <section aria-label="再送する端末の対戦">
                  <details>
                    <summary>再送する端末の記録</summary>
                    <pre>{JSON.stringify(saved.editor.battle, null, 2)}</pre>
                  </details>
                </section>
                <section aria-label="比較したサーバーの対戦">
                  <details>
                    <summary>比較したサーバーの記録</summary>
                    <pre>
                      {JSON.stringify(review.comparison.server, null, 2)}
                    </pre>
                  </details>
                </section>
                {conflictActions?.reason && (
                  <output>{conflictActions.reason}</output>
                )}
                {review.comparison.operation && (
                  <p>
                    保存操作が競合しています。同じ開始時コピーのサーバー版を採用し、競合した保存操作を取り下げられます。ゴミ箱状態の採用では同期を停止し、サーバーの復元は行いません。別の開始時コピーは採用できません。
                  </p>
                )}
                <button
                  type="button"
                  disabled={!!saved.recoveredAs || !conflictActions?.canAdopt}
                  onClick={() =>
                    void perform(async (active) => {
                      const latest = await db?.load(saved.id);
                      if (!active()) return;
                      if (!latest || latest.sequence !== review.sequence)
                        throw new Error("Local comparison changed");
                      await session.adoptBattleConflict(
                        review.comparison,
                        latest.editor.battle,
                        async (server) => {
                          if (!active()) throw new Error("Session changed");
                          await save(
                            adoptBattleEditor(latest.editor, server),
                            active,
                            latest.sequence,
                            true,
                          );
                        },
                      );
                      if (!active()) return;
                      setReview(null);
                      setMessage(
                        review.comparison.deleted
                          ? "確認したゴミ箱の版を端末へ保存しました。同期は停止中です。サーバーの復元は行っていません。"
                          : "確認したサーバー版を端末へ保存しました。",
                      );
                    })
                  }
                >
                  確認したサーバー版を採用
                </button>
                <p>
                  サーバー版の採用は実際の状態を置き換えます。未終了なら「元に戻す」で端末の状態へ戻せます。終了済みのサーバー版では操作履歴と仮想状態を破棄します。端末も終了済みの場合は終了結果だけを採用でき、対戦を再開しません。
                </p>
                <button
                  type="button"
                  disabled={!!saved.recoveredAs || !conflictActions?.canRetry}
                  onClick={() =>
                    void perform(async (active) => {
                      const latest = await db?.load(saved.id);
                      if (!active()) return;
                      if (!latest || latest.sequence !== review.sequence)
                        throw new Error("Local comparison changed");
                      await session.retryBattleConflict(
                        review.comparison,
                        latest.editor.battle,
                      );
                      if (!active()) return;
                      setReview(null);
                      setMessage("比較した版への再送を保存しました。");
                    })
                  }
                >
                  確認した端末の最新編集を再送
                </button>
                <p>
                  別IDへの復旧では、端末の最新の編集内容と操作履歴、仮想状態をコピーします。元の端末記録は読み取り専用で保持し、元IDの同期を停止します。比較したサーバー版と一時情報は変更・コピーしません。
                </p>
                <button
                  type="button"
                  disabled={
                    !canRecoverBattleConflict(saved.editor, review.comparison)
                  }
                  onClick={() =>
                    void perform(async (active) => {
                      const latest = await db?.load(saved.id);
                      if (!active()) return;
                      if (!latest || latest.sequence !== review.sequence || !db)
                        throw new Error("Local comparison changed");
                      const id = latest.recoveredAs ?? crypto.randomUUID();
                      await session.recoverBattleConflict(
                        review.comparison,
                        latest.editor.battle,
                        id,
                        async () => {
                          if (!active()) throw new Error("Session changed");
                          if (!db.recover)
                            throw new Error("Local recovery unavailable");
                          const source = await db.recover(
                            latest.id,
                            latest.sequence,
                            id,
                          );
                          if (!active()) throw new Error("Session changed");
                          setSaved(source);
                        },
                      );
                      if (!active()) return;
                      const copy = await db.load(id);
                      if (!active()) return;
                      if (!copy) throw new Error("Recovery copy unavailable");
                      setSaved(copy);
                      setBattleId(id);
                      setReview(null);
                      setMessage(
                        "端末の編集を別IDに復旧しました。元の記録は保持しています。クラウド保存は非同期で確認します。",
                      );
                    })
                  }
                >
                  確認した端末の編集を別IDに復旧
                </button>
              </>
            )}
        </fieldset>
      )}
      <fieldset disabled={!db || busy || candidate !== null}>
        <legend>対戦を開く</legend>
        <button
          type="button"
          onClick={() =>
            void perform(async (active) => {
              const rows = await db?.list();
              if (!active() || !rows) return;
              setLocalBattles(
                rows.sort((a, b) =>
                  b.editor.battle.startedAt.localeCompare(
                    a.editor.battle.startedAt,
                  ),
                ),
              );
              setListedLocalBattles(true);
              setMessage(
                localBattle
                  ? "デモの保存対戦を読み込みました。"
                  : "このアカウントの端末保存対戦を読み込みました。",
              );
            })
          }
        >
          {localBattle ? "デモの保存対戦を表示" : "端末の保存対戦を表示"}
        </button>
        {listedLocalBattles && (
          <label>
            {localBattle ? "デモの保存対戦" : "端末の保存対戦"}
            <select
              value={battleId}
              onChange={(e) => {
                setBattleId(e.target.value);
                setPartyId("");
              }}
            >
              <option value="">対戦を選択</option>
              {battleId && !localBattles.some((row) => row.id === battleId) && (
                <option value={battleId}>一覧外の対戦</option>
              )}
              {localBattles.map(({ id, editor }, index) => (
                <option key={id} value={id}>
                  {index + 1}. {editor.battle.startedAt} /{" "}
                  {battleStatusLabels[editor.battle.status]}
                </option>
              ))}
            </select>
          </label>
        )}
        {listedLocalBattles && !localBattles.length && (
          <p>
            {localBattle
              ? "デモの保存対戦はありません。"
              : "このアカウントの端末保存対戦はありません。"}
          </p>
        )}
        {!localBattle && (
          <>
            <button
              type="button"
              onClick={() =>
                void perform(async (active) => {
                  const page = await session.listCollection("party");
                  const rows = page.items.map((row) =>
                    partySchema.parse(row.payload),
                  );
                  if (!active()) return;
                  setParties(rows);
                  setPartyCursor(page.nextCursor);
                  setListedParties(true);
                  setMessage(
                    "構築一覧を読み込みました。開始時に合法性と最新版を確認します。",
                  );
                })
              }
            >
              構築一覧を更新
            </button>
            {listedParties && (
              <label>
                保存済み構築
                <select
                  value={partyId}
                  onChange={(e) => setPartyId(e.target.value)}
                >
                  <option value="">構築を選択</option>
                  {partyId &&
                    !parties.some((party) => party.id === partyId) && (
                      <option value={partyId}>一覧外の構築</option>
                    )}
                  {parties.map((party, index) => (
                    <option key={party.id} value={party.id}>
                      {index + 1}. {party.name}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {partyCursor && (
              <button
                type="button"
                onClick={() =>
                  void perform(async (active) => {
                    const page = await session.listCollection(
                      "party",
                      partyCursor,
                      undefined,
                      () => {
                        if (active()) {
                          if (parties.some((party) => party.id === partyId))
                            setPartyId("");
                          setParties([]);
                          setPartyCursor(null);
                        }
                      },
                    );
                    const rows = page.items.map((row) =>
                      partySchema.parse(row.payload),
                    );
                    if (!active()) return;
                    if (page.restarted) {
                      setParties(rows);
                    } else {
                      const merged = new Map(
                        parties.map((party) => [party.id, party]),
                      );
                      for (const party of rows) merged.set(party.id, party);
                      setParties([...merged.values()]);
                    }
                    setPartyCursor(page.nextCursor);
                  })
                }
              >
                次の構築を表示
              </button>
            )}
          </>
        )}
        <details>
          <summary>
            {localBattle ? "保存対戦IDを確認・入力する" : "IDを確認・入力する"}
          </summary>
          {!localBattle &&
            parties
              .filter((party) => party.id === partyId)
              .map((party) => (
                <p key={party.id}>
                  ルールID: {party.rulesetId} / データ版: {party.dataVersion}
                </p>
              ))}
          {!localBattle && (
            <label>
              構築ID（空欄なら保存対戦を復元）
              <input
                value={partyId}
                onChange={(e) => setPartyId(e.target.value)}
              />
            </label>
          )}
          <label>
            保存対戦ID
            <input
              value={battleId}
              onChange={(e) => setBattleId(e.target.value)}
            />
          </label>
        </details>
        <button
          type="button"
          onClick={() =>
            void perform(async (active) => {
              if (!battleId && (localBattle || !partyId)) {
                if (active())
                  setMessage(
                    localBattle
                      ? "保存対戦IDを入力してください。"
                      : "構築IDまたは保存対戦IDを入力してください。",
                  );
                return;
              }
              if (partyId && !localBattle) {
                let prepared: Awaited<ReturnType<typeof prepareSessionBattle>>;
                try {
                  prepared = await prepareSessionBattle(session, partyId, {
                    id: crypto.randomUUID(),
                    startedAt: new Date().toISOString(),
                    nextPokemonId: () => crypto.randomUUID(),
                  });
                } catch {
                  if (active()) setMessage(openFailureMessage);
                  return;
                }
                if (!active()) return;
                const existing = await db?.load(prepared.battle.id);
                if (!active()) return;
                setSpecies(
                  (prepared.catalog.master as { species: NamedEntry[] })
                    .species,
                );
                setFacts(prepared.catalog.master as NonNullable<typeof facts>);
                setMaster(prepared.catalog.master as BattleCatalog);
                pendingStart.current = {
                  id: prepared.battle.id,
                  complete: prepared.complete,
                };
                if (existing) {
                  prepared.complete();
                  pendingStart.current = null;
                  setSaved(existing);
                } else {
                  setSaved(null);
                  await save(createBattleEditor(prepared.battle), active, null);
                }
              } else {
                let row = await db?.load(battleId);
                if (!active()) return;
                if (!row && localBattle) {
                  setMessage("このデモ記録に登録されていない保存対戦IDです。");
                  return;
                }
                if (!row) {
                  let cloud: Awaited<
                    ReturnType<typeof session.restoreCloudBattle>
                  >;
                  try {
                    cloud = await session.restoreCloudBattle(battleId);
                  } catch {
                    if (active()) setMessage(openFailureMessage);
                    return;
                  }
                  if (!active()) return;
                  row = await db?.save(
                    battleId,
                    null,
                    createBattleEditor(cloud.payload),
                  );
                }
                if (!row) throw new Error("Missing battle");
                if (!active()) return;
                const catalogCurrent =
                  master?.dataVersion ===
                  row.editor.battle.versions.dataVersion;
                setSaved(row);
                setReopenVersion((value) => value + 1);
                if (!catalogCurrent) {
                  setSpecies([]);
                  setFacts(undefined);
                  setMaster(undefined);
                }
                setMessage(
                  localBattle
                    ? "保存内容をメモリ内のデモ記録から復元しました。デモ終了時に破棄されます。"
                    : "保存内容を復元しました。端末に記録がない対戦はクラウドから取得します。",
                );
                if (!catalogCurrent) {
                  try {
                    const catalog = await loadCatalog(
                      row.editor.battle.versions.dataVersion,
                    );
                    if (
                      catalog.dataVersion !==
                      row.editor.battle.versions.dataVersion
                    )
                      throw new Error("Version mismatch");
                    if (!active()) return;
                    setSpecies(
                      (catalog.master as { species: NamedEntry[] }).species,
                    );
                    setFacts(catalog.master as NonNullable<typeof facts>);
                    setMaster(catalog.master as BattleCatalog);
                  } catch {
                    if (active())
                      setMessage(
                        localBattle
                          ? "デモの保存内容を復元しました。記録された版のカタログを取得・検証できません。入力は保持しています。「記録版のカタログ取得を再試行」を押してください。最新版への置換は行いません。日本語検索・判明情報入力・計算は利用できません。"
                          : "端末の保存内容を復元しました。記録された版のカタログを取得・検証できません。入力は保持しています。接続・ログインを確認し、「記録版のカタログ取得を再試行」を押してください。最新版への置換は行いません。日本語検索・判明情報入力・計算は利用できません。",
                      );
                  }
                }
              }
            })
          }
        >
          開く
        </button>
        {saved && !master && (
          <button
            type="button"
            onClick={() =>
              void perform(async (active) => {
                const version = saved.editor.battle.versions.dataVersion;
                const catalog = await loadCatalog(version);
                if (catalog.dataVersion !== version)
                  throw new Error("Version mismatch");
                if (!active()) return;
                setSpecies(
                  (catalog.master as { species: NamedEntry[] }).species,
                );
                setFacts(catalog.master as NonNullable<typeof facts>);
                setMaster(catalog.master as BattleCatalog);
                setMessage(
                  "記録された版のカタログを取得しました。対戦の入力は保持しています。",
                );
              })
            }
          >
            記録版のカタログ取得を再試行
          </button>
        )}
      </fieldset>
      <output>
        <span key={message.version}>{message.text}</span>
      </output>
      {candidate && localConflict && !busy && (
        <section
          aria-label={localBattle ? "デモ記録の保存競合" : "別タブとの保存競合"}
        >
          <p>
            {localBattle
              ? "デモ記録の保存と競合しました。未保存入力を保持しています。最新版を比較して再適用するか、入力を明示的に破棄してください。"
              : "別タブの保存と競合しました。未保存入力を保持しています。最新版を比較して再適用するか、入力を明示的に破棄してください。"}
          </p>
          <button
            type="button"
            onClick={() =>
              void perform(async (active) => {
                const latest = await db?.load(candidate.battle.id);
                if (!latest) throw new Error("Saved battle unavailable");
                if (active()) setLocalReview(latest);
              })
            }
          >
            {localBattle ? "最新のデモ記録と比較" : "最新の端末記録と比較"}
          </button>
          {localReview && (
            <>
              <h4>未保存入力</h4>
              <details>
                <summary>記録の詳細</summary>
                <pre>{JSON.stringify(candidate, null, 2)}</pre>
              </details>
              <h4>{localBattle ? "最新のデモ記録" : "最新の端末記録"}</h4>
              <details>
                <summary>記録の詳細</summary>
                <pre>{JSON.stringify(localReview.editor, null, 2)}</pre>
              </details>
              <button
                type="button"
                disabled={!!localReview.recoveredAs}
                onClick={() =>
                  void perform((active) =>
                    save(
                      candidate.battle.status === "finished"
                        ? editBattle(localReview.editor, {
                            ...candidate.battle,
                            revision: localReview.editor.battle.revision,
                          })
                        : compareBattleState(
                            editBattle(localReview.editor, {
                              ...candidate.battle,
                              revision: localReview.editor.battle.revision,
                            }),
                            candidate.virtual,
                          ),
                      active,
                      localReview.sequence,
                    ),
                  )
                }
              >
                未保存入力を最新版へ再適用
              </button>
              <button
                type="button"
                onClick={() =>
                  void perform(async (active) => {
                    const latest = await db?.load(candidate.battle.id);
                    if (!latest || latest.sequence !== localReview.sequence) {
                      setLocalReview(null);
                      throw new Error("Local battle conflict");
                    }
                    if (!active()) return;
                    setViewVersion((value) => value + 1);
                    setSaved(latest);
                    setCandidate(null);
                    setLocalConflict(false);
                    setLocalReview(null);
                    setReview(null);
                    setMessage(
                      localBattle
                        ? "未保存入力を破棄し、最新のデモ記録を開きました。"
                        : "未保存入力を破棄し、最新の端末記録を開きました。",
                    );
                  })
                }
              >
                未保存入力を破棄して最新版を開く
              </button>
            </>
          )}
        </section>
      )}
      {candidate && !localConflict && !busy && (
        <button
          type="button"
          onClick={() => void perform((active) => save(candidate, active))}
        >
          {localBattle ? "デモ記録の保存を再試行" : "端末保存を再試行"}
        </button>
      )}
      {(candidate ?? saved?.editor) && (
        <fieldset disabled={manualDisabled}>
          <legend>手動操作</legend>
          <BattleEditorView
            key={`${(candidate ?? saved?.editor)?.battle.id}:${viewVersion}`}
            reopenVersion={reopenVersion}
            enableCalculation={enableCalculation}
            editor={(candidate ?? saved?.editor) as BattleEditor}
            persistLayout={!localBattle && !initialBattle}
            species={species}
            {...(master ? { master } : {})}
            {...(facts ? { facts } : {})}
            inference={displayedInference}
            validateInference={externalInference === undefined}
            {...(inferenceRetry ? { onInferenceRetry: inferenceRetry } : {})}
            {...(selectionPolicy ? { selectionPolicy } : {})}
            {...(onNextBattle && !candidate && !busy && !savingEdits
              ? { onNextBattle }
              : {})}
            change={(editor) => dispatchEdit(() => editor)}
            dispatch={dispatchEdit}
          />
        </fieldset>
      )}
    </section>
  );
}
