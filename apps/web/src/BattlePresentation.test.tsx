import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import type {
  BattleMember,
  BattleState,
} from "../../../packages/domain/src/battle";
import { inferenceResultSchema } from "../../../packages/domain/src/index";
import {
  OpponentInference,
  type OpponentInferenceState,
  PokemonFrame,
  pokemonName,
} from "./BattlePresentation";

vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useState: () => [undefined, () => {}],
}));

const imageRoot =
  "https://raw.githubusercontent.com/PokeAPI/sprites/d7b009d97244ac1454f6ef44ed808ad5b9f8edab/sprites/pokemon";

it("既知の種族名はカタログ名、名称欠損・未登録は名称不明、ID未指定は未知として解決する", () => {
  const species = [
    { id: "rotomwash", nameJa: "ウォッシュロトム" },
    { id: "nameless" },
    { id: "blank", nameJa: "  " },
  ];
  expect(pokemonName(species, "rotomwash")).toBe("ウォッシュロトム");
  expect(pokemonName(species, "missing")).toBe("名称不明");
  expect(pokemonName(species, "nameless")).toBe("名称不明");
  expect(pokemonName(species, "blank")).toBe("名称不明");
  expect(pokemonName(species, undefined)).toBe("未知のポケモン");
});

it("画像URLを用途別に返し、画像欠損時は名前と記号を表示する", () => {
  const icon = renderToStaticMarkup(
    <PokemonFrame name="ウォッシュロトム" form="rotomwash" />,
  );
  expect(icon).toContain(
    `src="${imageRoot}/versions/generation-ix/champions/icons/10009.png"`,
  );
  const artwork = renderToStaticMarkup(
    <PokemonFrame name="ウォッシュロトム" form="rotomwash" use="artwork" />,
  );
  expect(artwork).toContain(
    `src="${imageRoot}/other/official-artwork/10009.png"`,
  );
  const missing = renderToStaticMarkup(
    <PokemonFrame name="フシギダネ" form="bulbasaur" />,
  );
  expect(missing).toContain("フシギダネ");
  expect(missing).toContain("◇");
  expect(missing).toContain("画像未提供");
  expect(missing).not.toContain("<img");
});

it("画像URLが変わると画像要素を差し替える", () => {
  const frame = PokemonFrame({ name: "ウォッシュロトム", form: "rotomwash" });
  const image = (frame.props.children as ReactElement[]).find(
    (child) => child.type === "img",
  ) as ReactElement<{ src: string }>;
  const changed = PokemonFrame({ name: "ガブリアス", form: "garchomp" });
  const changedImage = (changed.props.children as ReactElement[]).find(
    (child) => child.type === "img",
  ) as ReactElement<{ src: string }>;
  expect(image.key).toBe(
    `${imageRoot}/versions/generation-ix/champions/icons/10009.png`,
  );
  expect(changedImage.key).not.toBe(image.key);
});

it("個体カードは満タン・瀕死・不明のHPを表示し、画像欠損時も名前を残す", () => {
  const row = (
    currentHp: BattleState["pokemon"][number]["state"]["currentHp"],
    maxHp = 200,
  ) =>
    ({
      pokemonId: "00000000-0000-4000-8000-000000000001",
      maxHp,
      state: { currentHp },
    }) as BattleState["pokemon"][number];
  const exact = (value: number, full: boolean, fainted: boolean) =>
    row({ kind: "exact", value, full, fainted });
  const full = renderToStaticMarkup(
    <PokemonFrame
      name="フシギダネ"
      hp={exact(200, true, false)}
      hpLabel="自分の枠1の現在HP"
    />,
  );
  expect(full).toContain("フシギダネ");
  expect(full).toContain("HP: 200 / 200");
  expect(full).toContain('aria-label="自分の枠1の現在HP"');
  expect(full).toContain('value="200"');
  expect(full).toContain("画像未提供");

  const fainted = renderToStaticMarkup(
    <PokemonFrame name="フシギダネ" hp={exact(0, false, true)} hpLabel="枠" />,
  );
  expect(fainted).toContain("HP: 0 / 200");
  expect(fainted).toContain('value="0"');

  const unknown = renderToStaticMarkup(
    <PokemonFrame name="フシギダネ" hp={row(null)} hpLabel="枠" />,
  );
  expect(unknown).toContain("HP: 不明");
  expect(unknown).toContain("HPゲージ未確認");
});

