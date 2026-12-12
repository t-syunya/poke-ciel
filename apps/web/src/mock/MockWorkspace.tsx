import { useEffect, useMemo, useState } from "react";
import { calculateStats } from "../../../../packages/battle-engine/src/stats";
import type { Battle } from "../../../../packages/domain/src/battle";
import {
  finishBattle,
  revealBattleInfo,
  setLatestState,
} from "../../../../packages/domain/src/battle";
import { showdownIdSchema } from "../../../../packages/domain/src/index";
import { MockPokemonImage } from "./MockPokemonImage";
import {
  createMockBattle,
  mockOpponentMemberId,
  mockOwnMemberId,
} from "./mockBattle";
import {
  MOCK_MOVES,
  MOCK_OPPONENT_PARTY,
  MOCK_OWN_PARTY,
  MOCK_RULESET,
  mockCatalog,
  mockMoveName,
} from "./mockCatalog";
import type { DamageSummary } from "./mockDamage";
import {
  expectedPercent,
  mockMaxHp,
  remainingHp,
  summarizeDamage,
} from "./mockDamage";
import {
  defaultMockSpread,
  MOCK_NATURES,
  MOCK_POINTS_PER_STAT,
  MOCK_POINTS_TOTAL,
  MOCK_STAT_KEYS,
  MOCK_STAT_LABELS,
  type MockSpread,
  type MockStatKey,
  mockNatureEffect,
  mockOpponentBuild,
  mockPointTotal,
  setMockPoint,
} from "./mockOpponent";
import { useMockCalculation } from "./useMockCalculation";

const TYPE_NAMES: Record<string, string> = {
  normal: "ノーマル",
  fire: "ほのお",
  water: "みず",
  electric: "でんき",
  grass: "くさ",
  ice: "こおり",
  fighting: "かくとう",
  poison: "どく",
  ground: "じめん",
  flying: "ひこう",
  psychic: "エスパー",
  bug: "むし",
  rock: "いわ",
  ghost: "ゴースト",
  dragon: "ドラゴン",
  dark: "あく",
  steel: "はがね",
  fairy: "フェアリー",
};

const TYPE_COLORS: Record<string, string> = {
  normal: "#9a9a86",
  fire: "#d9663a",
  water: "#4f7fd0",
  electric: "#c9a227",
  grass: "#5aa24f",
  ice: "#4fa7b8",
  fighting: "#b04a3a",
  poison: "#8f4fa8",
  ground: "#b08a45",
  flying: "#7f8fd0",
  psychic: "#d05f96",
  bug: "#8aa03a",
  rock: "#a89055",
  ghost: "#6b5fa0",
  dragon: "#5669d5",
  dark: "#5a4a42",
  steel: "#7f8a99",
  fairy: "#d479b0",
};

const WEATHER_OPTIONS = [
  { value: "none", label: "なし" },
  { value: "sun", label: "晴れ" },
  { value: "rain", label: "雨" },
  { value: "sandstorm", label: "砂嵐" },
  { value: "snow", label: "雪" },
] as const;

const OUTCOMES = [
  { value: "win", label: "勝利" },
  { value: "loss", label: "敗北" },
  { value: "draw", label: "引き分け" },
  { value: "unknown", label: "不明" },
] as const;

type Outcome = (typeof OUTCOMES)[number]["value"];

function initialSpreads(): Record<string, MockSpread> {
  return Object.fromEntries(
    MOCK_OPPONENT_PARTY.map((species) => [
      species.id,
      defaultMockSpread(species),
    ]),
  );
}

function typeLabel(type: string) {
  return TYPE_NAMES[type] ?? type;
}

function typeColor(type: string) {
  return TYPE_COLORS[type] ?? "#8b8ea3";
}