it("フォルム未指定で外部画像を生成しない", () => {
  for (const name of [
    "",
    "未知のポケモン",
    "ウォッシュロトム",
    "メガガブリアス",
  ]) {
    const html = renderToStaticMarkup(<PokemonFrame name={name} />);
    expect(html).toContain(name || "未知のポケモン");
    expect(html).toContain("画像未提供");
    expect(html).not.toMatch(/<img|https?:|src=/);
  }
});

const id = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const versions = {
  rulesetId: "r",
  dataVersion: "v",
  engineVersion: "m02-v2",
  inferenceVersion: "m05",
  metaVersion: "meta-2026-12-06",
};
function inferenceResult(overrides: Record<string, unknown> = {}) {
  return inferenceResultSchema.parse({
    schemaVersion: 1,
    revision: 0,
    targetPokemonId: id(201),
    candidates: [
      {
        build: {
          schemaVersion: 1,
          revision: 0,
          id: id(101),
          speciesId: "garchomp",
          level: 50,
          stats: { hp: 215, atk: 182, def: 115, spa: 85, spd: 105, spe: 154 },
          natureId: "jolly",
          statPoints: { hp: 0, atk: 32, def: 0, spa: 0, spd: 0, spe: 32 },
          abilityId: "roughskin",
          itemId: "lifeorb",
          moves: ["earthquake"],
        },
        weight: 0.75,
        listed: true,
      },
    ],
    weightMeaning: "approximate",
    contradictions: [],
    observationIds: [],
    observationHash: "hash",
    search: {
      explored: 1,
      unexplored: 0,
      cutoffReason: null,
      generation: {
        kind: "finite-profiles",
        visited: 1,
        candidates: 1,
        complete: true,
      },
    },
    versions,
    calculatedAt: "2026-12-06T00:00:00.000Z",
    expiresAt: "2026-12-13T00:00:00.000Z",
    ...overrides,
  });
}
function opponent(
  itemId: BattleMember["revealed"]["itemId"] = null,
): BattleMember {
  return {
    id: id(202),
    speciesId: "garchomp",
    startBuild: null,
    selection: { status: "unknown", order: null },
    revealed: {
      schemaVersion: 1,
      revision: 0,
      pokemonId: id(202),
      moves: ["earthquake"],
      abilityId: "roughskin",
      itemId,
    },
  } as unknown as BattleMember;
}
const facts = {
  moves: [{ id: "earthquake", nameJa: "じしん" }],
  abilities: [{ id: "roughskin", nameJa: "さめはだ" }],
  items: [{ id: "lifeorb", nameJa: "いのちのたま" }],
};

it("右欄は推定候補と判明済みの情報を分け、欠損名を内部IDなしで表示する", () => {
  const baseCandidate = inferenceResult().candidates[0];
  if (!baseCandidate) throw new Error("Missing candidate");
  const result = inferenceResult({
    candidates: [
      baseCandidate,
      {
        build: {
          ...baseCandidate.build,
          id: id(102),
          speciesId: "missingspecies",
          natureId: "missingnature",
          abilityId: "missingability",
          itemId: "missingitem",
          moves: ["missingmove"],
        },
        weight: 0.25,
        listed: false,
      },
    ],
  });
  const html = renderToStaticMarkup(
    <OpponentInference
      inference={{ status: "ready", result }}
      opponent={opponent()}
      species={[{ id: "garchomp", nameJa: "ガブリアス" }]}
      facts={facts}
    />,
  );
  expect(html.indexOf(">推定候補<")).toBeLessThan(
    html.indexOf(">判明済みの情報<"),
  );
  expect(html).toContain("ガブリアス");
  expect(html).toContain("ようき");
  expect(html).toContain("さめはだ");
  expect(html).toContain("いのちのたま");
  expect(html).toContain("じしん");
  expect(html).toContain('class="battle-known-status">判明</span>・<span>なし');
  expect(html).toContain("未掲載");
  expect(html.match(/名称不明/g)?.length).toBeGreaterThanOrEqual(5);
  for (const internalId of [
    "missingspecies",
    "missingnature",
    "missingability",
    "missingitem",
    "missingmove",
  ])
    expect(html).not.toContain(internalId);
  expect(html).not.toContain("モック");
  expect(html).not.toContain("仮データ");
  const unknownItem = renderToStaticMarkup(
    <OpponentInference
      opponent={opponent({ kind: "unknown" })}
      species={[{ id: "garchomp", nameJa: "ガブリアス" }]}
      facts={facts}
    />,
  );
  expect(unknownItem).toContain('class="battle-unknown-status">未判明</span>');
});

it("近似スコアと環境確率を混同せず、未探索と矛盾を補完せずに警告する", () => {
  const baseCandidate = inferenceResult().candidates[0];
  if (!baseCandidate) throw new Error("Missing candidate");
  const unlisted = inferenceResult({
    candidates: [{ ...baseCandidate, weight: 0, listed: false }],
  });
  const unlistedHtml = renderToStaticMarkup(
    <OpponentInference inference={{ status: "ready", result: unlisted }} />,
  );
  expect(unlistedHtml).toContain("探索済み候補内の近似スコア: 0%");
  expect(unlistedHtml).toContain("環境確率: なし（未掲載）");

  const incomplete = inferenceResult({
    contradictions: ["矛盾する観測があります"],
    search: {
      explored: 2,
      unexplored: 3,
      cutoffReason: "visit-limit",
      generation: {
        kind: "finite-profiles",
        visited: 2,
        candidates: 5,
        complete: false,
      },
    },
    versions: { ...versions, metaVersion: null },
  });
  const html = renderToStaticMarkup(
    <OpponentInference inference={{ status: "ready", result: incomplete }} />,
  );
  for (const text of [
    "環境参照なし",
    "未探索 3 件",
    "探索打切り",
    "候補生成未完了",
    "補完していません",
  ])
    expect(html).toContain(text);
  expect(html).toContain('role="alert"');
  expect(html).toContain("矛盾する観測があります");

  const empty = inferenceResult({ candidates: [] });
  const emptyHtml = renderToStaticMarkup(
    <OpponentInference inference={{ status: "ready", result: empty }} />,
  );
  expect(emptyHtml).toContain("推定候補なし");
  expect(emptyHtml).not.toContain("0%");
});