function damageText(summary: DamageSummary | null, pending: boolean) {
  if (!summary) return pending ? "計算中" : "—";
  if (summary.kind === "unsupported") return "未対応";
  if (summary.minPct === null || summary.maxPct === null) {
    return `${summary.min}–${summary.max}`;
  }
  return `${summary.minPct}–${summary.maxPct}%`;
}

function hpText(maxHp: number | null, percent: number) {
  if (maxHp === null) return `${percent}%`;
  return `${remainingHp(maxHp, percent)} / ${maxHp} (${percent}%)`;
}

export function MockWorkspace() {
  const [battle, setBattle] = useState<Battle>(() => createMockBattle());
  const [spreads, setSpreads] =
    useState<Record<string, MockSpread>>(initialSpreads);
  const [tab, setTab] = useState<"moves" | "damage" | "other">("moves");
  const [selectedMove, setSelectedMove] = useState(0);
  const [toast, setToast] = useState<string | null>(null);
  const [endOpen, setEndOpen] = useState(false);
  const [outcome, setOutcome] = useState<Outcome>("win");

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), 2500);
    return () => clearTimeout(timer);
  }, [toast]);

  const latest = battle.latest;
  const ownActiveId = latest?.activeSlots.own[0] ?? mockOwnMemberId(0);
  const oppActiveId =
    latest?.activeSlots.opponent[0] ?? mockOpponentMemberId(0);
  const ownIndex = Math.max(
    0,
    MOCK_OWN_PARTY.findIndex(
      (_, index) => mockOwnMemberId(index) === ownActiveId,
    ),
  );
  const oppIndex = Math.max(
    0,
    MOCK_OPPONENT_PARTY.findIndex(
      (_, index) => mockOpponentMemberId(index) === oppActiveId,
    ),
  );
  const ownSpecies = MOCK_OWN_PARTY[ownIndex] ?? MOCK_OWN_PARTY[0];
  const oppSpecies = MOCK_OPPONENT_PARTY[oppIndex] ?? MOCK_OPPONENT_PARTY[0];
  const ownMember = battle.own.find((slot) => slot?.id === ownActiveId) ?? null;
  const oppMember =
    battle.opponent.find((slot) => slot?.id === oppActiveId) ?? null;
  const ownBuild = ownMember?.startBuild ?? null;

  const ownMaxHp = useMemo(
    () => (ownBuild ? mockMaxHp(mockCatalog, MOCK_RULESET, ownBuild) : null),
    [ownBuild],
  );
  const oppSpread = useMemo(
    () => spreads[oppSpecies.id] ?? defaultMockSpread(oppSpecies),
    [spreads, oppSpecies],
  );
  const oppBuild = useMemo(() => {
    try {
      return mockOpponentBuild(mockCatalog, battle, oppActiveId, oppSpread);
    } catch {
      return null;
    }
  }, [battle, oppActiveId, oppSpread]);
  const oppMaxHp = useMemo(
    () => (oppBuild ? mockMaxHp(mockCatalog, MOCK_RULESET, oppBuild) : null),
    [oppBuild],
  );
  const oppStats = useMemo(() => {
    if (!oppBuild) return null;
    const result = calculateStats(mockCatalog, MOCK_RULESET, oppBuild);
    return result.status === "success" ? result.stats : null;
  }, [oppBuild]);
  const spreadTotal = mockPointTotal(oppSpread.statPoints);

  const ownState = latest?.pokemon.find(
    (row) => row.pokemonId === ownActiveId,
  )?.state;
  const oppState = latest?.pokemon.find(
    (row) => row.pokemonId === oppActiveId,
  )?.state;
  const ownPercent =
    ownState?.currentHp?.kind === "rounded-percent"
      ? ownState.currentHp.value
      : 100;
  const oppPercent =
    oppState?.currentHp?.kind === "rounded-percent"
      ? oppState.currentHp.value
      : 100;
  const ownRemaining = remainingHp(ownMaxHp, ownPercent);
  const oppRemaining = remainingHp(oppMaxHp, oppPercent);

  const calc = useMockCalculation(
    mockCatalog,
    battle,
    {
      own: ownActiveId,
      opponent: oppActiveId,
    },
    oppBuild,
  );

  const resultFor = (side: "own" | "opponent", moveId: string) => {
    const index = calc.rows.findIndex(
      (row) => row.side === side && !row.critical && row.moveId === moveId,
    );
    return index >= 0 ? calc.results?.[index] : undefined;
  };

  const ownMoveSummaries = ownSpecies.moves.map((moveId) => {
    const summary = summarizeDamage(
      resultFor("own", moveId),
      oppMaxHp,
      oppRemaining,
    );
    return { moveId, summary };
  });

  const selectedMoveId =
    ownSpecies.moves[selectedMove] ?? ownSpecies.moves[0] ?? "";
  const selectedSummary =
    ownMoveSummaries.find((row) => row.moveId === selectedMoveId)?.summary ??
    null;

  const ranking = ownSpecies.moves
    .map((moveId) => {
      const result = resultFor("own", moveId);
      return {
        moveId,
        score: expectedPercent(result, oppMaxHp),
        unsupported: result?.status === "unsupported",
      };
    })
    .sort((a, b) => (b.score ?? -1) - (a.score ?? -1));

  function notify(message: string) {
    setToast(message);
  }

  function selectOwn(index: number) {
    setSelectedMove(0);
    setBattle((current) => {
      const state = current.latest;
      if (!state) return current;
      return setLatestState(current, {
        ...state,
        activeSlots: { ...state.activeSlots, own: [mockOwnMemberId(index)] },
      });
    });
  }

  function selectOpponent(index: number) {
    setBattle((current) => {
      const state = current.latest;
      if (!state) return current;
      return setLatestState(current, {
        ...state,
        activeSlots: {
          ...state.activeSlots,
          opponent: [mockOpponentMemberId(index)],
        },
      });
    });
  }

  function setHp(side: "own" | "opponent", percent: number) {
    setBattle((current) => {
      const state = current.latest;
      if (!state) return current;
      const targetId =
        side === "own"
          ? state.activeSlots.own[0]
          : state.activeSlots.opponent[0];
      if (!targetId) return current;
      return setLatestState(current, {
        ...state,
        pokemon: state.pokemon.map((row) =>
          row.pokemonId === targetId
            ? {
                ...row,
                state: {
                  ...row.state,
                  currentHp: {
                    kind: "rounded-percent" as const,
                    value: percent,
                    full: percent === 100,
                    fainted: percent === 0,
                  },
                },
              }
            : row,
        ),
      });
    });
  }

  function setWeather(value: string) {
    setBattle((current) => {
      const state = current.latest;
      if (!state) return current;
      return setLatestState(current, {
        ...state,
        weather: value === "none" ? null : showdownIdSchema.parse(value),
      });
    });
  }

  function setScreen(value: "none" | "reflect" | "lightScreen") {
    setBattle((current) => {
      const state = current.latest;
      if (!state) return current;
      return setLatestState(current, {
        ...state,
        screens: {
          ...state.screens,
          opponent: {
            reflect: value === "reflect",
            lightScreen: value === "lightScreen",
            auroraVeil: false,
          },
        },
      });
    });
  }

  function changePoint(key: MockStatKey, value: number) {
    setSpreads((current) => ({
      ...current,
      [oppSpecies.id]: setMockPoint(
        current[oppSpecies.id] ?? defaultMockSpread(oppSpecies),
        key,
        value,
      ),
    }));
  }

  function changeNature(natureId: string) {
    setSpreads((current) => ({
      ...current,
      [oppSpecies.id]: {
        ...(current[oppSpecies.id] ?? defaultMockSpread(oppSpecies)),
        natureId,
      },
    }));
  }

  function resetSpread() {
    setSpreads((current) => ({
      ...current,
      [oppSpecies.id]: defaultMockSpread(oppSpecies),
    }));
  }

  function toggleRevealedMove(rawMoveId: string) {
    const moveId = showdownIdSchema.parse(rawMoveId);
    setBattle((current) => {
      const target = current.opponent.find(
        (slot) => slot?.id === current.latest?.activeSlots.opponent[0],
      );
      if (!target) return current;
      const has = target.revealed.moves.includes(moveId);
      const moves = has
        ? target.revealed.moves.filter((move) => move !== moveId)
        : [...target.revealed.moves, moveId].slice(0, 4);
      return revealBattleInfo(current, { ...target.revealed, moves });
    });
  }

  function reset() {
    setBattle(createMockBattle());
    setSpreads(initialSpreads());
    setSelectedMove(0);
    setTab("moves");
    notify("リセットしました");
  }

  function confirmEnd() {
    setBattle((current) =>
      finishBattle(current, {
        outcome,
        reason: "モック終了",
        tags: ["mock"],
        memo: "",
        finishedAt: new Date().toISOString(),
      }),
    );
    setEndOpen(false);
    notify("対戦を終了しました");
  }

  const weatherValue = latest?.weather ?? "none";
  const screenValue = latest?.screens.opponent.reflect
    ? "reflect"
    : latest?.screens.opponent.lightScreen
      ? "lightScreen"
      : "none";
  const natureEffect = mockNatureEffect(oppSpread.natureId);
  const pointsLeft = MOCK_POINTS_TOTAL - spreadTotal;

  return (
    <>
      <header>
        <div className="brand">
          <span className="brand-mark" aria-hidden="true">
            ◈
          </span>
          <strong>PokéCiel</strong>
          <span className="tagline">― すべての対戦に、智慧を</span>
        </div>
        <div className="tools">
          <span className="mock-badge">合成データ</span>
          <button
            type="button"
            onClick={() => notify("同期は現在利用できません")}
          >
            <span className="dot">☁</span> 同期中…
          </button>
          <button
            type="button"
            className="round"
            onClick={() => notify("ヘルプは準備中です")}
          >
            ?
          </button>
          <button
            type="button"
            className="round"
            onClick={() => notify("設定は準備中です")}
          >
            ⚙
          </button>
        </div>
      </header>

      <div className="shell">
        <aside>
          <nav>
            <button type="button" className="active">
              ⚔ <span>対戦ワークスペース</span>
            </button>
            <button
              type="button"
              onClick={() => notify("ポケモン管理は準備中です")}
            >
              ♙ <span>ポケモン管理</span>
            </button>
            <button
              type="button"
              onClick={() => notify("パーティ管理は準備中です")}
            >
              ♧ <span>パーティ管理</span>
            </button>
            <button
              type="button"
              onClick={() => notify("環境分析は準備中です")}
            >
              ⊕ <span>環境分析（最新）</span>
            </button>
            <div className="divider" />
            <button
              type="button"
              onClick={() => notify("データ管理は準備中です")}
            >
              ▤ <span>データ管理　›</span>
            </button>
            <button type="button" onClick={() => notify("設定は準備中です")}>
              ⚙ <span>設定　›</span>
            </button>
          </nav>
          <div className="version">
            <span className="dot">●</span> mock
          </div>
        </aside>

        <main>
          <div className="heading">
            <h1>⚔ 対戦ワークスペース</h1>
            <div className="actions">
              <select aria-label="対戦形式" defaultValue="single">
                <option value="single">🎮 シングルバトル</option>
                <option value="double" disabled>
                  ダブルバトル
                </option>
              </select>
              <button type="button" onClick={reset}>
                ⟳ リセット
              </button>
              <button
                type="button"
                className="primary"
                onClick={() => setEndOpen(true)}
                disabled={battle.status === "finished"}
              >
                ■ 対戦を終了
              </button>
            </div>
          </div>

          {battle.status === "finished" && battle.result && (
            <output className="result-banner">
              <strong>
                対戦終了：
                {
                  OUTCOMES.find((o) => o.value === battle.result?.outcome)
                    ?.label
                }
              </strong>
              <button type="button" onClick={reset}>
                リセットして再開
              </button>
            </output>
          )}

          <div className="layout">
            <section className="panel party">
              <div className="row spread">
                <h2>▣ 自分のパーティ</h2>
                <button
                  type="button"
                  className="quiet"
                  onClick={() => notify("個体編集は準備中です")}
                >
                  ✎ 編集
                </button>
              </div>
              <div>
                {MOCK_OWN_PARTY.map((species, index) => (
                  <button
                    type="button"
                    key={species.id}
                    className={`member ${index === ownIndex ? "selected" : ""}`}
                    aria-pressed={index === ownIndex}
                    onClick={() => selectOwn(index)}
                  >
                    <MockPokemonImage
                      form={species.form}
                      name={species.nameJa}
                    />
                    <div>
                      <strong>{species.nameJa}</strong>
                      <small>Lv.50</small>
                    </div>
                    <div className="symbols">
                      <span
                        className={
                          species.gender === "female" ? "female" : "male"
                        }
                      >
                        {species.gender === "female" ? "♀" : "♂"}
                      </span>
                      <span>♢</span>
                    </div>
                  </button>
                ))}
              </div>
            </section>

            <div className="center">
              <section className="panel field">
                <h2>現在の場の状況</h2>
                <div className="field-sides">
                  <div>
                    <div className="side-title">自分の場</div>
                    <div className="combatant">
                      <MockPokemonImage
                        form={ownSpecies.form}
                        name={ownSpecies.nameJa}
                      />
                      <div className="info">
                        <strong>{ownSpecies.nameJa}</strong>
                        <div>Lv.50</div>
                        <div className="hp">
                          <div
                            className="fill"
                            style={{ width: `${ownPercent}%` }}
                          />
                          <span>{hpText(ownMaxHp, ownPercent)}</span>
                        </div>
                        <input
                          className="hp-range"
                          type="range"
                          min={0}
                          max={100}
                          value={ownPercent}
                          aria-label="自分の残りHP"
                          onChange={(event) =>
                            setHp("own", Number(event.target.value))
                          }
                        />
                      </div>
                    </div>
                  </div>
                  <div>
                    <div className="side-title enemy-title">相手の場</div>
                    <select
                      className="opponent-select"
                      aria-label="相手（モック選択）"
                      value={oppIndex}
                      onChange={(event) =>
                        selectOpponent(Number(event.target.value))
                      }
                      disabled={battle.status === "finished"}
                    >
                      {MOCK_OPPONENT_PARTY.map((species, index) => (
                        <option key={species.id} value={index}>
                          {species.nameJa}
                        </option>
                      ))}
                    </select>
                    <div className="combatant">
                      <MockPokemonImage
                        form={oppSpecies.form}
                        name={oppSpecies.nameJa}
                      />
                      <div className="info">
                        <strong>{oppSpecies.nameJa}</strong>
                        <div>Lv.50</div>
                        <div className="hp">
                          <div
                            className="fill enemy"
                            style={{ width: `${oppPercent}%` }}
                          />
                          <span>{hpText(oppMaxHp, oppPercent)}</span>
                        </div>
                        <input
                          className="hp-range"
                          type="range"
                          min={0}
                          max={100}
                          value={oppPercent}
                          aria-label="相手の残りHP"
                          onChange={(event) =>
                            setHp("opponent", Number(event.target.value))
                          }
                        />
                      </div>
                    </div>
                  </div>
                </div>
                <div className="conditions">
                  <div className="condition">
                    <b>☼</b>
                    <label>
                      天候
                      <select
                        value={weatherValue}
                        onChange={(event) => setWeather(event.target.value)}
                        disabled={battle.status === "finished"}
                      >
                        {WEATHER_OPTIONS.map((option) => (
                          <option key={option.value} value={option.value}>
                            {option.label}
                          </option>
                        ))}
                      </select>
                    </label>
                  </div>
                  <div className="condition">
                    <b>♧</b>
                    <label>
                      フィールド
                      <select value="none" disabled>
                        <option value="none">なし</option>
                      </select>
                    </label>
                  </div>
                  <div className="condition">
                    <b>•••</b>
                    <label>
                      相手の壁
                      <select
                        value={screenValue}
                        onChange={(event) =>
                          setScreen(
                            event.target.value as
                              | "none"
                              | "reflect"
                              | "lightScreen",
                          )
                        }
                        disabled={battle.status === "finished"}
                      >
                        <option value="none">なし</option>
                        <option value="reflect">リフレクター</option>
                        <option value="lightScreen">ひかりのかべ</option>
                      </select>
                    </label>
                  </div>
                </div>
              </section>

              <section className="panel moves-panel">
                <div className="tabs">
                  <button
                    type="button"
                    className={tab === "moves" ? "active" : ""}
                    onClick={() => setTab("moves")}
                  >
                    ⚔ 技の選択
                  </button>
                  <button
                    type="button"
                    className={tab === "damage" ? "active" : ""}
                    onClick={() => setTab("damage")}
                  >
                    ⌁ ダメージ計算
                  </button>
                  <button
                    type="button"
                    className={tab === "other" ? "active" : ""}
                    onClick={() => setTab("other")}
                  >
                    ◌ その他の計算
                  </button>
                </div>

                {tab === "moves" && (
                  <div>
                    <h2>⚔ {ownSpecies.nameJa}の技</h2>
                    <div className="move-grid">
                      {ownSpecies.moves.map((moveId, index) => {
                        const move = MOCK_MOVES[moveId];
                        const summary =
                          ownMoveSummaries[index]?.summary ?? null;
                        return (
                          <button
                            type="button"
                            key={moveId}
                            className={`move ${index === selectedMove ? "active" : ""}`}
                            onClick={() => setSelectedMove(index)}
                          >
                            <span
                              className="type-icon"
                              style={{
                                background: typeColor(move?.type ?? ""),
                              }}
                            >
                              {move?.category === "physical" ? "▲" : "✦"}
                            </span>
                            {mockMoveName(moveId)}
                            <span className="type">
                              {typeLabel(move?.type ?? "")}
                            </span>
                            <span className="pp">
                              {damageText(summary, calc.pending)}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                    <div className="prediction">
                      <h3>▣ ダメージ予測（対{oppSpecies.nameJa}）</h3>
                      <div className="result">
                        <div className="move active">
                          {mockMoveName(selectedMoveId)}
                        </div>
                        <div>
                          <strong>
                            {selectedSummary?.kind === "unsupported"
                              ? `未対応（${selectedSummary.reason}）`
                              : selectedSummary?.kind === "range"
                                ? `推定ダメージ：${selectedSummary.minPct}–${selectedSummary.maxPct}%（${selectedSummary.ko}）`
                                : calc.pending
                                  ? "計算中"
                                  : "—"}
                          </strong>
                          <div className="bar">
                            <i
                              style={{
                                width: `${
                                  selectedSummary?.kind === "range"
                                    ? (selectedSummary.maxPct ?? 0)
                                    : 0
                                }%`,
                              }}
                            />
                          </div>
                        </div>
                      </div>
                      {calc.failed && (
                        <p role="alert" className="note error">
                          計算できませんでした。状態を変更して再試行してください。
                        </p>
                      )}
                      {calc.error && (
                        <p role="alert" className="note error">
                          {calc.error}
                        </p>
                      )}
                    </div>
                  </div>
                )}

                {tab === "damage" && (
                  <div>
                    <h2>
                      ダメージ計算（{ownSpecies.nameJa} ↔ {oppSpecies.nameJa}）
                    </h2>
                    <h3>与ダメージ</h3>
                    <div className="calc-list">
                      {ownSpecies.moves.map((moveId) => {
                        const summary = summarizeDamage(
                          resultFor("own", moveId),
                          oppMaxHp,
                          oppRemaining,
                        );
                        return (
                          <div className="ranking" key={`own-${moveId}`}>
                            {mockMoveName(moveId)}
                            <span className="score">
                              {damageText(summary, calc.pending)}
                            </span>
                          </div>
                        );
                      })}
                    </div>
                    <h3>被ダメージ</h3>
                    <div className="calc-list">
                      {oppSpecies.moves.map((moveId) => {
                        const summary = summarizeDamage(
                          resultFor("opponent", moveId),
                          ownMaxHp,
                          ownRemaining,
                        );
                        return (
                          <div className="ranking" key={`opp-${moveId}`}>
                            {mockMoveName(moveId)}
                            <span className="score">
                              {damageText(summary, calc.pending)}
                            </span>
                          </div>
                        );
                      })}
                    </div>
                    {calc.failed && (
                      <p role="alert" className="note error">
                        計算できませんでした。状態を変更して再試行してください。
                      </p>
                    )}
                  </div>
                )}

                {tab === "other" && (
                  <div>
                    <h2>計算条件</h2>
                    <ul className="calc-notes">
                      <li>
                        天候：
                        {WEATHER_OPTIONS.find((o) => o.value === weatherValue)
                          ?.label ?? "なし"}
                      </li>
                      <li>
                        相手の壁：
                        {screenValue === "reflect"
                          ? "リフレクター"
                          : screenValue === "lightScreen"
                            ? "ひかりのかべ"
                            : "なし"}
                      </li>
                      <li>自分の残りHP：{ownPercent}%</li>
                      <li>相手の残りHP：{oppPercent}%</li>
                    </ul>
                  </div>
                )}
              </section>
            </div>

            <div className="right">
              <section className="panel">
                <h2>♧ 型推定（相手の{oppSpecies.nameJa}）</h2>
                <div className="candidate-list">
                  {MOCK_OPPONENT_PARTY.map((species, index) => (
                    <button
                      type="button"
                      key={species.id}
                      className={`candidate ${index === oppIndex ? "selected" : ""}`}
                      onClick={() => selectOpponent(index)}
                      disabled={battle.status === "finished"}
                    >
                      <MockPokemonImage
                        form={species.form}
                        name={species.nameJa}
                      />
                      <strong>{species.nameJa}</strong>
                      <span className="pct">
                        {Math.round(100 / MOCK_OPPONENT_PARTY.length)}%
                      </span>
                    </button>
                  ))}
                </div>
              </section>

              <section className="panel">
                <h2>♟ 行動候補（{ownSpecies.nameJa}）</h2>
                <div>
                  {ranking.map((row, index) => (
                    <div className="ranking" key={row.moveId}>
                      <span className={`rank ${index === 0 ? "first" : ""}`}>
                        {index + 1}
                      </span>
                      {mockMoveName(row.moveId)}
                      <span className="score">
                        {row.unsupported
                          ? "未対応"
                          : row.score === null
                            ? calc.pending
                              ? "計算中"
                              : "—"
                            : `期待値 ${row.score}%`}
                      </span>
                    </div>
                  ))}
                </div>
              </section>

              <section className="panel spread-panel">
                <div className="row spread">
                  <h2>⚙ 相手の型（計算用）</h2>
                  <button type="button" className="quiet" onClick={resetSpread}>
                    ⟳ 初期値
                  </button>
                </div>
                <div className="spread-nature">
                  <label>
                    性格
                    <select
                      aria-label="相手の性格"
                      value={oppSpread.natureId}
                      onChange={(event) => changeNature(event.target.value)}
                    >
                      {MOCK_NATURES.map((nature) => (
                        <option key={nature.id} value={nature.id}>
                          {nature.nameJa}
                        </option>
                      ))}
                    </select>
                  </label>
                  <span className="spread-effect">
                    {natureEffect
                      ? `${MOCK_STAT_LABELS[natureEffect.plus]}↑ / ${MOCK_STAT_LABELS[natureEffect.minus]}↓`
                      : "補正なし"}
                  </span>
                </div>
                <div className="spread-head" aria-hidden="true">
                  <span />
                  <span>振り</span>
                  <span />
                  <span>実数値</span>
                </div>
                <div className="spread-grid">
                  {MOCK_STAT_KEYS.map((key) => (
                    <label className="spread-row" key={key}>
                      <span className="spread-label">
                        {MOCK_STAT_LABELS[key]}
                      </span>
                      <input
                        type="range"
                        min={0}
                        max={MOCK_POINTS_PER_STAT}
                        value={oppSpread.statPoints[key]}
                        aria-label={`相手の${MOCK_STAT_LABELS[key]}の振り`}
                        onChange={(event) =>
                          changePoint(key, Number(event.target.value))
                        }
                      />
                      <span className="spread-points">
                        {oppSpread.statPoints[key]}
                      </span>
                      <span className="spread-value">
                        {oppStats ? oppStats[key] : "—"}
                      </span>
                    </label>
                  ))}
                </div>
                <div className="spread-total">
                  <span>
                    合計 {spreadTotal} / {MOCK_POINTS_TOTAL}
                  </span>
                  <span>残り {pointsLeft}</span>
                </div>
              </section>
            </div>

            <section className="panel bottom">
              <h2>⬡ 判明している相手の情報</h2>
              <div className="bottom-content">
                <div className="row">
                  <span>相手の選出</span>
                  <div className="slots">
                    {MOCK_OPPONENT_PARTY.map((species, index) => (
                      <button
                        type="button"
                        key={species.id}
                        className={`slot ${index === oppIndex ? "selected" : ""}`}
                        onClick={() => selectOpponent(index)}
                        disabled={battle.status === "finished"}
                      >
                        <MockPokemonImage
                          form={species.form}
                          name={species.nameJa}
                        />
                        {index === oppIndex && <small>場</small>}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="facts">
                  <h3>判明した情報</h3>
                  {oppMember ? (
                    <div className="pills">
                      {oppSpecies.moves.map((moveId) => {
                        const on = oppMember.revealed.moves.some(
                          (move) => move === moveId,
                        );
                        return (
                          <button
                            type="button"
                            key={moveId}
                            className={`pill ${on ? "on" : ""}`}
                            aria-pressed={on}
                            onClick={() => toggleRevealedMove(moveId)}
                          >
                            ♧ 技 {mockMoveName(moveId)}
                          </button>
                        );
                      })}
                    </div>
                  ) : (
                    <p className="note">対戦終了後は表示されません。</p>
                  )}
                </div>
              </div>
            </section>
          </div>

          <div className="mock-label">
            数値は合成データです。画像は PokéAPI Sprites を参照しています。
          </div>
        </main>
      </div>

      {toast && (
        <output className="toast" aria-live="polite">
          {toast}
        </output>
      )}

      {endOpen && (
        <div className="modal-backdrop">
          <dialog open className="modal" aria-labelledby="end-title">
            <h2 id="end-title">対戦を終了</h2>
            <p>結果を選択してください</p>
            <select
              aria-label="結果"
              value={outcome}
              onChange={(event) => setOutcome(event.target.value as Outcome)}
            >
              {OUTCOMES.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
            <div className="modal-actions">
              <button type="button" onClick={() => setEndOpen(false)}>
                キャンセル
              </button>
              <button type="button" className="primary" onClick={confirmEnd}>
                終了
              </button>
            </div>
          </dialog>
        </div>
      )}
    </>
  );
}