it("観測ごとの適用根拠と未検証状態を表示し、旧形式・空配列・未対応候補を区別する", () => {
  const candidate = inferenceResult().candidates[0];
  if (!candidate) throw new Error("Missing candidate");
  const evidence = [
    {
      candidateId: candidate.build.id,
      observationId: id(201),
      eventId: id(202),
      likelihood: null,
      applied: false,
      reason: "unverified-observation",
    },
    {
      candidateId: candidate.build.id,
      observationId: id(203),
      eventId: id(204),
      likelihood: 0.6,
      applied: true,
      reason: "damage-distribution",
    },
  ];
  const html = renderToStaticMarkup(
    <OpponentInference
      inference={{ status: "ready", result: inferenceResult({ evidence }) }}
    />,
  );
  expect(html).toContain("観測ごとの適用根拠・未検証状態");
  expect(html).toContain(
    `候補 ${candidate.build.id} / イベント ${id(202)}: 不適用、観測が未検証`,
  );
  expect(html).toContain(
    `候補 ${candidate.build.id} / イベント ${id(204)}: 適用、ダメージ乱数分布（尤度 0.6）`,
  );
  expect(html).not.toContain("unverified-observation");

  const legacy = renderToStaticMarkup(
    <OpponentInference
      inference={{ status: "ready", result: inferenceResult() }}
    />,
  );
  expect(legacy).toContain("この旧形式の結果には根拠が保存されていません。");
  expect(legacy).not.toContain("評価された観測はありません。");

  const empty = renderToStaticMarkup(
    <OpponentInference
      inference={{ status: "ready", result: inferenceResult({ evidence: [] }) }}
    />,
  );
  expect(empty).toContain("評価された観測はありません。");

  const unsupported = inferenceResult({
    targetPokemonId: id(999),
    candidates: [
      {
        ...candidate,
        build: { ...candidate.build, id: id(103), speciesId: "rotomwash" },
      },
    ],
    evidence: [
      {
        candidateId: id(103),
        observationId: null,
        eventId: id(202),
        likelihood: null,
        applied: false,
        reason: "unsupported-reason",
      },
    ],
  });
  const unsupportedHtml = renderToStaticMarkup(
    <OpponentInference
      inference={{ status: "ready", result: unsupported }}
      opponent={opponent()}
      species={[
        { id: "garchomp", nameJa: "ガブリアス" },
        { id: "rotomwash", nameJa: "ウォッシュロトム" },
      ]}
    />,
  );
  expect(unsupportedHtml).toContain("ウォッシュロトム");
  expect(unsupportedHtml).toContain("未対応の根拠: unsupported-reason");

  const prototypeReason = inferenceResult({
    evidence: [
      {
        candidateId: candidate.build.id,
        observationId: null,
        eventId: id(205),
        likelihood: null,
        applied: false,
        reason: "__proto__",
      },
    ],
  });
  const prototypeHtml = renderToStaticMarkup(
    <OpponentInference
      inference={{ status: "ready", result: prototypeReason }}
    />,
  );
  expect(prototypeHtml).toContain("未対応の根拠: __proto__");
});

it("同じ種族の複数候補でも候補IDで根拠を照合し、候補外の根拠も保持する", () => {
  const candidate = inferenceResult().candidates[0];
  if (!candidate) throw new Error("Missing candidate");
  const second = {
    ...candidate,
    build: {
      ...candidate.build,
      id: id(102),
      natureId: "adamant",
      moves: ["outrage"],
    },
    weight: 0.25,
  };
  const result = inferenceResult({
    candidates: [candidate, second],
    evidence: [
      {
        candidateId: candidate.build.id,
        observationId: id(201),
        eventId: id(202),
        likelihood: 0.6,
        applied: true,
        reason: "damage-distribution",
      },
      {
        candidateId: second.build.id,
        observationId: id(201),
        eventId: id(203),
        likelihood: 0.4,
        applied: true,
        reason: "damage-distribution",
      },
      {
        candidateId: id(103),
        observationId: id(201),
        eventId: id(204),
        likelihood: null,
        applied: false,
        reason: "unverified-observation",
      },
    ],
  });
  const html = renderToStaticMarkup(
    <OpponentInference inference={{ status: "ready", result }} />,
  );
  expect(html).toContain(`<p>候補 ${candidate.build.id}</p>`);
  expect(html).toContain(`<p>候補 ${second.build.id}</p>`);
  expect(html).toContain(`候補 ${candidate.build.id} / イベント ${id(202)}`);
  expect(html).toContain(`候補 ${second.build.id} / イベント ${id(203)}`);
  expect(html).toContain(`候補 ${id(103)} / イベント ${id(204)}`);
});

it("読み込み中・結果なし・取得不可を表示し、失敗時に再確認できる", () => {
  const states: OpponentInferenceState[] = [
    { status: "loading", result: null },
    { status: "ready", result: null },
    { status: "unavailable", result: null },
  ];
  const html = states.map((inference) =>
    renderToStaticMarkup(
      <OpponentInference inference={inference} onRetry={() => {}} />,
    ),
  );
  expect(html[0]).toContain("読み込み中");
  expect(html[1]).toContain("推定結果なし");
  expect(html[1]).toContain("現在の対戦に表示できる推定結果はありません");
  expect(html[1]).not.toContain("保存済み推定はありません");
  expect(html[2]).toContain("未保存、期限切れ、または取得できませんでした");
  expect(html[2]).toContain("再確認");
});
