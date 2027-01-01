import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, expect, it, vi } from "vitest";
import {
  activateBattle,
  type BattleState,
  finishBattle,
  prepareBattle,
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
  type Context,
  type InferenceResult,
  individualSchema,
  inferenceResultSchema,
  observationSchema,
  partySchema,
  showdownIdSchema,
  type TemporaryEnvelope,
  temporaryEnvelopeSchema,
  uuidSchema,
} from "../../../packages/domain/src/index";
import type { SyncSession } from "../../../packages/sync/src/session.mjs";
import build from "../../../tests/fixtures/domain/build-v1.json";
import catalogFixture from "../../../tests/fixtures/m04-catalog.json";
import { BattleCalculation, type BattleCatalog } from "./BattleCalculation";
import { BattleColumns } from "./BattleColumns";
import { BattleDamageDisplay } from "./BattleDamageDisplay";
import {
  BattlefieldPreview,
  OpponentInference,
  type OpponentInferenceState,
  PokemonFrame,
} from "./BattlePresentation";
import {
  BattleEditorView,
  type BattleSelectionPolicy,
  BattleStateFields,
  BattleSummary,
  BattleWorkspace,
  battlePreparationStep,
} from "./BattleWorkspace";
import { battleCalculations, opponentBaseline } from "./battleCalculationModel";
import { openBattleLocal } from "./battleLocal";
import { prepareInitialBattle } from "./battlePreparation";
import { CatalogChoice } from "./CatalogChoice";
import { createDemoBattleStore } from "./demo/battles";
import { createDemoBattleCatalog } from "./demo/catalog";
import { demoBattleSelectionPolicy } from "./demo/selection";

const hooks = vi.hoisted(() => ({
  values: [] as unknown[],
  cursor: 0,
  effects: [] as (() => void)[],
  dependencies: [] as unknown[],
}));
const matchupWorker = vi.hoisted(() => ({ start: vi.fn() }));
vi.mock("./battleLocal", () => ({
  openBattleLocal: vi.fn(async () => ({ close: vi.fn() })),
}));
vi.mock("../../../packages/battle-engine/src/worker-browser", () => ({
  startMatchupWorker: matchupWorker.start,
}));
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useId: () => "state-test",
  useEffect: (effect: () => void, dependencies?: unknown) => {
    hooks.effects.push(effect);
    hooks.dependencies.push(dependencies);
  },
  useRef: (initial: unknown) => {
    const index = hooks.cursor++;
    if (!(index in hooks.values)) hooks.values[index] = { current: initial };
    return hooks.values[index];
  },
  useState: (initial: unknown) => {
    const index = hooks.cursor++;
    if (!(index in hooks.values)) hooks.values[index] = initial;
    return [
      hooks.values[index],
      (value: unknown) => {
        hooks.values[index] =
          typeof value === "function"
            ? (value as (current: unknown) => unknown)(hooks.values[index])
            : value;
      },
    ];
  },
}));
type Node = ReactElement<{
  children?: unknown;
  className?: string;
  label?: string;
  onClick?: () => void;
  onChange?: (event: { target: { value: string } }) => void;
  onToggle?: (event: { currentTarget: { open: boolean } }) => void;
  value?: unknown;
  disabled?: boolean;
  hidden?: boolean;
  open?: boolean;
  form?: string;
  name?: string;
  selectionPolicy?: BattleSelectionPolicy;
  hp?: BattleState["pokemon"][number];
  editor?: BattleEditor;
  dispatch?: (action: (editor: BattleEditor) => BattleEditor) => void;
  "aria-label"?: string;
  "aria-live"?: string;
  role?: string;
  style?: { display: string; gridTemplateColumns: string; gap: string };
  "data-step"?: string;
}>;
function renderWorkspace(
  session = {} as SyncSession,
  localBattle?: Parameters<typeof BattleWorkspace>[0]["localBattle"],
  initialBattle?: Parameters<typeof BattleWorkspace>[0]["initialBattle"],
  selectionPolicy?: BattleSelectionPolicy,
  onBattleOpened?: (id: string) => void,
  inference?: OpponentInferenceState,
  onInferenceRetry?: () => void,
  onNextBattle?: Parameters<typeof BattleWorkspace>[0]["onNextBattle"],
) {
  hooks.cursor = 0;
  return BattleWorkspace({
    session,
    owner: "owner",
    onEditing: vi.fn(),
    onBattleState: vi.fn(),
    ...(localBattle && { localBattle }),
    ...(initialBattle && { initialBattle }),
    ...(selectionPolicy && { selectionPolicy }),
    ...(onBattleOpened && { onBattleOpened }),
    ...(inference && { inference }),
    ...(onInferenceRetry && { onInferenceRetry }),
    ...(onNextBattle && { onNextBattle }),
  });
}

function elements(input: unknown): Node[] {
  if (Array.isArray(input)) return input.flatMap(elements);
  if (input && typeof input === "object" && "props" in input) {
    const element = input as Node;
    return [element, ...elements(element.props.children)];
  }
  return [];
}
function button(tree: unknown, label: string) {
  const result = elements(tree).find(
    (e) => e.type === "button" && text(e.props.children) === label,
  );
  if (!result) throw new Error(`Missing button: ${label}`);
  return result;
}
function field(tree: unknown, label: string) {
  const parent = elements(tree).find(
    (e) =>
      e.type === "label" &&
      Array.isArray(e.props.children) &&
      e.props.children[0] === label,
  );
  const input = elements(parent?.props.children).find(
    (e) =>
      e.type === "input" ||
      e.type === "select" ||
      e.type === "textarea" ||
      (typeof e.type === "function" && e.type.name === "StateInput"),
  );
  if (!input) throw new Error(`Missing field: ${label}`);
  return input;
}
function fieldsByLabelAll(tree: unknown, label: string) {
  return elements(tree)
    .filter(
      (e) =>
        e.type === "label" &&
        Array.isArray(e.props.children) &&
        e.props.children[0] === label,
    )
    .map((parent) =>
      elements(parent.props.children).find(
        (e) =>
          e.type === "input" ||
          e.type === "select" ||
          e.type === "textarea" ||
          (typeof e.type === "function" && e.type.name === "StateInput"),
      ),
    )
    .filter((e): e is Node => !!e);
}
function openFieldset(tree: unknown) {
  const result = elements(tree).find(
    (e) =>
      e.type === "fieldset" &&
      elements(e).some((child) => child.props.children === "対戦を開く"),
  );
  if (!result) throw new Error("Missing open fieldset");
  return result;
}
function text(input: unknown): string {
  if (Array.isArray(input)) return input.map(text).join("");
  if (typeof input === "string" || typeof input === "number")
    return String(input);
  if (input && typeof input === "object" && "props" in input)
    return text((input as Node).props.children);
  return "";
}
function damageRows(tree: unknown) {
  const table = elements(tree).find((element) => element.type === "table");
  if (!table) throw new Error("Missing damage table");
  return elements(table)
    .filter((element) => element.type === "tr")
    .slice(1)
    .map((row) =>
      elements(row.props.children)
        .filter((cell) => cell.type === "td")
        .map((cell) => text(cell.props.children)),
    );
}
function alertText(tree: unknown) {
  return elements(tree)
    .filter((element) => element.props.role === "alert")
    .map(text)
    .join();
}
function preparationGuide(tree: unknown) {
  return elements(tree).find(
    (element) =>
      element.type === "section" &&
      element.props["aria-label"] === "対戦準備の状態",
  );
}
function expectPreparation(
  tree: unknown,
  step: string,
  heading: string,
  next: string,
) {
  const guide = preparationGuide(tree);
  if (!guide) throw new Error("Missing preparation guide");
  expect(guide.props["data-step"]).toBe(step);
  expect(guide.props["aria-live"]).toBe("polite");
  const descendants = elements(guide);
  expect(
    descendants.find((element) => element.type === "h3")?.props.children,
  ).toBe(heading);
  expect(
    descendants.filter((element) => element.type === "p").map(text),
  ).toContain(`次の操作: ${next}`);
}
function editor(tree: unknown) {
  const view = elements(tree).find(
    (element) => element.type === BattleEditorView,
  );
  if (!view?.props.editor) throw new Error("Missing battle editor");
  return view.props.editor;
}
function renderedEditor(tree: unknown) {
  const view = elements(tree).find(
    (element) => element.type === BattleEditorView,
  );
  if (!view) throw new Error("Missing battle editor");
  const values = hooks.values;
  const cursor = hooks.cursor;
  const effects = hooks.effects;
  hooks.values = [];
  hooks.cursor = 0;
  hooks.effects = [];
  try {
    return BattleEditorView(
      view.props as Parameters<typeof BattleEditorView>[0],
    );
  } finally {
    hooks.values = values;
    hooks.cursor = cursor;
    hooks.effects = effects;
  }
}
type InferencePanelProps = NonNullable<Parameters<typeof OpponentInference>[0]>;
function inferenceElement(tree: unknown): InferencePanelProps {
  const view = renderedEditor(tree);
  const panel = elements(view).find(
    (element) => element.type === OpponentInference,
  );
  if (!panel) throw new Error("Missing inference panel");
  return panel.props as InferencePanelProps;
}
function runInferenceEffect() {
  const effect = hooks.effects[4];
  if (!effect) throw new Error("Missing inference effect");
  const cleanup = (effect as unknown as () => (() => void) | undefined)();
  return cleanup ?? (() => {});
}
function inferenceHtml(tree: unknown) {
  return renderToStaticMarkup(OpponentInference(inferenceElement(tree)));
}
function inferenceState(tree: unknown): OpponentInferenceState | undefined {
  return inferenceElement(tree).inference;
}
function slotLabels(tree: unknown) {
  return elements(tree)
    .filter((element) => element.type === "legend")
    .map((element) => text(element.props.children))
    .filter((label) => /^枠[1-6]$/.test(label));
}
function editorKey(tree: unknown) {
  return elements(tree).find((element) => element.type === BattleEditorView)
    ?.key;
}
const id = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
function initial(speciesId = build.speciesId) {
  const individual = individualSchema.parse({
    schemaVersion: 1,
    revision: 0,
    id: build.id,
    kind: "individual",
    build: { ...build, speciesId },
    boxId: null,
    memo: "",
  });
  const versions = {
    rulesetId: "r",
    dataVersion: "v",
    engineVersion: "m02-v2",
  };
  const party = partySchema.parse({
    schemaVersion: 1,
    revision: 0,
    kind: "party",
    id: id(20),
    name: "構築",
    ...versions,
    slots: [individual.id, null, null, null, null, null],
  });
  return createBattleEditor(
    setOpponent(
      prepareBattle(
        party,
        [individual],
        versions,
        () => ({ status: "legal", reasons: [] }),
        {
          id: id(21),
          startedAt: "2026-12-06T00:00:00.000Z",
          nextPokemonId: () => id(22),
        },
      ),
      0,
      speciesId,
      id(23),
    ),
  );
}
function startable(editor: BattleEditor, level = 50): BattleEditor {
  const battle = structuredClone(editor.battle);
  for (const member of battle.own) {
    if (!member?.startBuild) continue;
    member.startBuild = {
      ...member.startBuild,
      abilityId: showdownIdSchema.parse("pressure"),
      level,
      statPoints: { hp: 0, atk: 0, def: 0, spa: 0, spd: 0, spe: 0 },
    };
  }
  return createBattleEditor(battle);
}
function activeSavedBattle(version: string, battleId: number) {
  const prepared = initial();
  const editor = createBattleEditor({
    ...activateBattle(prepared.battle),
    id: id(battleId),
    versions: { ...prepared.battle.versions, dataVersion: version },
  });
  return { id: editor.battle.id, sequence: 3, editor };
}
const inferenceNow = Date.now();
function inferenceResultFor(
  version: string,
  speciesId = "synthetic",
  targetPokemonId = id(23),
  expiresAt = new Date(inferenceNow + 60_000).toISOString(),
  weight = 0.5,
) {
  return inferenceResultSchema.parse({
    schemaVersion: 1,
    revision: 0,
    targetPokemonId,
    candidates: [
      {
        build: { ...build, speciesId },
        weight,
        listed: true,
      },
    ],
    weightMeaning: "approximate",
    contradictions: [],
    observationIds: [],
    observationHash: "hash",
    search: { explored: 1, unexplored: 0, cutoffReason: null },
    versions: {
      rulesetId: "r",
      dataVersion: version,
      engineVersion: "m02-v2",
      inferenceVersion: "m05",
      metaVersion: null,
    },
    calculatedAt: new Date(inferenceNow - 1000).toISOString(),
    expiresAt,
  });
}
function inferenceEnvelope(
  battleId: string,
  result: InferenceResult,
  viaObservation = false,
): TemporaryEnvelope {
  const lifecycle = {
    schemaVersion: 1 as const,
    battleId,
    ownerId: "owner",
    revision: 0,
    lastAcceptedEditAt: inferenceNow,
    finishedAt: null,
    deletedAt: null,
  };
  if (!viaObservation)
    return temporaryEnvelopeSchema.parse({ ...lifecycle, payload: result });
  const state = {
    currentHp: null,
    ranks: { atk: 0, def: 0, spa: 0, spd: 0, spe: 0, accuracy: 0, evasion: 0 },
    status: "healthy",
    abilityId: null,
    itemId: null,
  };
  const screens = { reflect: false, lightScreen: false, auroraVeil: false };
  const observation = observationSchema.parse({
    schemaVersion: 1,
    revision: 0,
    id: id(90),
    battleId,
    targetPokemonId: result.targetPokemonId,
    eventId: id(91),
    type: "speed",
    payload: null,
    actionOrder: {
      order: "before",
      samePriority: null,
      trickRoom: null,
      attackerTailwind: null,
      defenderTailwind: null,
    },
    context: {
      versions: {
        rulesetId: result.versions.rulesetId,
        dataVersion: result.versions.dataVersion,
        engineVersion: result.versions.engineVersion,
      },
      attacker: build,
      defender: build,
      attackerState: state,
      defenderState: state,
      moveId: showdownIdSchema.parse("tackle"),
      weather: null,
      terrain: null,
      attackerScreens: screens,
      defenderScreens: screens,
      critical: false,
    },
    reliability: "unverified",
    enabled: true,
    expiresAt: result.expiresAt,
  });
  const saved = inferenceResultSchema.parse({
    ...result,
    observationIds: [observation.id],
  });
  return temporaryEnvelopeSchema.parse({
    ...lifecycle,
    payload: {
      ...observation,
      savedInference: {
        source: JSON.stringify(observation),
        revealedInfo: {
          schemaVersion: 1,
          revision: 0,
          pokemonId: result.targetPokemonId,
          moves: [],
          abilityId: null,
          itemId: null,
        },
        result: saved,
      },
    },
  });
}
function twoOwnMembers() {
  const versions = {
    rulesetId: "r",
    dataVersion: "v",
    engineVersion: "m02-v2",
  };
  const first = individualSchema.parse({
    schemaVersion: 1,
    revision: 0,
    id: build.id,
    kind: "individual",
    build,
    boxId: null,
    memo: "",
  });
  const second = individualSchema.parse({
    schemaVersion: 1,
    revision: 0,
    id: id(31),
    kind: "individual",
    build: { ...build, id: id(31), speciesId: "garchomp" },
    boxId: null,
    memo: "",
  });
  const party = partySchema.parse({
    schemaVersion: 1,
    revision: 0,
    kind: "party",
    id: id(20),
    name: "構築",
    ...versions,
    slots: [first.id, second.id, null, null, null, null],
  });
  const ownIds = [id(22), id(40)];
  let next = 0;
  return createBattleEditor(
    activateBattle(
      prepareBattle(
        party,
        [first, second],
        versions,
        () => ({ status: "legal", reasons: [] }),
        {
          id: id(21),
          startedAt: "2026-12-06T00:00:00.000Z",
          nextPokemonId: () => ownIds[next++] as ReturnType<typeof id>,
        },
      ),
    ),
  );
}
function twoSideMembers() {
  const editor = twoOwnMembers();
  for (const [index, speciesId] of (
    ["ownalpha", "ownbeta"] as const
  ).entries()) {
    const member = editor.battle.own[index];
    if (!member?.startBuild) throw new Error("Missing own member");
    member.speciesId = showdownIdSchema.parse(speciesId);
    member.startBuild = {
      ...member.startBuild,
      speciesId: member.speciesId,
      abilityId: showdownIdSchema.parse("pressure"),
      moves: [showdownIdSchema.parse(index === 0 ? "tackle" : "bodyslam")],
    };
  }
  let battle = setOpponent(editor.battle, 0, "oppalpha", id(41));
  battle = setOpponent(battle, 1, "oppbeta", id(42));
  for (const [slot, move] of [
    [0, "tackle"],
    [1, "bodyslam"],
  ] as const) {
    const member = battle.opponent[slot];
    if (!member) throw new Error("Missing opponent");
    battle = revealBattleInfo(battle, {
      ...member.revealed,
      moves: [showdownIdSchema.parse(move)],
    });
  }
  const latest = structuredClone(battle.latest);
  if (!latest) throw new Error("Missing latest state");
  latest.activeSlots = {
    own: [uuidSchema.parse(id(22))],
    opponent: [uuidSchema.parse(id(41))],
  };
  const hp = new Map([
    [id(22), 101],
    [id(40), 102],
    [id(41), 103],
    [id(42), 104],
  ]);
  for (const row of latest.pokemon) {
    const value = hp.get(row.pokemonId);
    if (value === undefined) throw new Error("Missing HP");
    row.maxHp = 155;
    row.state.currentHp = {
      kind: "exact",
      value,
      full: false,
      fainted: false,
    };
  }
  battle = setLatestState(battle, latest);
  return createBattleEditor(battle);
}
function targetCatalog(): BattleCatalog {
  const seed = catalogFixture.master.species[0];
  if (!seed) throw new Error("Missing catalog seed");
  const species = [
    ["ownalpha", "自分甲"],
    ["ownbeta", "自分乙"],
    ["oppalpha", "相手甲"],
    ["oppbeta", "相手乙"],
  ].map(([id, nameJa]) => ({ ...seed, id, nameJa }));
  return {
    ...catalogFixture.master,
    dataVersion: "v",
    species,
    rulesets: catalogFixture.master.rulesets.map((ruleset) => ({
      ...ruleset,
      id: "r",
      species: species.map((entry) => entry.id),
    })),
  } as unknown as BattleCatalog;
}
function targetUi(tree: unknown) {
  const preview = elements(tree).find((e) => e.type === BattlefieldPreview);
  const calculation = elements(tree).find((e) => e.type === BattleCalculation);
  if (!preview || !calculation) throw new Error("Missing calculation UI");
  return {
    preview: preview.props as unknown as Parameters<
      typeof BattlefieldPreview
    >[0],
    calculation: calculation.props as unknown as Parameters<
      typeof BattleCalculation
    >[0],
  };
}
function previewFrames(tree: unknown) {
  return elements(BattlefieldPreview(targetUi(tree).preview)).filter(
    (e) => e.type === PokemonFrame,
  );
}
function clickTarget(tree: unknown, label: string) {
  button(
    BattleCalculation(targetUi(tree).calculation),
    label,
  ).props.onClick?.();
}
function loadedMaster(editor: BattleEditor): BattleCatalog {
  return {
    dataVersion: editor.battle.versions.dataVersion,
    species: [],
    moves: [],
    abilities: [],
    items: [],
    types: [],
    rulesets: [],
  };
}
function calculationCatalog(withNames = true): BattleCatalog {
  return {
    dataVersion: "v",
    species: [
      {
        id: build.speciesId,
        ...(withNames ? { nameJa: "試験個体" } : {}),
        baseStats: {
          hp: 100,
          atk: 100,
          def: 100,
          spa: 100,
          spd: 100,
          spe: 100,
        },
        abilities: ["pressure"],
        learnset: ["synthetic"],
        types: ["normal"],
      },
    ],
    moves: [
      {
        id: "synthetic",
        ...(withNames ? { nameJa: "試験技" } : {}),
        type: "normal",
        category: "physical",
        basePower: 50,
        accuracy: 100,
        critRatio: 1,
      },
    ],
    abilities: [],
    items: [],
    types: [],
    rulesets: [
      {
        id: "r",
        verified: true,
        unsupported: [],
        species: [build.speciesId],
        items: [],
        minLevel: 50,
        maxLevel: 50,
        maxMoves: 4,
        maxPoints: 66,
        bannedCombinations: [],
      },
    ],
  };
}
function calculationView(
  editor: BattleEditor,
  master: BattleCatalog,
  targetLabels?: readonly [string, string],
) {
  let currentMaster = master;
  let targets = { own: "", opponent: "" };
  const renderBattle = () => {
    hooks.cursor = 0;
    return BattleCalculation({
      editor,
      master: currentMaster,
      targets,
      change: (next) => {
        targets = next;
      },
    });
  };
  const buttons = (tree: unknown) =>
    elements(tree).filter((element) => element.type === "button");
  buttons(renderBattle())[0]?.props.onClick?.();
  buttons(renderBattle())[1]?.props.onClick?.();
  for (const label of targetLabels ?? [])
    button(renderBattle(), label).props.onClick?.();
  const renderComparison = () => {
    const comparison = elements(renderBattle()).find(
      (element) => typeof element.type === "function",
    ) as Node;
    hooks.cursor = 1;
    return (comparison.type as (props: typeof comparison.props) => unknown)(
      comparison.props,
    );
  };
  const actualResults = (tree: unknown) => {
    return resultElement(tree, "実際の状態で計算");
  };
  const virtualResults = (tree: unknown) => {
    return resultElement(tree, "仮想の状態で計算");
  };
  const resultElement = (tree: unknown, title: string) => {
    const element = elements(tree).find(
      (candidate) => (candidate.props as { title?: string }).title === title,
    );
    if (!element) throw new Error(`Missing results: ${title}`);
    return element;
  };
  const renderResults = (element: Node) => {
    hooks.cursor = 3;
    const tree = (element.type as (props: typeof element.props) => unknown)(
      element.props,
    );
    return (tree as Node).type === BattleDamageDisplay
      ? BattleDamageDisplay(
          (tree as Node).props as Parameters<typeof BattleDamageDisplay>[0],
        )
      : tree;
  };
  const setMaster = (next: BattleCatalog) => {
    currentMaster = next;
  };
  return {
    renderBattle,
    renderComparison,
    actualResults,
    virtualResults,
    renderResults,
    setMaster,
  };
}
function calculationResult(
  editor: BattleEditor,
  result: "unsupported" | readonly [number, number] = [120, 340],
  verified = true,
) {
  if (result === "unsupported")
    return {
      status: "unsupported" as const,
      versions: editor.battle.versions,
      reason: "internal-unsupported-id",
    };
  const [minimum, maximum] = result;
  return {
    status: "success" as const,
    versions: editor.battle.versions,
    verified,
    distribution: {
      condition: "unconditional" as const,
      outcomes: [
        { damage: minimum, probability: 0.5 },
        { damage: maximum, probability: 0.5 },
      ],
    },
  };
}
function calculationRange(context: Context): readonly [number, number] {
  const key = `${context.attacker.speciesId}>${context.defender.speciesId}:${context.moveId}`;
  switch (key) {
    case "ownalpha>oppalpha:tackle":
      return [120, 340];
    case "oppalpha>ownalpha:tackle":
      return [12, 34];
    case "ownbeta>oppalpha:bodyslam":
      return [560, 780];
    case "oppalpha>ownbeta:tackle":
    case "oppalpha>ownalpha:bodyslam":
      return [56, 78];
    default:
      throw new Error(`Unexpected calculation context: ${key}`);
  }
}
function mockWorkerResults(
  result: (request: unknown) => ReturnType<typeof calculationResult>,
  batches?: unknown[][],
) {
  matchupWorker.start.mockImplementation(() => ({
    run: async (requests: readonly unknown[]) => {
      batches?.push([...requests]);
      return {
        status: "completed" as const,
        results: requests.map((request) => result(request)),
        total: requests.length,
      };
    },
    cancel: vi.fn(),
    dispose: vi.fn(),
  }));
}
beforeEach(() => {
  const rows = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => rows.get(key) ?? null,
    setItem: (key: string, value: string) => rows.set(key, value),
    removeItem: (key: string) => rows.delete(key),
  });
  hooks.effects = [];
  hooks.dependencies = [];
  hooks.values = [];
  hooks.cursor = 0;
  matchupWorker.start.mockReset();
});

it("対戦準備の状態を判定する", () => {
  const editor = initial();
  const empty = createBattleEditor(setOpponent(editor.battle, 0, null, id(24)));
  const own = editor.battle.own[0];
  if (!own) throw new Error("Missing own member");
  const ownSelected = createBattleEditor(
    setSelection(empty.battle, "own", own.id, {
      status: "selected",
      order: 1,
    }),
  );
  const active = createBattleEditor(activateBattle(editor.battle));
  const finished = createBattleEditor(
    finishBattle(active.battle, {
      outcome: "unknown",
      reason: "",
      tags: [],
      memo: "",
      finishedAt: "2026-12-06T01:05:00.000Z",
    }),
  );
  const table = [
    [null, "build-unselected"],
    [undefined, "build-unselected"],
    [empty, "opponent-empty"],
    [ownSelected, "selection"],
    [editor, "selection"],
    [active, null],
    [finished, null],
  ] as const;
  for (const [target, expected] of table)
    expect(battlePreparationStep(target)).toBe(expected);
});

it("準備状態の見出しと次の操作を表示し、保存した入力の内容を保つ", () => {
  const filledEditor = initial();
  const emptyEditor = createBattleEditor(
    setOpponent(filledEditor.battle, 0, null, id(24)),
  );
  const emptySaved = {
    id: emptyEditor.battle.id,
    sequence: 1,
    editor: emptyEditor,
  };
  const filledSaved = {
    id: filledEditor.battle.id,
    sequence: 1,
    editor: filledEditor,
  };
  const emptyBefore = structuredClone(emptyEditor);
  const filledBefore = structuredClone(filledEditor);
  const render = () => renderWorkspace();
  const nextBuild = "構築または保存対戦を選び、「開く」を押します。";
  const nextOpponent =
    "「相手の6枠」に、ゲームで確認できたポケモンを入力します。";
  const nextSelection =
    "相手の入力と自分の選出・選出順を確認してから「対戦開始」を押します。";

  expect(preparationGuide(render())).toBeUndefined();
  hooks.values[0] = { close: vi.fn() };
  expectPreparation(render(), "build-unselected", "構築未選択", nextBuild);
  hooks.values[8] = loadedMaster(emptyEditor);
  hooks.values[1] = emptySaved;
  const empty = render();
  expectPreparation(empty, "opponent-empty", "相手未入力", nextOpponent);
  expect(editor(empty)).toEqual(emptyBefore);
  expect(emptyEditor).toEqual(emptyBefore);

  hooks.values[1] = filledSaved;
  const filled = render();
  expectPreparation(filled, "selection", "選出途中", nextSelection);
  expect(editor(filled)).toEqual(filledBefore);
  expect(editor(filled).battle.opponent[0]?.speciesId).toBe(build.speciesId);
  expect(filledEditor).toEqual(filledBefore);

  hooks.values[1] = null;
  expectPreparation(render(), "build-unselected", "構築未選択", nextBuild);
  hooks.values[1] = filledSaved;
  const restored = render();
  expectPreparation(restored, "selection", "選出途中", nextSelection);
  expect(editor(restored)).toEqual(filledBefore);
  expect(editor(restored).battle.opponent[0]?.speciesId).toBe(build.speciesId);
  expect(filledEditor).toEqual(filledBefore);

  hooks.values[1] = { ...filledSaved, recoveredAs: id(99) };
  expect(preparationGuide(render())).toBeUndefined();
});

it("端末保存の初期化中・失敗時は準備案内を表示せず、成功後に構築未選択を表示する", async () => {
  vi.mocked(openBattleLocal).mockRejectedValueOnce(new Error("denied"));
  const render = () => renderWorkspace();
  const nextBuild = "構築または保存対戦を選び、「開く」を押します。";

  expect(preparationGuide(render())).toBeUndefined();
  hooks.effects[0]?.();
  await vi.waitFor(() =>
    expect(hooks.values[10]).toMatchObject({
      text: "端末保存を開けません。対戦操作は開始していません。",
    }),
  );
  expect(preparationGuide(render())).toBeUndefined();

  hooks.effects[0]?.();
  await vi.waitFor(() => expect(hooks.values[0]).not.toBeNull());
  expectPreparation(render(), "build-unselected", "構築未選択", nextBuild);
});

it("選出中の計算を開閉しても入力を保ち、明示開始1回で相手枠と選出順を引き継ぐ", () => {
  let editor = initial();
  const own = editor.battle.own[0];
  const opponent = editor.battle.opponent[0];
  if (!own || !opponent) throw new Error("Missing members");
  const master = calculationCatalog();
  editor = startable(editor);
  editor = createBattleEditor(
    setSelection(
      setSelection(editor.battle, "own", own.id, {
        status: "selected",
        order: 1,
      }),
      "opponent",
      opponent.id,
      { status: "selected", order: 1 },
    ),
  );
  const before = structuredClone(editor);
  const change = vi.fn((next: BattleEditor) => {
    editor = next;
  });
  const markup = () => {
    hooks.cursor = 0;
    return renderToStaticMarkup(
      <BattleEditorView
        editor={editor}
        change={change}
        species={[{ id: build.speciesId, nameJa: "試験甲" }]}
        master={master}
      />,
    );
  };
  function render() {
    hooks.cursor = 0;
    return BattleEditorView({
      editor,
      change,
      species: [{ id: build.speciesId, nameJa: "試験甲" }],
      master,
    });
  }
  expect(render().props["data-phase"]).toBe("preparing");
  const initialMarkup = markup();
  expect(initialMarkup).toContain("対戦状況: 選出中");
  expect(initialMarkup).not.toContain("対戦状況: preparing");
  expect(initialMarkup).toContain("先発: 試験甲");
  expect(initialMarkup.match(/選出順: 1\. 試験甲/g)).toHaveLength(2);
  expect(initialMarkup).toContain(
    '<summary aria-controls="state-test-center state-test-virtual">',
  );
  const details = () =>
    elements(render()).find((element) => element.type === "details");
  const center = () =>
    elements(render()).find(
      (element) => element.props.className === "battle-center",
    );
  const virtual = () =>
    elements(render()).find(
      (element) => element.props.className === "battle-virtual",
    );
  expect(details()?.props.open).toBe(false);
  expect(center()?.props.hidden).toBe(true);
  expect(virtual()?.props.hidden).toBe(true);
  details()?.props.onToggle?.({ currentTarget: { open: true } });
  expect(details()?.props.open).toBe(true);
  expect(center()?.props.hidden).toBe(false);
  expect(virtual()?.props.hidden).toBe(false);
  details()?.props.onToggle?.({ currentTarget: { open: false } });
  expect(details()?.props.open).toBe(false);
  expect(center()?.props.hidden).toBe(true);
  expect(virtual()?.props.hidden).toBe(true);
  expect(editor).toEqual(before);
  expect(change).not.toHaveBeenCalled();
  button(render(), "対戦開始").props.onClick?.();
  expect(change).toHaveBeenCalledTimes(1);
  expect(editor.battle.status).toBe("active");
  expect(editor.battle.opponent).toEqual(before.battle.opponent);
  expect(editor.battle.own).toEqual(before.battle.own);
  expect(editor.battle).toEqual(activateBattle(before.battle));
  expect(render().props["data-phase"]).toBe("active");
  expect(virtual()?.props.hidden).toBe(false);
  expect(markup()).toContain("対戦状況: 対戦中");
  expect(markup()).not.toContain("対戦状況: active");
  expect(center()?.props.hidden).toBe(false);
  button(render(), "元に戻す").props.onClick?.();
  expect(render().props["data-phase"]).toBe("preparing");
  expect(markup()).toContain("対戦状況: 選出中");
  expect(editor.battle.own[0]?.selection).toEqual({
    status: "selected",
    order: 1,
  });
  expect(editor.battle.opponent[0]?.selection).toEqual({
    status: "selected",
    order: 1,
  });
});

it("開始判定の失敗理由を表示して選出を保持し、適合した再操作だけ開始する", () => {
  const master = calculationCatalog();
  let editor = startable(initial(), 51);
  const own = editor.battle.own[0];
  if (!own) throw new Error("Missing own member");
  editor = createBattleEditor(
    setSelection(editor.battle, "own", own.id, {
      status: "selected",
      order: 1,
    }),
  );
  const before = structuredClone(editor);
  const change = vi.fn((next: BattleEditor) => {
    editor = next;
  });
  let currentMaster: BattleCatalog | undefined;
  const render = () => {
    hooks.cursor = 0;
    return BattleEditorView({
      editor,
      change,
      species: master.species,
      ...(currentMaster ? { master: currentMaster } : {}),
    });
  };
  const alertText = () => {
    const alert = elements(render()).find(
      (element) => element.props.role === "alert",
    );
    return text(alert?.props.children);
  };

  expect(alertText()).toBe("");
  button(render(), "対戦開始").props.onClick?.();
  expect(change).not.toHaveBeenCalled();
  expect(editor).toEqual(before);
  expect(alertText()).toContain("カタログを確認できないため");

  currentMaster = master;
  hooks.effects = [];
  expect(alertText()).toContain("カタログを確認できないため");
  hooks.effects[0]?.();
  expect(alertText()).toBe("");
  button(render(), "対戦開始").props.onClick?.();
  expect(change).not.toHaveBeenCalled();
  expect(editor).toEqual(before);
  expect(alertText()).toContain("対戦を開始できません");
  expect(alertText()).toContain("レベルがルールの範囲外です");
  expect(alertText()).toContain("選出と入力は保持しています");

  button(render(), "対戦開始").props.onClick?.();
  expect(change).not.toHaveBeenCalled();
  expect(editor).toEqual(before);

  currentMaster = { ...master, rulesets: [] };
  button(render(), "対戦開始").props.onClick?.();
  expect(change).not.toHaveBeenCalled();
  expect(alertText()).toContain("未対応のルールです");

  editor = startable(editor);
  currentMaster = master;
  button(render(), "対戦開始").props.onClick?.();
  expect(change).toHaveBeenCalledTimes(1);
  expect(editor.battle.status).toBe("active");
  expect(editor.battle.own[0]?.selection).toEqual({
    status: "selected",
    order: 1,
  });
  expect(alertText()).toBe("");
});

it("保存した対戦中editorを開き直すと保存状態を表示し、Undoで選出途中と6枠を復元する", async () => {
  const prepared = initial();
  const own = prepared.battle.own[0];
  const opponent = prepared.battle.opponent[0];
  if (!own || !opponent) throw new Error("Missing members");
  const picked = setSelection(
    setSelection(prepared.battle, "own", own.id, {
      status: "selected",
      order: 1,
    }),
    "opponent",
    opponent.id,
    { status: "selected", order: 2 },
  );
  const active = editBattle(createBattleEditor(picked), activateBattle(picked));
  const saved = { id: active.battle.id, sequence: 3, editor: active };
  const save = vi.fn(
    async (
      battleId: string,
      sequence: number | null,
      editor: BattleEditor,
    ) => ({
      id: battleId,
      sequence: (sequence ?? -1) + 1,
      editor,
    }),
  );
  const load = vi.fn().mockResolvedValue(saved);
  const loadCatalog = vi.fn();
  const session = {
    owner: "owner",
    generation: 1,
    loadCatalog,
  } as unknown as SyncSession;
  const render = () => renderWorkspace(session);
  render();
  hooks.values[0] = { load, save };
  hooks.values[1] = saved;
  hooks.values[8] = loadedMaster(active);
  const beforeOpenKey = editorKey(render());
  field(render(), "保存対戦ID").props.onChange?.({
    target: { value: active.battle.id },
  });
  button(render(), "開く").props.onClick?.();
  await vi.waitFor(() =>
    expect(text(render())).toContain("保存内容を復元しました"),
  );

  const reopened = render();
  expect(editorKey(reopened)).toBe(beforeOpenKey);
  expect(load).toHaveBeenCalledWith(active.battle.id);
  expect(loadCatalog).not.toHaveBeenCalled();
  expect(preparationGuide(reopened)).toBeUndefined();
  const activeView = renderedEditor(reopened);
  expect(activeView.props["data-phase"]).toBe("active");
  expect(text(activeView)).toContain(`対戦状況: 対戦中`);
  expect(slotLabels(activeView)).toEqual([
    "枠1",
    "枠2",
    "枠3",
    "枠4",
    "枠5",
    "枠6",
    "枠1",
    "枠2",
    "枠3",
    "枠4",
    "枠5",
    "枠6",
  ]);
  expect(
    fieldsByLabelAll(activeView, "選出").map((field) => field.props.value),
  ).toEqual(["selected", "selected"]);
  expect(
    fieldsByLabelAll(activeView, "選出順").map((field) => field.props.value),
  ).toEqual([1, 2]);
  expect(save).not.toHaveBeenCalled();

  button(activeView, "元に戻す").props.onClick?.();
  await vi.waitFor(() => expect(save).toHaveBeenCalledTimes(1));
  expect(save.mock.calls[0]?.slice(0, 2)).toEqual([active.battle.id, 3]);
  expect(save.mock.calls[0]?.[2]).toMatchObject({
    battle: { status: "preparing", own: picked.own, opponent: picked.opponent },
  });
  const afterUndo = render();
  expectPreparation(
    afterUndo,
    "selection",
    "選出途中",
    "相手の入力と自分の選出・選出順を確認してから「対戦開始」を押します。",
  );
  const preparingView = renderedEditor(afterUndo);
  expect(preparingView.props["data-phase"]).toBe("preparing");
  expect(text(preparingView)).toContain(`対戦状況: 選出中`);
  expect(slotLabels(preparingView)).toEqual(slotLabels(activeView));
  expect(
    fieldsByLabelAll(preparingView, "選出").map((field) => field.props.value),
  ).toEqual(["selected", "selected"]);
  expect(
    fieldsByLabelAll(preparingView, "選出順").map((field) => field.props.value),
  ).toEqual([1, 2]);
});

it("別版の保存対戦を開くと記録版を取得し、失敗時は旧版の情報を残さず段階と枠を保持する", async () => {
  const current = activeSavedBattle("v", 90);
  const opening = activeSavedBattle("v2", 91);
  const oldSpecies = [{ id: build.speciesId, nameJa: "旧版種族" }];
  const oldMaster = {
    ...loadedMaster(current.editor),
    species: oldSpecies,
  } as BattleCatalog;
  const load = vi.fn().mockResolvedValue(opening);
  const loadCatalog = vi.fn().mockRejectedValue(new Error("Offline"));
  const session = {
    owner: "owner",
    generation: 1,
    loadCatalog,
  } as unknown as SyncSession;
  const render = () => renderWorkspace(session);
  render();
  hooks.values[0] = { load, save: vi.fn() };
  hooks.values[1] = current;
  hooks.values[7] = oldSpecies;
  hooks.values[8] = oldMaster;
  hooks.values[9] = { moves: [], abilities: [], items: [] };
  field(render(), "保存対戦ID").props.onChange?.({
    target: { value: opening.id },
  });
  button(render(), "開く").props.onClick?.();
  await vi.waitFor(() => expect(loadCatalog).toHaveBeenCalledWith("v2"));
  await vi.waitFor(() =>
    expect(text(render())).toContain(
      "記録された版のカタログを取得・検証できません",
    ),
  );
  expect(load).toHaveBeenCalledWith(opening.id);
  expect(hooks.values[1]).toBe(opening);
  expect(hooks.values[7]).toEqual([]);
  expect(hooks.values[8]).toBeUndefined();
  expect(hooks.values[9]).toBeUndefined();
  const reopened = render();
  const view = renderedEditor(reopened);
  expect(view.props["data-phase"]).toBe("active");
  expect(slotLabels(view)).toHaveLength(12);
});

it("同じ対戦を開き直すと終了欄を保ち、選出中計算の開閉と対象だけを初期化する", () => {
  const active = twoSideMembers();
  let editor = createBattleEditor({ ...active.battle, status: "preparing" });
  const master = targetCatalog();
  let reopenVersion = 0;
  const change = vi.fn((next: BattleEditor) => {
    editor = next;
  });
  const render = () => {
    hooks.cursor = 0;
    return BattleEditorView({
      editor,
      change,
      species: master.species,
      master,
      reopenVersion,
    });
  };
  const details = (tree: unknown) =>
    elements(tree).find((element) => element.type === "details");
  let tree = render();
  details(tree)?.props.onToggle?.({ currentTarget: { open: true } });
  tree = render();
  expect(details(tree)?.props.open).toBe(true);

  clickTarget(tree, "2: 自分乙");
  tree = render();
  clickTarget(tree, "2: 相手乙");
  tree = render();
  expect(targetUi(tree).calculation.targets).toEqual({
    own: id(40),
    opponent: id(42),
  });
  field(tree, "勝敗").props.onChange?.({ target: { value: "win" } });
  field(tree, "理由").props.onChange?.({ target: { value: "確認用の理由" } });
  field(tree, "タグ（カンマ区切り）").props.onChange?.({
    target: { value: "確認,再開" },
  });
  field(tree, "メモ").props.onChange?.({ target: { value: "保存前のメモ" } });
  tree = render();

  reopenVersion = 1;
  tree = render();
  hooks.effects.at(-1)?.();
  tree = render();

  expect(details(tree)?.props.open).toBe(false);
  expect(targetUi(tree).calculation.targets).toEqual({
    own: id(22),
    opponent: id(41),
  });
  expect(field(tree, "勝敗").props.value).toBe("win");
  expect(field(tree, "理由").props.value).toBe("確認用の理由");
  expect(field(tree, "タグ（カンマ区切り）").props.value).toBe("確認,再開");
  expect(field(tree, "メモ").props.value).toBe("保存前のメモ");
  expect(change).not.toHaveBeenCalled();
});

it("配置と全画像枠を表示し、場のHPを数値とゲージで併記する", () => {
  const editor = initial();
  editor.battle = activateBattle(editor.battle);
  const state = editor.battle.latest;
  if (!state) throw new Error("Missing state");
  state.activeSlots.own = [uuidSchema.parse(id(22))];
  const row = state.pokemon.find((row) => row.pokemonId === id(22));
  if (!row) throw new Error("Missing own state");
  row.maxHp = 200;
  row.state.currentHp = {
    kind: "exact",
    value: 75,
    full: false,
    fainted: false,
  };
  for (const side of ["own", "opponent"] as const) {
    const member = editor.battle[side].find((entry) => entry !== null);
    if (!member) throw new Error("Missing member");
    for (let slot = 0; slot < 6; slot++) {
      editor.battle[side][slot] = {
        ...member,
        id:
          slot === 0
            ? member.id
            : uuidSchema.parse(id((side === "own" ? 40 : 50) + slot)),
        speciesId: showdownIdSchema.parse("rotomwash"),
      };
    }
    state.activeSlots[side] = [member.id];
  }
  const html = renderToStaticMarkup(
    <BattleEditorView editor={editor} change={() => {}} species={[]} />,
  );
  expect(
    [...html.matchAll(/class="battle-(own|center|side-column|known)"/g)].map(
      ([, area]) => area,
    ),
  ).toEqual(["own", "center", "side-column", "known"]);
  expect(
    [...html.matchAll(/class="battle-(mock|virtual)"/g)].map(
      ([, area]) => area,
    ),
  ).toEqual(["mock", "virtual"]);
  const centerHtml =
    html.match(
      /class="battle-center"[\s\S]*?(?=class="battle-side-column")/,
    )?.[0] ?? "";
  const sideHtml =
    html.match(
      /class="battle-side-column"[\s\S]*?(?=class="battle-known")/,
    )?.[0] ?? "";
  expect(centerHtml).toContain("実際の手動状態");
  expect(centerHtml).not.toMatch(/battle-(?:mock|virtual)/);
  expect(sideHtml).toMatch(/class="battle-mock"/);
  expect(sideHtml).toMatch(/class="battle-virtual"/);
  expect(html).toContain("仮想条件");
  expect(
    [...html.matchAll(/href="#state-test-(own|center|mock|known)"/g)].map(
      ([, area]) => area,
    ),
  ).toEqual(["own", "center", "mock", "known"]);
  expect(html.match(/class="pokemon-frame"/g)).toHaveLength(14);
  expect(html).toContain("75 / 200");
  expect(html).toContain('aria-label="自分の現在HP" value="75" max="200"');
  expect(html).toContain("推定結果なし");
  expect(html).not.toContain("モック・未接続");
  expect(html).toContain('aria-label="相手の型推定と判明済みの情報"');
  expect(html).toContain('aria-label="対戦編集の領域へ移動"');
  for (const area of ["own", "center", "mock", "known"]) {
    expect(html).toContain(`href="#state-test-${area}"`);
    expect(html).toContain(`id="state-test-${area}" tabindex="-1"`);
  }
  expect(html).toContain(
    "技・ダメージ比較は、この対戦の検索カタログを取得すると利用できます。",
  );
  expect(html).toContain("確認できた情報だけを手動で記録します。");
  const images = html.match(/<img[^>]+>/g) ?? [];
  expect(
    images.filter((img) => img.includes("/champions/icons/10009.png")),
  ).toHaveLength(12);
  expect(
    images.filter((img) => img.includes("/official-artwork/10009.png")),
  ).toHaveLength(2);
});

it("手持ちと対面は同じカタログ名を使い、対面切替で旧画像と旧名前を残さない", () => {
  const editor = initial("rotomwash");
  editor.battle = activateBattle(editor.battle);
  editor.battle = setOpponent(
    editor.battle,
    1,
    showdownIdSchema.parse("tatsugiristretchymega"),
    id(24),
  );
  const [first, second] = editor.battle.opponent;
  const latest = editor.battle.latest;
  if (!first || !second || !latest) throw new Error("Missing opponent");
  latest.activeSlots.opponent = [first.id];
  const species = [
    { id: "rotomwash", nameJa: "試験甲" },
    { id: "tatsugiristretchymega", nameJa: "試験乙" },
  ];
  const renderFrame = (frame: Node | undefined) => {
    if (!frame) throw new Error("Missing pokemon frame");
    hooks.cursor = 0;
    hooks.values = [];
    return renderToStaticMarkup(frame);
  };
  const previewFrame = () => {
    const preview = BattlefieldPreview({ battle: editor.battle, species });
    const side = elements(preview).find(
      (element) =>
        element.props.className === "battle-side battle-side-opponent",
    );
    return elements(side).find((element) => element.type === PokemonFrame);
  };

  const view = BattleEditorView({ editor, change: () => {}, species });
  const ownSection = elements(view).find(
    (element) => element.props.className === "battle-own",
  );
  const knownSection = elements(view).find(
    (element) => element.props.className === "battle-known",
  );
  const ownFrame = elements(ownSection).find(
    (element) => element.type === PokemonFrame,
  );
  const knownFrame = elements(knownSection).find(
    (element) =>
      element.type === PokemonFrame && element.props.form === "rotomwash",
  );
  const firstPreview = previewFrame();
  expect(ownFrame?.props.name).toBe("試験甲");
  expect(knownFrame?.props.name).toBe("試験甲");
  expect(firstPreview?.props).toMatchObject({
    name: "試験甲",
    form: "rotomwash",
    use: "artwork",
  });
  expect(renderFrame(ownFrame)).toContain(
    "/versions/generation-ix/champions/icons/10009.png",
  );
  expect(renderFrame(firstPreview)).toContain(
    "/other/official-artwork/10009.png",
  );

  latest.activeSlots.opponent = [second.id];
  const secondPreview = previewFrame();
  expect(secondPreview?.props).toMatchObject({
    name: "試験乙",
    form: "tatsugiristretchymega",
    use: "artwork",
  });
  const switched = renderFrame(secondPreview);
  expect(switched).toContain("試験乙");
  expect(switched).toContain("/other/official-artwork/10324.png");
  expect(switched).not.toContain("試験甲");
  expect(switched).not.toContain("/other/official-artwork/10009.png");
});

it("手持ちと対面の名前・HP・画像は選択切替、訂正、Undoに追従する", () => {
  let editor = twoOwnMembers();
  editor.battle = setOpponent(
    editor.battle,
    0,
    showdownIdSchema.parse("rotomwash"),
    id(41),
  );
  const latest = structuredClone(editor.battle.latest);
  if (!latest) throw new Error("Missing latest state");
  const first = latest.pokemon.find((row) => row.pokemonId === id(22));
  const secondRow = latest.pokemon.find((row) => row.pokemonId === id(40));
  if (!first || !secondRow) throw new Error("Missing own state rows");
  first.maxHp = 200;
  first.state.currentHp = {
    kind: "exact",
    value: 0,
    full: false,
    fainted: true,
  };
  secondRow.maxHp = 180;
  secondRow.state.currentHp = {
    kind: "exact",
    value: 180,
    full: true,
    fainted: false,
  };
  latest.activeSlots.own = [secondRow.pokemonId];
  editor = { ...editor, battle: { ...editor.battle, latest } };
  const species = [
    { id: "synthetic", nameJa: "試験甲" },
    { id: "garchomp", nameJa: "試験乙" },
    { id: "rotomwash", nameJa: "試験丙" },
  ];
  const render = () => {
    hooks.cursor = 0;
    return BattleEditorView({
      editor,
      change: (next) => {
        editor = next;
      },
      species,
    });
  };
  const ownFrame = (tree: unknown, form: string) =>
    elements(
      elements(tree).find((e) => e.props.className === "battle-own"),
    ).find((e) => e.type === PokemonFrame && e.props.form === form);
  const fieldFrame = (tree: unknown) => {
    const preview = elements(tree).find((e) => e.type === BattlefieldPreview);
    if (!preview) throw new Error("Missing battlefield preview");
    return elements(
      BattlefieldPreview(
        preview.props as Parameters<typeof BattlefieldPreview>[0],
      ),
    ).find((e) => e.type === PokemonFrame);
  };
  const frameText = (frame: Node | undefined) => {
    if (!frame) throw new Error("Missing pokemon frame");
    hooks.cursor = 0;
    hooks.values = [];
    return renderToStaticMarkup(frame);
  };
  const expectSame = (form: string, name: string, hp: string) => {
    const tree = render();
    const card = frameText(ownFrame(tree, form));
    const field = frameText(fieldFrame(tree));
    expect(card).toContain(name);
    expect(card).toContain(hp);
    expect(field).toContain(name);
    expect(field).toContain(hp);
    return { card, field };
  };

  expectSame("garchomp", "試験乙", "HP: 180 / 180");
  expect(frameText(ownFrame(render(), "synthetic"))).toContain("HP: 0 / 200");

  button(render(), "試験甲を場に出す").props.onClick?.();
  const missing = expectSame("synthetic", "試験甲", "HP: 0 / 200");
  expect(missing.card).toContain("画像未提供");
  expect(missing.field).toContain("画像未提供");
  expect(missing.field).not.toContain("<img");

  button(render(), "試験乙を場に出す").props.onClick?.();
  const second = expectSame("garchomp", "試験乙", "HP: 180 / 180");
  expect(second.field).toContain("/other/official-artwork/445.png");

  const stateFields = elements(render()).find(
    (e) => e.type === BattleStateFields,
  );
  if (!stateFields) throw new Error("Missing state fields");
  const exact = fieldsByLabelAll(
    BattleStateFields(
      stateFields.props as Parameters<typeof BattleStateFields>[0],
    ),
    "正確HP",
  )[1];
  exact?.props.onChange?.({ target: { value: "90" } });
  expectSame("garchomp", "試験乙", "HP: 90 / 180");

  button(render(), "元に戻す").props.onClick?.();
  expectSame("garchomp", "試験乙", "HP: 180 / 180");
  button(render(), "やり直す").props.onClick?.();
  expectSame("garchomp", "試験乙", "HP: 90 / 180");
});

it("1051px以上は3列、651〜1050pxは2列、650px以下は1列へ折り返し、かつての1000px以下の並べ替えを行わない", () => {
  const editor = initial();
  editor.battle = activateBattle(editor.battle);
  const html = renderToStaticMarkup(
    <BattleEditorView editor={editor} change={() => {}} species={[]} />,
  );
  expect(html).toContain(".battle-own { grid-column: 1; grid-row: 1; }");
  expect(html).toContain(".battle-center { grid-column: 2; grid-row: 1; }");
  expect(html).toContain(
    ".battle-side-column { display: grid; gap: 1rem; min-width: 0; }",
  );
  expect(html).toContain(
    ".battle-side-column { grid-column: 3; grid-row: 1; }",
  );
  expect(html).toContain(".battle-known { grid-column: 1 / 3; grid-row: 2;");
  expect(html).toContain("@media (max-width: 1050px)");
  expect(html).toContain(
    ".battle-columns { grid-template-columns: repeat(2, minmax(0, 1fr)) !important; }",
  );
  expect(html).toContain(
    ".battle-side-column { grid-column: 1 / 3; grid-row: 2; }",
  );
  expect(html).toContain(".battle-known { grid-column: 1 / 3; grid-row: 3; }");
  expect(html).toContain("@media (max-width: 650px)");
  expect(html).toContain(
    ".battle-columns { grid-template-columns: minmax(0, 1fr) !important; }",
  );
  expect(html).toContain(".battle-center { grid-column: 1; grid-row: 2; }");
  expect(html).toContain(
    ".battle-side-column { grid-column: 1; grid-row: 3; }",
  );
  expect(html).toContain(".battle-known { grid-column: 1; grid-row: 4; }");
  expect(html).not.toMatch(
    /\.battle-(?:own|center|known|mock)\s*\{[^}]*\border\s*:/,
  );
  expect(html).not.toMatch(/@media[^{]*max-width:\s*1000px/);
  const preparing = renderToStaticMarkup(
    <BattleEditorView editor={initial()} change={() => {}} species={[]} />,
  );
  expect(preparing).toContain(
    '[data-phase="preparing"] .battle-mock { display: none; }',
  );
  expect(preparing).toContain(
    '[data-phase="preparing"] .battle-side-column { display: contents; }',
  );
  expect(preparing).toContain(
    '[data-phase="preparing"] .battle-virtual { grid-column: 1 / -1; grid-row: 3; }',
  );
  expect(preparing).toContain(
    '[data-phase="preparing"] .battle-known { grid-column: 2; grid-row: 1; }',
  );
  expect(preparing).toContain(
    '[data-phase="preparing"] .battle-center { grid-column: 1 / -1; grid-row: 2; }',
  );
  expect(preparing).toContain(
    '[data-phase="preparing"] .battle-known { grid-column: 1; grid-row: 2; }',
  );
  expect(preparing).toContain(
    '[data-phase="preparing"] .battle-center { grid-row: 3; }',
  );
  expect(preparing).toContain(
    '[data-phase="preparing"] .battle-virtual { grid-row: 4; }',
  );
});

it("1000px以下でも領域ナビの表示順を手持ち、場・技、推定、判明情報の順に保つ", () => {
  const editor = initial();
  editor.battle = activateBattle(editor.battle);
  vi.stubGlobal("window", {
    matchMedia: () => ({ matches: true }),
  });
  try {
    const html = renderToStaticMarkup(
      <BattleEditorView editor={editor} change={() => {}} species={[]} />,
    );
    expect(
      [...html.matchAll(/href="#state-test-(own|center|mock|known)"/g)].map(
        ([, area]) => area,
      ),
    ).toEqual(["own", "center", "mock", "known"]);
    expect(
      [...html.matchAll(/href="#state-test-[^"]+">([^<]+)<\/a>/g)].map(
        ([, label]) => label,
      ),
    ).toEqual(["自分のパーティ", "対面・HP・技比較", "推定", "相手の判明情報"]);
  } finally {
    vi.unstubAllGlobals();
  }
});

it("別ID復旧は耐久保存後に元要求を取り下げ、途中失敗では同じ復旧先を再使用する", async () => {
  const editor = initial();
  const source = { id: editor.battle.id, sequence: 3, editor };
  const comparison = {
    mutationId: id(90),
    operation: "create",
    local: editor.battle,
    server: null,
    deleted: null,
    httpStatus: 404,
  };
  let durable: typeof source & { recoveredAs?: string } = source;
  const copies = new Map<string, typeof source>();
  const load = vi.fn(async (id: string) =>
    id === source.id ? durable : copies.get(id),
  );
  const recover = vi.fn(
    async (_id: string, _sequence: number, destination: string) => {
      durable = { ...source, sequence: 4, recoveredAs: destination };
      copies.set(destination, {
        id: uuidSchema.parse(destination),
        sequence: 0,
        editor: createBattleEditor({
          ...editor.battle,
          id: destination,
          revision: 0,
        }),
      });
      return durable;
    },
  );
  let fail = true;
  const recoverBattleConflict = vi.fn(async (_review, _battle, id, persist) => {
    await persist({ ...editor.battle, id, revision: 0 });
    if (fail) throw new Error("sync store failure");
  });
  const session = {
    conflicts: vi.fn().mockResolvedValue([comparison]),
    recoverBattleConflict,
  } as unknown as SyncSession;
  const render = () => renderWorkspace(session);
  render();
  hooks.values[0] = { load, recover };
  hooks.values[1] = source;
  const compare = async () => {
    button(render(), "この対戦の最新版と比較").props.onClick?.();
    await vi.waitFor(() =>
      expect(
        button(render(), "確認した端末の編集を別IDに復旧").props.disabled,
      ).toBe(false),
    );
  };
  await compare();
  button(render(), "確認した端末の編集を別IDに復旧").props.onClick?.();
  await vi.waitFor(() => expect(hooks.values[1]).toEqual(durable));
  await vi.waitFor(() =>
    expect(
      elements(render()).find((e) => e.type === "fieldset")?.props.disabled,
    ).toBe(false),
  );
  expect(durable.recoveredAs).toBeDefined();
  fail = false;
  await compare();
  button(render(), "確認した端末の編集を別IDに復旧").props.onClick?.();
  await vi.waitFor(() =>
    expect(hooks.values[1]).toEqual(copies.get(durable.recoveredAs ?? "")),
  );
  expect(recoverBattleConflict).toHaveBeenCalledTimes(2);
  expect(recover.mock.calls.map((call) => call[2])).toEqual([
    durable.recoveredAs,
    durable.recoveredAs,
  ]);
});

it("開いたままの画面も各同期周期で端末の最新保存を読み、別タブの編集を送る", async () => {
  vi.useFakeTimers();
  let cleanup: (() => void) | undefined;
  try {
    const editor = initial();
    const saved = { id: editor.battle.id, sequence: 0, editor };
    const changed = createBattleEditor(
      setSelection(editor.battle, "own", editor.battle.own[0]?.id ?? "", {
        status: "selected",
        order: 1,
      }),
    );
    const load = vi
      .fn()
      .mockResolvedValue({ ...saved, sequence: 1, editor: changed });
    const createBattle = vi.fn().mockResolvedValue(undefined);
    const session = {
      owner: "owner",
      generation: 1,
      listLocalBattles: vi.fn().mockResolvedValue([]),
      createBattle,
    } as unknown as SyncSession;
    const render = () => renderWorkspace(session);
    render();
    hooks.values[0] = { load };
    hooks.values[1] = saved;
    hooks.effects = [];
    render();
    cleanup = (hooks.effects[3] as (() => () => void) | undefined)?.();
    await vi.advanceTimersByTimeAsync(0);
    expect(createBattle).toHaveBeenCalledExactlyOnceWith(changed.battle);
    load.mockResolvedValue({ ...saved, sequence: 2, editor });
    await vi.advanceTimersByTimeAsync(3000);
    expect(createBattle).toHaveBeenLastCalledWith(editor.battle);
    expect(load).toHaveBeenCalledTimes(4);
    expect(hooks.values[1]).toEqual(saved);
    cleanup?.();
    cleanup = undefined;
    await vi.advanceTimersByTimeAsync(3000);
    expect(load).toHaveBeenCalledTimes(4);
  } finally {
    cleanup?.();
    vi.useRealTimers();
  }
});

it("外部指定の推定を内部取得より優先し、再確認を外部へ委譲する", async () => {
  const saved = activeSavedBattle("v", 126);
  const internalResult = inferenceResultFor("v", "synthetic", id(23));
  const externalResult = inferenceResultFor(
    "other-version",
    "rotomwash",
    id(999),
  );
  const external: OpponentInferenceState = {
    status: "ready",
    result: externalResult,
    battleId: saved.id,
  };
  const onInferenceRetry = vi.fn();
  const loadTemporary = vi
    .fn()
    .mockResolvedValue(inferenceEnvelope(saved.id, internalResult));
  const session = {
    owner: "owner",
    generation: 1,
    loadTemporary,
  } as unknown as SyncSession;
  const render = () =>
    renderWorkspace(
      session,
      undefined,
      undefined,
      undefined,
      undefined,
      external,
      onInferenceRetry,
    );

  render();
  hooks.values[0] = { load: vi.fn(), save: vi.fn() };
  hooks.values[1] = saved;
  hooks.values[7] = [{ id: "rotomwash", nameJa: "ウォッシュロトム" }];
  hooks.effects = [];
  render();
  const cleanup = runInferenceEffect();
  await new Promise((resolve) => setTimeout(resolve, 0));
  const rendered = render();
  const html = inferenceHtml(rendered);
  expect(html).toContain("ウォッシュロトム");
  expect(html).toContain("探索済み候補内の近似スコア: 50%");
  expect(html).not.toContain("推定結果なし");
  expect(inferenceState(rendered)).toEqual(external);
  expect(loadTemporary).not.toHaveBeenCalled();

  inferenceElement(rendered).onRetry?.();
  expect(onInferenceRetry).toHaveBeenCalledTimes(1);
  cleanup();
});

it("外部推定の対象対戦が表示中の保存対戦と異なる間は旧結果を表示しない", async () => {
  const previous = activeSavedBattle("v", 126);
  const next = activeSavedBattle("v", 127);
  const result = inferenceResultFor("v", "rotomwash", id(999));
  let external: OpponentInferenceState = {
    status: "ready",
    result,
    battleId: previous.id,
  };
  const load = vi.fn().mockResolvedValue(next);
  const localBattle = {
    load,
    save: vi.fn(),
    list: vi.fn(),
    close: vi.fn(),
    loadCatalog: vi.fn(),
  } as unknown as Parameters<typeof BattleWorkspace>[0]["localBattle"];
  const onBattleOpened = vi.fn();
  const render = () =>
    renderWorkspace(
      {} as SyncSession,
      localBattle,
      undefined,
      undefined,
      onBattleOpened,
      external,
    );

  render();
  hooks.values[1] = previous;
  hooks.values[7] = [{ id: "rotomwash", nameJa: "ウォッシュロトム" }];
  hooks.values[8] = loadedMaster(previous.editor);
  const beforeOpen = render();
  expect(inferenceState(beforeOpen)).toEqual(external);

  field(render(), "保存対戦ID").props.onChange?.({
    target: { value: next.id },
  });
  button(render(), "開く").props.onClick?.();
  await vi.waitFor(() => expect(hooks.values[1]).toEqual(next));

  const opened = render();
  expect(onBattleOpened).not.toHaveBeenCalled();
  expect(inferenceState(opened)).toEqual({
    status: "loading",
    result: null,
    battleId: next.id,
  });
  const openedHtml = inferenceHtml(opened);
  expect(openedHtml).toContain("推定結果を読み込み中です。");
  expect(openedHtml).not.toContain("探索済み候補内の近似スコア");

  external = { status: "ready", result, battleId: next.id };
  expect(inferenceState(render())).toEqual(external);
});

it("activeで表示中の対戦だけ現在IDの保存済み推定を読み、保存形式を区別しない", async () => {
  const current = activeSavedBattle("v", 120);
  const preparing = initial();
  const directBattle = activeSavedBattle("v", 121);
  const observationResult = inferenceResultFor("v");
  const directResult = inferenceResultFor("v");
  const loadTemporary = vi
    .fn()
    .mockResolvedValue(inferenceEnvelope(current.id, observationResult, true));
  const session = {
    owner: "owner",
    generation: 1,
    loadTemporary,
  } as unknown as SyncSession;
  const render = (visible = true) => {
    hooks.cursor = 0;
    return BattleWorkspace({
      session,
      owner: "owner",
      onEditing: vi.fn(),
      onBattleState: vi.fn(),
      visible,
    });
  };
  render();
  hooks.values[0] = {
    load: vi.fn().mockResolvedValue(current),
    save: vi.fn(),
  };
  hooks.values[7] = [
    { id: "synthetic", nameJa: "試験甲" },
    { id: "rotomwash", nameJa: "ウォッシュロトム" },
  ];
  const invoke = (saved: typeof current, visible: boolean) => {
    hooks.values[1] = saved;
    hooks.effects = [];
    const tree = render(visible);
    const cleanup = (
      hooks.effects[4] as unknown as () => (() => void) | undefined
    )();
    return { tree, cleanup };
  };

  const preparingRun = invoke(
    { ...preparing, id: preparing.battle.id, sequence: 0, editor: preparing },
    true,
  );
  await Promise.resolve();
  expect(loadTemporary).not.toHaveBeenCalled();
  preparingRun.cleanup?.();

  const hiddenRun = invoke(current, false);
  await Promise.resolve();
  expect(loadTemporary).not.toHaveBeenCalled();
  hiddenRun.cleanup?.();

  const observationRun = invoke(current, true);
  await vi.waitFor(() =>
    expect(inferenceHtml(render(true))).toContain(
      "探索済み候補内の近似スコア: 50%",
    ),
  );
  expect(loadTemporary).toHaveBeenLastCalledWith(current.id);
  expect(inferenceHtml(render(true))).toContain("試験甲");
  observationRun.cleanup?.();

  loadTemporary.mockResolvedValue(
    inferenceEnvelope(directBattle.id, directResult),
  );
  const directRun = invoke(directBattle, true);
  await vi.waitFor(() =>
    expect(inferenceHtml(render(true))).toContain("試験甲"),
  );
  expect(loadTemporary).toHaveBeenLastCalledWith(directBattle.id);
  directRun.cleanup?.();

  loadTemporary.mockResolvedValue(
    inferenceEnvelope(directBattle.id, inferenceResultFor("other-version")),
  );
  const mismatchRun = invoke(directBattle, true);
  await vi.waitFor(() =>
    expect(inferenceState(render(true))?.status).toBe("ready"),
  );
  const mismatchHtml = inferenceHtml(render(true));
  expect(mismatchHtml).toContain("推定結果なし");
  expect(mismatchHtml).toContain("現在の対戦に表示できる推定結果はありません");
  expect(mismatchHtml).not.toContain("保存済み推定はありません");
  expect(mismatchHtml).not.toContain("探索済み候補内の近似スコア");
  mismatchRun.cleanup?.();

  const targetId = uuidSchema.parse(id(24));
  const targetBattle = {
    ...directBattle,
    editor: createBattleEditor(
      revealBattleInfo(
        setOpponent(directBattle.editor.battle, 1, "rotomwash", targetId),
        {
          schemaVersion: 1,
          revision: 0,
          pokemonId: targetId,
          moves: [],
          abilityId: showdownIdSchema.parse("pressure"),
          itemId: null,
        },
      ),
    ),
  };
  loadTemporary.mockResolvedValue(
    inferenceEnvelope(
      targetBattle.id,
      inferenceResultFor("v", "rotomwash", targetId),
    ),
  );
  const targetRun = invoke(targetBattle, true);
  await vi.waitFor(() =>
    expect(inferenceElement(render(true)).opponent?.id).toBe(targetId),
  );
  targetRun.cleanup?.();

  for (const viaObservation of [false, true]) {
    loadTemporary.mockResolvedValue(
      inferenceEnvelope(
        targetBattle.id,
        inferenceResultFor("v", "synthetic", targetId),
        viaObservation,
      ),
    );
    const wrongSpeciesRun = invoke(targetBattle, true);
    await vi.waitFor(() =>
      expect(inferenceState(render(true))?.status).toBe("ready"),
    );
    expect(inferenceState(render(true))?.result).toBeNull();
    const html = inferenceHtml(render(true));
    expect(html).toContain("推定結果なし");
    expect(html).toContain("現在の対戦に表示できる推定結果はありません");
    expect(html).not.toContain("保存済み推定はありません");
    expect(html).not.toContain("探索済み候補内の近似スコア");
    wrongSpeciesRun.cleanup?.();
  }

  loadTemporary.mockResolvedValue(
    inferenceEnvelope(
      directBattle.id,
      inferenceResultFor("v", "synthetic", id(999)),
    ),
  );
  const unknownTargetRun = invoke(directBattle, true);
  await vi.waitFor(() =>
    expect(inferenceState(render(true))?.status).toBe("ready"),
  );
  expect(inferenceState(render(true))?.result).toBeNull();
  unknownTargetRun.cleanup?.();
});

it.each([
  "変更",
  "削除",
  "元に戻す",
] as const)("推定表示は相手の%s後に保存済み対戦ではなく表示中のeditorへ照合する", async (operation) => {
  hooks.values = [];
  hooks.effects = [];
  hooks.dependencies = [];
  hooks.cursor = 0;
  let saved = activeSavedBattle(
    "v",
    operation === "変更" ? 140 : operation === "削除" ? 141 : 142,
  );
  if (operation === "元に戻す") {
    const changed = createBattleEditor(
      setOpponent(saved.editor.battle, 0, "garchomp", id(24)),
    );
    saved = {
      ...saved,
      editor: editBattle(
        changed,
        setOpponent(changed.battle, 0, "synthetic", id(23)),
      ),
    };
  }
  const result = inferenceResultFor("v");
  const loadTemporary = vi
    .fn()
    .mockResolvedValue(inferenceEnvelope(saved.id, result));
  let rejectSave!: (reason?: unknown) => void;
  const save = vi.fn(
    () =>
      new Promise((_, reject) => {
        rejectSave = reject;
      }),
  );
  const session = {
    owner: "owner",
    generation: 1,
    loadTemporary,
  } as unknown as SyncSession;
  const render = () => renderWorkspace(session);
  render();
  hooks.values[0] = { load: vi.fn().mockResolvedValue(saved), save };
  hooks.values[1] = saved;
  hooks.values[7] = [
    { id: "synthetic", nameJa: "試験甲" },
    { id: "garchomp", nameJa: "試験ガブ" },
  ];
  hooks.effects = [];
  hooks.dependencies = [];
  render();
  expect(hooks.values[1]).toBe(saved);
  let cleanup = runInferenceEffect();
  await vi.waitFor(() =>
    expect(inferenceState(render())?.result?.candidates[0]?.weight).toBe(0.5),
  );

  if (operation === "元に戻す") {
    const view = elements(render()).find(
      (element) => element.type === BattleEditorView,
    );
    const props = view?.props as
      | { dispatch?: (action: (editor: BattleEditor) => BattleEditor) => void }
      | undefined;
    if (!props?.dispatch) throw new Error("Missing battle dispatch");
    props.dispatch((editor) => moveBattleHistory(editor, "undo"));
  } else {
    const view = elements(render()).find(
      (element) => element.type === BattleEditorView,
    );
    const props = view?.props as
      | { editor: BattleEditor; change: (editor: BattleEditor) => void }
      | undefined;
    if (!props) throw new Error("Missing battle editor");
    const opponent = setOpponent(
      props.editor.battle,
      0,
      operation === "削除" ? null : "garchomp",
      id(24),
    );
    props.change(editBattle(props.editor, opponent));
  }

  expect(editor(render())).not.toEqual(saved.editor);
  expect(editor(render()).battle.status).toBe("active");
  expect(hooks.values[1]).toBe(saved);
  expect(inferenceState(render())?.result).toBeNull();
  expect(inferenceHtml(render())).not.toContain("探索済み候補内の近似スコア");
  cleanup();
  hooks.effects = [];
  hooks.dependencies = [];
  render();
  cleanup = runInferenceEffect();
  await vi.waitFor(() =>
    expect(inferenceState(render())?.status).toBe("ready"),
  );
  expect(inferenceState(render())?.result).toBeNull();
  await vi.waitFor(() => expect(save).toHaveBeenCalledTimes(1));
  rejectSave(new Error("disk full"));
  await vi.waitFor(() =>
    expect(text(render())).toContain("操作・保存に失敗しました"),
  );
  expect(button(render(), "端末保存を再試行")).toBeDefined();
  expect(inferenceState(render())?.result).toBeNull();
  cleanup();
});

it("推定取得の失敗でも判明情報と手動編集を維持し、再確認で再取得する", async () => {
  const saved = activeSavedBattle("v", 122);
  const result = inferenceResultFor("v");
  const loadTemporary = vi
    .fn()
    .mockRejectedValueOnce(new Error("unavailable"))
    .mockResolvedValueOnce(inferenceEnvelope(saved.id, result));
  const save = vi.fn(
    async (
      battleId: string,
      sequence: number | null,
      editor: BattleEditor,
    ) => ({
      id: battleId,
      sequence: (sequence ?? -1) + 1,
      editor,
    }),
  );
  const session = {
    owner: "owner",
    generation: 1,
    loadTemporary,
  } as unknown as SyncSession;
  const render = () => renderWorkspace(session);
  render();
  hooks.values[0] = { load: vi.fn().mockResolvedValue(saved), save };
  hooks.values[1] = saved;
  hooks.values[7] = [{ id: "synthetic", nameJa: "試験甲" }];
  hooks.values[9] = { moves: [], abilities: [], items: [] };
  hooks.effects = [];
  render();
  const cleanup = (hooks.effects[4] as unknown as () => () => void)();
  await vi.waitFor(() =>
    expect(inferenceState(render())?.status).toBe("unavailable"),
  );
  const failedHtml = inferenceHtml(render());
  expect(failedHtml).toContain("未保存、期限切れ、または取得できませんでした");
  expect(failedHtml).toContain("判明済みの情報");
  expect(failedHtml).toContain("再確認");

  const view = elements(render()).find(
    (element) => element.type === BattleEditorView,
  );
  const props = view?.props as
    | { editor: BattleEditor; change: (editor: BattleEditor) => void }
    | undefined;
  if (!props) throw new Error("Missing battle editor");
  const opponent = props.editor.battle.opponent[0];
  if (!opponent) throw new Error("Missing opponent");
  props.change(
    editBattle(
      props.editor,
      revealBattleInfo(props.editor.battle, {
        ...opponent.revealed,
        itemId: null,
      }),
    ),
  );
  await vi.waitFor(() => expect(save).toHaveBeenCalledTimes(1));
  expect(inferenceState(render())?.status).toBe("unavailable");

  inferenceElement(render()).onRetry?.();
  hooks.effects = [];
  render();
  const retryCleanup = (hooks.effects[4] as unknown as () => () => void)();
  await vi.waitFor(() =>
    expect(
      inferenceState(render())?.result?.candidates[0]?.build.speciesId,
    ).toBe("synthetic"),
  );
  retryCleanup();
  cleanup();
});

it("対戦切替後に遅延した推定応答を表示しない", async () => {
  const first = activeSavedBattle("v", 123);
  const secondBase = activeSavedBattle("v", 124);
  const second = {
    ...secondBase,
    editor: createBattleEditor(
      setOpponent(secondBase.editor.battle, 0, "garchomp", id(23)),
    ),
  };
  let resolveFirst!: (value: TemporaryEnvelope) => void;
  let resolveSecond!: (value: TemporaryEnvelope) => void;
  const loadTemporary = vi
    .fn()
    .mockImplementationOnce(
      () =>
        new Promise<TemporaryEnvelope>((resolve) => {
          resolveFirst = resolve;
        }),
    )
    .mockImplementationOnce(
      () =>
        new Promise<TemporaryEnvelope>((resolve) => {
          resolveSecond = resolve;
        }),
    );
  const session = {
    owner: "owner",
    generation: 1,
    loadTemporary,
  } as unknown as SyncSession;
  const render = () => renderWorkspace(session);
  render();
  hooks.values[0] = { load: vi.fn(), save: vi.fn() };
  hooks.values[7] = [
    { id: "synthetic", nameJa: "旧候補" },
    { id: "garchomp", nameJa: "新候補" },
  ];
  hooks.values[1] = first;
  hooks.effects = [];
  render();
  const cleanupFirst = (hooks.effects[4] as unknown as () => () => void)();

  hooks.values[1] = second;
  hooks.effects = [];
  render();
  const cleanupSecond = (hooks.effects[4] as unknown as () => () => void)();
  resolveSecond(
    inferenceEnvelope(second.id, inferenceResultFor("v", "garchomp")),
  );
  await vi.waitFor(() =>
    expect(
      inferenceState(render())?.result?.candidates[0]?.build.speciesId,
    ).toBe("garchomp"),
  );

  cleanupFirst();
  resolveFirst(
    inferenceEnvelope(first.id, inferenceResultFor("v", "synthetic")),
  );
  await Promise.resolve();
  expect(inferenceState(render())?.result?.candidates[0]?.build.speciesId).toBe(
    "garchomp",
  );
  cleanupSecond();
});

it("表示中の推定結果を期限丁度で破棄し、再確認後は古い期限に消されない", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(inferenceNow);
  let cleanup: (() => void) | undefined;
  try {
    const saved = activeSavedBattle("v", 125);
    const expiring = inferenceResultFor(
      "v",
      "synthetic",
      id(23),
      new Date(inferenceNow + 1000).toISOString(),
      0.37,
    );
    const refreshed = inferenceResultFor(
      "v",
      "synthetic",
      id(23),
      new Date(inferenceNow + 60_000).toISOString(),
      0.73,
    );
    const loadTemporary = vi
      .fn()
      .mockResolvedValueOnce(inferenceEnvelope(saved.id, expiring))
      .mockResolvedValueOnce(inferenceEnvelope(saved.id, refreshed));
    const session = {
      owner: "owner",
      generation: 1,
      loadTemporary,
    } as unknown as SyncSession;
    const render = () => renderWorkspace(session);
    render();
    hooks.values[0] = { load: vi.fn().mockResolvedValue(saved), save: vi.fn() };
    hooks.values[1] = saved;
    hooks.values[7] = [{ id: "synthetic", nameJa: "試験甲" }];
    hooks.effects = [];
    hooks.dependencies = [];
    render();
    cleanup = runInferenceEffect();
    await vi.advanceTimersByTimeAsync(1);
    expect(inferenceState(render())?.status).toBe("ready");
    await vi.advanceTimersByTimeAsync(998);
    expect(inferenceState(render())?.result?.candidates[0]?.weight).toBe(0.37);
    await vi.advanceTimersByTimeAsync(1);
    expect(inferenceState(render())?.status).toBe("unavailable");
    expect(inferenceState(render())?.result).toBeNull();

    const retry = inferenceElement(render()).onRetry;
    expect(retry).toBeTypeOf("function");
    retry?.();
    cleanup();
    cleanup = undefined;
    hooks.effects = [];
    hooks.dependencies = [];
    render();
    cleanup = runInferenceEffect();
    await vi.advanceTimersByTimeAsync(1);
    expect(inferenceState(render())?.result?.candidates[0]?.weight).toBe(0.73);
    await vi.advanceTimersByTimeAsync(2000);
    expect(inferenceState(render())?.status).toBe("ready");
    expect(inferenceState(render())?.result?.candidates[0]?.weight).toBe(0.73);
  } finally {
    cleanup?.();
    vi.useRealTimers();
  }
});

it("旧期限前に再オープンまたは対戦切替しても新しい推定結果を旧期限で破棄しない", async () => {
  for (const switchBattle of [false, true]) {
    hooks.values = [];
    hooks.effects = [];
    hooks.dependencies = [];
    hooks.cursor = 0;
    vi.useFakeTimers();
    vi.setSystemTime(inferenceNow);
    let cleanup: (() => void) | undefined;
    try {
      const first = activeSavedBattle("v", switchBattle ? 131 : 130);
      const next = switchBattle ? activeSavedBattle("v", 132) : first;
      const oldResult = inferenceResultFor(
        "v",
        "synthetic",
        id(23),
        new Date(inferenceNow + 1000).toISOString(),
        0.37,
      );
      const refreshed = inferenceResultFor(
        "v",
        "synthetic",
        id(23),
        new Date(inferenceNow + 60_000).toISOString(),
        0.73,
      );
      const loadTemporary = vi
        .fn()
        .mockResolvedValueOnce(inferenceEnvelope(first.id, oldResult))
        .mockResolvedValueOnce(inferenceEnvelope(next.id, refreshed));
      const session = {
        owner: "owner",
        generation: 1,
        loadTemporary,
      } as unknown as SyncSession;
      const loadLocal = vi.fn(async (battleId: string) =>
        battleId === first.id ? first : next,
      );
      const render = () => renderWorkspace(session);
      render();
      hooks.values[0] = { load: loadLocal, save: vi.fn() };
      hooks.values[1] = first;
      hooks.values[7] = [{ id: "synthetic", nameJa: "試験甲" }];
      hooks.values[8] = loadedMaster(first.editor);
      hooks.effects = [];
      hooks.dependencies = [];
      render();
      cleanup = runInferenceEffect();
      await vi.advanceTimersByTimeAsync(1);
      expect(inferenceState(render())?.result?.candidates[0]?.weight).toBe(
        0.37,
      );

      field(render(), "保存対戦ID").props.onChange?.({
        target: { value: next.id },
      });
      button(render(), "開く").props.onClick?.();
      await vi.advanceTimersByTimeAsync(0);
      expect(text(render())).toContain("保存内容を復元しました");
      cleanup();
      cleanup = undefined;
      hooks.effects = [];
      hooks.dependencies = [];
      render();
      cleanup = runInferenceEffect();
      await vi.advanceTimersByTimeAsync(0);
      expect(inferenceState(render())?.result?.candidates[0]?.weight).toBe(
        0.73,
      );

      await vi.advanceTimersByTimeAsync(998);
      expect(inferenceState(render())?.status).toBe("ready");
      expect(inferenceState(render())?.result?.candidates[0]?.weight).toBe(
        0.73,
      );
      await vi.advanceTimersByTimeAsync(2);
      expect(inferenceState(render())?.status).toBe("ready");
      expect(inferenceState(render())?.result?.candidates[0]?.weight).toBe(
        0.73,
      );
    } finally {
      cleanup?.();
      vi.useRealTimers();
    }
  }
});

it("表示中も定期照合し、非表示・オフラインから復帰時に再取得する", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(inferenceNow);
  let cleanup: (() => void) | undefined;
  const windowTarget = new EventTarget();
  const documentTarget = Object.assign(new EventTarget(), { hidden: false });
  const navigatorTarget = { onLine: true };
  vi.stubGlobal("window", windowTarget);
  vi.stubGlobal("document", documentTarget);
  vi.stubGlobal("navigator", navigatorTarget);
  try {
    const saved = activeSavedBattle("v", 126);
    const envelope = inferenceEnvelope(saved.id, inferenceResultFor("v"));
    let unavailable = false;
    const loadTemporary = vi.fn(async () => {
      if (unavailable) throw new Error("deleted");
      return envelope;
    });
    const session = {
      owner: "owner",
      generation: 1,
      loadTemporary,
    } as unknown as SyncSession;
    const render = () => renderWorkspace(session);
    render();
    hooks.values[0] = { load: vi.fn().mockResolvedValue(saved), save: vi.fn() };
    hooks.values[1] = saved;
    hooks.values[7] = [{ id: "synthetic", nameJa: "試験甲" }];
    hooks.effects = [];
    hooks.dependencies = [];
    render();
    cleanup = runInferenceEffect();
    await vi.advanceTimersByTimeAsync(0);
    expect(inferenceState(render())?.status).toBe("ready");

    unavailable = true;
    await vi.advanceTimersByTimeAsync(5000);
    expect(inferenceState(render())?.status).toBe("unavailable");

    unavailable = false;
    windowTarget.dispatchEvent(new Event("online"));
    await vi.advanceTimersByTimeAsync(0);
    expect(inferenceState(render())?.status).toBe("ready");

    const onlineCount = loadTemporary.mock.calls.length;
    navigatorTarget.onLine = false;
    windowTarget.dispatchEvent(new Event("offline"));
    expect(inferenceState(render())?.status).toBe("unavailable");
    expect(loadTemporary).toHaveBeenCalledTimes(onlineCount);
    navigatorTarget.onLine = true;
    windowTarget.dispatchEvent(new Event("online"));
    await vi.advanceTimersByTimeAsync(0);
    expect(inferenceState(render())?.status).toBe("ready");

    documentTarget.hidden = true;
    documentTarget.dispatchEvent(new Event("visibilitychange"));
    expect(inferenceState(render())?.status).toBe("unavailable");
    documentTarget.hidden = false;
    documentTarget.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(0);
    expect(inferenceState(render())?.status).toBe("ready");
  } finally {
    cleanup?.();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});

it("推定再確認が5秒を超えた間は重ねて開始せず、完了後に定期照合を再開する", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(inferenceNow);
  let cleanup: (() => void) | undefined;
  try {
    const saved = activeSavedBattle("v", 143);
    const envelope = inferenceEnvelope(saved.id, inferenceResultFor("v"));
    let resolveSlow!: (value: TemporaryEnvelope) => void;
    const loadTemporary = vi
      .fn()
      .mockResolvedValueOnce(envelope)
      .mockImplementationOnce(
        () =>
          new Promise<TemporaryEnvelope>((resolve) => {
            resolveSlow = resolve;
          }),
      )
      .mockResolvedValue(envelope);
    const session = {
      owner: "owner",
      generation: 1,
      loadTemporary,
    } as unknown as SyncSession;
    const render = () => renderWorkspace(session);
    render();
    hooks.values[0] = { load: vi.fn().mockResolvedValue(saved), save: vi.fn() };
    hooks.values[1] = saved;
    hooks.values[7] = [{ id: "synthetic", nameJa: "試験甲" }];
    hooks.effects = [];
    hooks.dependencies = [];
    render();
    cleanup = runInferenceEffect();
    await vi.advanceTimersByTimeAsync(0);
    expect(inferenceState(render())?.status).toBe("ready");

    await vi.advanceTimersByTimeAsync(5000);
    expect(loadTemporary).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(5000);
    expect(loadTemporary).toHaveBeenCalledTimes(2);

    resolveSlow(envelope);
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(5000);
    expect(loadTemporary).toHaveBeenCalledTimes(3);
    expect(inferenceState(render())?.status).toBe("ready");
  } finally {
    cleanup?.();
    vi.useRealTimers();
  }
});

it("推定再確認中に非表示から復帰すると新しい表示世代の定期照合を開始する", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(inferenceNow);
  let cleanup: (() => void) | undefined;
  const windowTarget = new EventTarget();
  const documentTarget = Object.assign(new EventTarget(), { hidden: false });
  vi.stubGlobal("window", windowTarget);
  vi.stubGlobal("document", documentTarget);
  vi.stubGlobal("navigator", { onLine: true });
  try {
    const saved = activeSavedBattle("v", 144);
    const envelope = inferenceEnvelope(saved.id, inferenceResultFor("v"));
    let resolveOld!: (value: TemporaryEnvelope) => void;
    let resolveNew!: (value: TemporaryEnvelope) => void;
    const loadTemporary = vi
      .fn()
      .mockResolvedValueOnce(envelope)
      .mockImplementationOnce(
        () =>
          new Promise<TemporaryEnvelope>((resolve) => {
            resolveOld = resolve;
          }),
      )
      .mockResolvedValueOnce(envelope)
      .mockImplementationOnce(
        () =>
          new Promise<TemporaryEnvelope>((resolve) => {
            resolveNew = resolve;
          }),
      )
      .mockResolvedValue(envelope);
    const session = {
      owner: "owner",
      generation: 1,
      loadTemporary,
    } as unknown as SyncSession;
    const render = () => renderWorkspace(session);
    render();
    hooks.values[0] = { load: vi.fn().mockResolvedValue(saved), save: vi.fn() };
    hooks.values[1] = saved;
    hooks.values[7] = [{ id: "synthetic", nameJa: "試験甲" }];
    hooks.effects = [];
    hooks.dependencies = [];
    render();
    cleanup = runInferenceEffect();
    await vi.advanceTimersByTimeAsync(0);
    expect(inferenceState(render())?.status).toBe("ready");

    await vi.advanceTimersByTimeAsync(5000);
    expect(loadTemporary).toHaveBeenCalledTimes(2);
    documentTarget.hidden = true;
    documentTarget.dispatchEvent(new Event("visibilitychange"));
    documentTarget.hidden = false;
    documentTarget.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(0);
    expect(loadTemporary).toHaveBeenCalledTimes(3);
    expect(inferenceState(render())?.status).toBe("ready");

    await vi.advanceTimersByTimeAsync(5000);
    expect(loadTemporary).toHaveBeenCalledTimes(4);
    resolveOld(envelope);
    await vi.advanceTimersByTimeAsync(5000);
    expect(loadTemporary).toHaveBeenCalledTimes(4);
    resolveNew(envelope);
    await vi.advanceTimersByTimeAsync(5000);
    expect(loadTemporary).toHaveBeenCalledTimes(5);
    expect(inferenceState(render())?.status).toBe("ready");
  } finally {
    cleanup?.();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});

it("同じ対戦を開き直すと保存済み推定も再取得する", async () => {
  const saved = activeSavedBattle("v", 127);
  const loadTemporary = vi
    .fn()
    .mockResolvedValueOnce(
      inferenceEnvelope(
        saved.id,
        inferenceResultFor("v", "synthetic", id(23), undefined, 0.37),
      ),
    )
    .mockResolvedValueOnce(
      inferenceEnvelope(
        saved.id,
        inferenceResultFor("v", "synthetic", id(23), undefined, 0.73),
      ),
    );
  const session = {
    owner: "owner",
    generation: 1,
    loadTemporary,
  } as unknown as SyncSession;
  const loadLocal = vi.fn().mockResolvedValue(saved);
  const render = () => renderWorkspace(session);
  render();
  hooks.values[0] = { load: loadLocal, save: vi.fn() };
  hooks.values[1] = saved;
  hooks.values[7] = [{ id: "synthetic", nameJa: "試験甲" }];
  hooks.values[8] = loadedMaster(saved.editor);
  hooks.effects = [];
  hooks.dependencies = [];
  render();
  const initialDependencies = hooks.dependencies[4];
  const cleanup = runInferenceEffect();
  await vi.waitFor(() =>
    expect(inferenceState(render())?.result?.candidates[0]?.weight).toBe(0.37),
  );

  field(render(), "保存対戦ID").props.onChange?.({
    target: { value: saved.id },
  });
  button(render(), "開く").props.onClick?.();
  await vi.waitFor(() =>
    expect(text(render())).toContain("保存内容を復元しました"),
  );
  cleanup?.();
  hooks.effects = [];
  hooks.dependencies = [];
  render();
  expect(hooks.dependencies[4]).not.toEqual(initialDependencies);
  const reopenedCleanup = runInferenceEffect();
  await vi.waitFor(() =>
    expect(inferenceState(render())?.result?.candidates[0]?.weight).toBe(0.73),
  );
  reopenedCleanup?.();
});

it("終了サマリーは保存した選出・判明情報・結果を表示し、未知となしを区別する", () => {
  let battle = initial().battle;
  const opponent = battle.opponent[0];
  if (!opponent) throw new Error("Missing opponent");
  battle = setSelection(battle, "opponent", opponent.id, {
    status: "selected",
    order: 3,
  });
  battle = revealBattleInfo(battle, {
    ...opponent.revealed,
    moves: [showdownIdSchema.parse("tackle")],
    abilityId: showdownIdSchema.parse("pressure"),
    itemId: null,
  });
  battle = finishBattle(battle, {
    outcome: "win",
    reason: "降参",
    tags: ["練習"],
    memo: "保存メモ",
    finishedAt: "2026-12-06T01:00:00.000Z",
  });
  const before = structuredClone(battle);
  const html = renderToStaticMarkup(
    BattleSummary({
      battle,
      species: [{ id: opponent.speciesId, nameJa: "相手の種族" }],
      facts: {
        moves: [{ id: "tackle", nameJa: "たいあたり" }],
        abilities: [{ id: "pressure", nameJa: "プレッシャー" }],
        items: [],
      },
    }),
  );
  for (const text of [
    "保存した自分の構築",
    "保存した相手の構築",
    "相手の種族",
    "選出: 選出（3番目）",
    "選出: 不明",
    "終了: 勝ち / 降参 / 保存メモ",
    "判明技: たいあたり",
    "判明特性: プレッシャー",
    "判明持ち物: なし",
    "判明持ち物: 不明",
    "未入力",
    "降参",
    "保存メモ",
    "練習",
    "2026-12-06T01:00:00.000Z",
  ])
    expect(html).toContain(text);
  expect(html).not.toMatch(/<button|<input|<select/);
  expect(battle).toEqual(before);
  const fallback = renderToStaticMarkup(BattleSummary({ battle, species: [] }));
  expect(fallback).toContain("名称不明");
  expect(fallback).toContain("判明特性: 名称不明");
  expect(fallback).toContain("判明技: 名称不明");
  expect(fallback).not.toContain(opponent.speciesId);
  expect(fallback).not.toContain("pressure");
  expect(fallback).not.toContain("tackle");
});

it("端末の対戦一覧から構築IDなしで復元し、保存済み履歴・仮想を保持する", async () => {
  const editor = initial();
  const saved = { id: editor.battle.id, sequence: 3, editor };
  const older = {
    id: id(80),
    sequence: 0,
    editor: {
      ...editor,
      battle: {
        ...editor.battle,
        id: id(80),
        status: "active" as const,
        startedAt: "2026-12-05T00:00:00.000Z",
      },
    },
  };
  const list = vi.fn().mockResolvedValue([older, saved]);
  const load = vi.fn().mockResolvedValue(saved);
  const restoreCloudBattle = vi.fn();
  const loadCatalog = vi.fn().mockRejectedValue(new Error("Offline"));
  const session = {
    restoreCloudBattle,
    loadCatalog,
  } as unknown as SyncSession;
  const render = () => renderWorkspace(session);
  render();
  hooks.values[0] = { list, load };
  field(render(), "構築ID（空欄なら保存対戦を復元）").props.onChange?.({
    target: { value: id(50) },
  });
  button(render(), "端末の保存対戦を表示").props.onClick?.();
  await vi.waitFor(() =>
    expect(field(render(), "端末の保存対戦")).toBeDefined(),
  );
  const options = elements(field(render(), "端末の保存対戦")).filter(
    (e) => e.type === "option" && e.props.value,
  );
  expect(options.map((e) => e.props.value)).toEqual([saved.id, older.id]);
  const optionHtml = options
    .map((option) => renderToStaticMarkup(option))
    .join("");
  expect(optionHtml).not.toContain(` / ${saved.id}`);
  expect(optionHtml).toContain("/ 選出中");
  expect(optionHtml).toContain("/ 対戦中");
  expect(optionHtml).not.toContain("/ preparing");
  expect(optionHtml).not.toContain("/ active");
  field(render(), "端末の保存対戦").props.onChange?.({
    target: { value: saved.id },
  });
  expect(field(render(), "構築ID（空欄なら保存対戦を復元）").props.value).toBe(
    "",
  );
  button(render(), "開く").props.onClick?.();
  await vi.waitFor(() => expect(load).toHaveBeenCalledWith(saved.id));
  await vi.waitFor(() => expect(hooks.values[1]).toEqual(saved));
  expect(restoreCloudBattle).not.toHaveBeenCalled();
  await vi.waitFor(() =>
    expect(
      elements(render()).some(
        (element) =>
          typeof element.props.children === "string" &&
          element.props.children.includes(
            "記録された版のカタログを取得・検証できません",
          ),
      ),
    ).toBe(true),
  );
  expect(preparationGuide(render())).toBeUndefined();
  expect(text(render())).not.toContain("Offline");
  expect(editor).toEqual(initial());
});

it("終了済みの対戦状態も日本語で表示する", () => {
  const editor = initial();
  editor.battle = finishBattle(editor.battle, {
    outcome: "win",
    reason: "テスト終了",
    tags: [],
    memo: "",
    finishedAt: "2026-12-06T01:00:00.000Z",
  });
  hooks.cursor = 0;
  const html = renderToStaticMarkup(
    <BattleEditorView editor={editor} change={() => {}} species={[]} />,
  );
  expect(html).toContain("対戦状況: 終了済み");
  expect(html).not.toContain("対戦状況: finished");
  expect(html).toContain("終了: 勝ち");
  expect(html).not.toContain("終了: win");
});

it("終了済みの保存対戦も表示IDを通知する", () => {
  const base = activeSavedBattle("v", 50);
  const editor = createBattleEditor(
    finishBattle(base.editor.battle, {
      outcome: "win",
      reason: "",
      tags: [],
      memo: "",
      finishedAt: "2026-12-31T00:00:00.000Z",
    }),
  );
  const saved = { ...base, editor };
  const onBattleOpened = vi.fn();
  renderWorkspace({} as SyncSession);
  hooks.values[1] = saved;
  hooks.effects = [];
  renderWorkspace(
    {} as SyncSession,
    undefined,
    undefined,
    undefined,
    onBattleOpened,
  );
  hooks.effects[5]?.();
  expect(onBattleOpened).toHaveBeenCalledWith(saved.id);
});

it("未保存入力中は開く操作を無効にし、空IDと準備・復元の取得失敗を日本語で案内する", async () => {
  const editor = initial();
  const saved = { id: editor.battle.id, sequence: 3, editor };
  const candidate = editBattle(
    editor,
    setSelection(editor.battle, "own", editor.battle.own[0]?.id ?? "", {
      status: "selected",
      order: 1,
    }),
  );
  const load = vi.fn().mockResolvedValue(null);
  const save = vi.fn();
  const restoreCloudBattle = vi
    .fn()
    .mockRejectedValue(new Error("Restore failed"));
  const session = {
    owner: "owner",
    generation: 1,
    listLocalBattles: vi.fn().mockRejectedValue(new Error("Offline")),
    restoreCloudBattle,
  } as unknown as SyncSession;
  const render = () => renderWorkspace(session);
  render();
  hooks.values[0] = { load, save };
  hooks.values[1] = saved;
  hooks.values[12] = candidate;
  expect(openFieldset(render()).props.disabled).toBe(true);
  hooks.values[12] = null;
  expect(openFieldset(render()).props.disabled).toBe(false);
  button(render(), "開く").props.onClick?.();
  await Promise.resolve();
  expect(
    elements(render()).some(
      (e) => e.props.children === "構築IDまたは保存対戦IDを入力してください。",
    ),
  ).toBe(true);
  expect(load).not.toHaveBeenCalled();
  expect(restoreCloudBattle).not.toHaveBeenCalled();
  expect(save).not.toHaveBeenCalled();

  field(render(), "構築ID（空欄なら保存対戦を復元）").props.onChange?.({
    target: { value: editor.battle.partyId },
  });
  button(render(), "開く").props.onClick?.();
  await vi.waitFor(() =>
    expect(
      elements(render()).some(
        (e) =>
          typeof e.props.children === "string" &&
          e.props.children.includes("対戦を準備できませんでした"),
      ),
    ).toBe(true),
  );
  expect(load).not.toHaveBeenCalled();
  expect(hooks.values[1]).toBe(saved);

  field(render(), "構築ID（空欄なら保存対戦を復元）").props.onChange?.({
    target: { value: "" },
  });
  field(render(), "保存対戦ID").props.onChange?.({
    target: { value: editor.battle.id },
  });
  button(render(), "開く").props.onClick?.();
  await vi.waitFor(() =>
    expect(
      elements(render()).some(
        (e) =>
          typeof e.props.children === "string" &&
          e.props.children.includes("保存した対戦を復元できませんでした"),
      ),
    ).toBe(true),
  );
  expect(load).toHaveBeenCalledWith(editor.battle.id);
  expect(restoreCloudBattle).toHaveBeenCalledWith(editor.battle.id);
  expect(save).not.toHaveBeenCalled();
  expect(hooks.values[1]).toBe(saved);
  expect(hooks.values[12]).toBe(null);
  expect(text(render())).not.toContain("Restore failed");
  const displayed = elements(render()).find(
    (element) => element.type === BattleEditorView,
  ) as ReactElement<{ editor: typeof editor }> | undefined;
  expect(displayed?.props.editor).toBe(saved.editor);
});

it("選出途中の復元失敗は準備案内・表示段階・選出値とカタログを保持する", async () => {
  const base = initial();
  const own = base.battle.own[0];
  const opponent = base.battle.opponent[0];
  if (!own || !opponent) throw new Error("Missing members");
  const preparing = createBattleEditor(
    setSelection(
      setSelection(base.battle, "own", own.id, {
        status: "selected",
        order: 1,
      }),
      "opponent",
      opponent.id,
      { status: "selected", order: 2 },
    ),
  );
  const saved = { id: preparing.battle.id, sequence: 3, editor: preparing };
  const failedId = id(91);
  const load = vi.fn().mockResolvedValue(null);
  const save = vi.fn();
  const restoreCloudBattle = vi
    .fn()
    .mockRejectedValue(new Error("Restore failed"));
  const session = {
    owner: "owner",
    generation: 1,
    restoreCloudBattle,
  } as unknown as SyncSession;
  const species = [{ id: build.speciesId, nameJa: "試験甲" }];
  const master = {
    ...loadedMaster(preparing),
    species,
  } as unknown as BattleCatalog;
  const facts = { moves: [], abilities: [], items: [] };
  const render = () => renderWorkspace(session);
  render();
  hooks.values[0] = { load, save };
  hooks.values[1] = saved;
  hooks.values[7] = species;
  hooks.values[8] = master;
  hooks.values[9] = facts;

  const before = render();
  expectPreparation(
    before,
    "selection",
    "選出途中",
    "相手の入力と自分の選出・選出順を確認してから「対戦開始」を押します。",
  );
  const beforeView = renderedEditor(before);
  expect(beforeView.props["data-phase"]).toBe("preparing");
  expect(slotLabels(beforeView)).toHaveLength(12);
  expect(
    fieldsByLabelAll(beforeView, "選出").map((field) => field.props.value),
  ).toEqual(["selected", "selected"]);
  expect(
    fieldsByLabelAll(beforeView, "選出順").map((field) => field.props.value),
  ).toEqual([1, 2]);

  field(before, "保存対戦ID").props.onChange?.({
    target: { value: failedId },
  });
  button(render(), "開く").props.onClick?.();
  await vi.waitFor(() =>
    expect(
      elements(render()).some(
        (element) =>
          typeof element.props.children === "string" &&
          element.props.children.includes("保存した対戦を復元できませんでした"),
      ),
    ).toBe(true),
  );
  const after = render();
  expect(load).toHaveBeenCalledWith(failedId);
  expect(restoreCloudBattle).toHaveBeenCalledWith(failedId);
  expect(save).not.toHaveBeenCalled();
  expect(hooks.values[1]).toBe(saved);
  expect(hooks.values[7]).toBe(species);
  expect(hooks.values[8]).toBe(master);
  expect(hooks.values[9]).toBe(facts);
  expectPreparation(
    after,
    "selection",
    "選出途中",
    "相手の入力と自分の選出・選出順を確認してから「対戦開始」を押します。",
  );
  const afterView = renderedEditor(after);
  expect(afterView.props["data-phase"]).toBe("preparing");
  expect(slotLabels(afterView)).toHaveLength(12);
  expect(
    fieldsByLabelAll(afterView, "選出").map((field) => field.props.value),
  ).toEqual(["selected", "selected"]);
  expect(
    fieldsByLabelAll(afterView, "選出順").map((field) => field.props.value),
  ).toEqual([1, 2]);
});

it("別構築の準備後に端末読取が失敗しても表示中の対戦とカタログを保持する", async () => {
  const editor = initial();
  const saved = { id: editor.battle.id, sequence: 3, editor };
  const pending = { ...initial().battle, id: id(91) };
  const load = vi.fn().mockRejectedValue(new Error("Read failed"));
  const species = [{ id: "keep", nameJa: "既存種族" }];
  const facts = { moves: [], abilities: [], items: [] };
  const master = { species } as unknown as BattleCatalog;
  const session = {
    owner: "owner",
    generation: 1,
    listLocalBattles: vi
      .fn()
      .mockResolvedValue([{ status: "pending", payload: pending }]),
    confirmBattleStart: vi.fn().mockResolvedValue(undefined),
    loadCatalog: vi.fn().mockResolvedValue({
      dataVersion: pending.versions.dataVersion,
      master: { species: [] },
    }),
  } as unknown as SyncSession;
  const render = () => renderWorkspace(session);
  render();
  hooks.values[0] = { load, save: vi.fn() };
  hooks.values[1] = saved;
  hooks.values[7] = species;
  hooks.values[8] = master;
  hooks.values[9] = facts;
  field(render(), "構築ID（空欄なら保存対戦を復元）").props.onChange?.({
    target: { value: pending.partyId },
  });
  button(render(), "開く").props.onClick?.();
  await vi.waitFor(() =>
    expect(
      elements(render()).some(
        (e) =>
          typeof e.props.children === "string" &&
          e.props.children.includes("操作・保存に失敗しました"),
      ),
    ).toBe(true),
  );
  expect(load).toHaveBeenCalledWith(pending.id);
  expect(hooks.values[1]).toBe(saved);
  expect(hooks.values[7]).toBe(species);
  expect(hooks.values[8]).toBe(master);
  expect(hooks.values[9]).toBe(facts);
  expect(hooks.values[12]).toBe(null);
  const displayed = elements(render()).find(
    (element) => element.type === BattleEditorView,
  ) as ReactElement<{ editor: typeof editor }> | undefined;
  expect(displayed?.props.editor).toBe(saved.editor);
});

it("クラウド取得後の端末保存競合では既存の保存・競合案内と表示を維持する", async () => {
  const editor = initial();
  const saved = { id: editor.battle.id, sequence: 3, editor };
  const cloud = { ...initial().battle, id: id(91) };
  const save = vi.fn().mockRejectedValue(new Error("Local battle conflict"));
  const restoreCloudBattle = vi.fn().mockResolvedValue({
    resourceId: cloud.id,
    revision: 0,
    payload: cloud,
  });
  const session = {
    restoreCloudBattle,
    loadCatalog: vi.fn(),
  } as unknown as SyncSession;
  const render = () => renderWorkspace(session);
  render();
  hooks.values[0] = { load: vi.fn().mockResolvedValue(null), save };
  hooks.values[1] = saved;
  field(render(), "保存対戦ID").props.onChange?.({
    target: { value: cloud.id },
  });
  button(render(), "開く").props.onClick?.();
  await vi.waitFor(() =>
    expect(
      elements(render()).some(
        (e) =>
          e.props.children ===
          "操作・保存に失敗しました。未保存の入力は画面に保持しています。ID・合法性・接続・別タブとの競合を確認してください。",
      ),
    ).toBe(true),
  );
  expect(restoreCloudBattle).toHaveBeenCalledWith(cloud.id);
  expect(save).toHaveBeenCalledWith(
    cloud.id,
    null,
    expect.objectContaining({ battle: cloud }),
  );
  expect(session.loadCatalog).not.toHaveBeenCalled();
  expect(hooks.values[1]).toBe(saved);
  expect(hooks.values[12]).toBe(null);
  const displayed = elements(render()).find(
    (element) => element.type === BattleEditorView,
  ) as ReactElement<{ editor: typeof editor }> | undefined;
  expect(displayed?.props.editor).toBe(saved.editor);
});

it("開始要求の再試行で既存editorを復元し、新規保存のCASを実行しない", async () => {
  const editor = initial();
  const saved = { id: editor.battle.id, sequence: 3, editor };
  const load = vi.fn().mockResolvedValue(saved);
  const save = vi.fn();
  const session = {
    owner: "owner",
    generation: 1,
    listLocalBattles: vi
      .fn()
      .mockResolvedValue([
        { status: "pending", payload: { ...editor.battle, revision: 0 } },
      ]),
    confirmBattleStart: vi.fn().mockResolvedValue(undefined),
    loadCatalog: vi.fn().mockResolvedValue({
      dataVersion: editor.battle.versions.dataVersion,
      master: { species: [] },
    }),
  } as unknown as SyncSession;
  const render = () => renderWorkspace(session);
  render();
  hooks.values[0] = { load, save };
  field(render(), "構築ID（空欄なら保存対戦を復元）").props.onChange?.({
    target: { value: editor.battle.partyId },
  });
  button(render(), "開く").props.onClick?.();
  await vi.waitFor(() => expect(hooks.values[1]).toEqual(saved));
  expect(load).toHaveBeenCalledWith(saved.id);
  expect(save).not.toHaveBeenCalled();
  expect(
    localStorage.getItem(
      `poke-ciel-battle-start-v1:${JSON.stringify(["owner", editor.battle.partyId])}`,
    ),
  ).toBeNull();
});

it("開始保存失敗後の端末再試行でキャッシュを解除し、編集同期後も同じ構築を開始できる", async () => {
  const editor = initial();
  const next = { ...editor.battle, id: id(99) };
  const previousEditor = createBattleEditor({
    ...editor.battle,
    id: id(98),
  });
  const previous = {
    id: previousEditor.battle.id,
    sequence: 3,
    editor: previousEditor,
  };
  let synced = false;
  const save = vi
    .fn()
    .mockRejectedValueOnce(new Error("Write failed"))
    .mockImplementation(async (id, sequence, editor) => ({
      id,
      sequence: (sequence ?? -1) + 1,
      editor,
    }));
  const session = {
    owner: "owner",
    generation: 1,
    listLocalBattles: vi.fn(async () => [
      { status: "pending", payload: synced ? next : editor.battle },
    ]),
    confirmBattleStart: vi.fn(async (battle) => {
      if (synced && battle.id === editor.battle.id)
        throw new Error("Start copy mismatch after sync");
    }),
    loadCatalog: vi.fn(async () => ({
      dataVersion: editor.battle.versions.dataVersion,
      master: { species: [] },
    })),
  } as unknown as SyncSession;
  const render = () => renderWorkspace(session);
  render();
  hooks.values[0] = { load: vi.fn().mockResolvedValue(null), save };
  hooks.values[1] = previous;
  field(render(), "構築ID（空欄なら保存対戦を復元）").props.onChange?.({
    target: { value: editor.battle.partyId },
  });
  button(render(), "開く").props.onClick?.();
  await vi.waitFor(() =>
    expect(button(render(), "端末保存を再試行")).toBeDefined(),
  );
  expect(
    elements(render()).some(
      (e) =>
        typeof e.props.children === "string" &&
        e.props.children.includes("操作・保存に失敗しました"),
    ),
  ).toBe(true);
  expect(
    elements(render()).some(
      (e) =>
        typeof e.props.children === "string" &&
        e.props.children.includes("対戦を準備できませんでした"),
    ),
  ).toBe(false);
  expect(save.mock.calls[0]?.slice(0, 2)).toEqual([editor.battle.id, null]);
  expect(hooks.values[1]).toBeNull();
  const key = `poke-ciel-battle-start-v1:${JSON.stringify(["owner", editor.battle.partyId])}`;
  expect(localStorage.getItem(key)).not.toBeNull();
  button(render(), "端末保存を再試行").props.onClick?.();
  expect(save.mock.calls[1]?.slice(0, 2)).toEqual([editor.battle.id, null]);
  await vi.waitFor(() =>
    expect(hooks.values[1]).toMatchObject({ id: editor.battle.id }),
  );
  expect(localStorage.getItem(key)).toBeNull();
  const view = elements(render()).find((e) => e.type === BattleEditorView);
  const edited = {
    ...editor,
    battle: setSelection(editor.battle, "own", editor.battle.own[0]?.id ?? "", {
      status: "selected",
      order: 1,
    }),
  };
  (
    view?.props as unknown as { change: (editor: typeof edited) => void }
  ).change(edited);
  await vi.waitFor(() =>
    expect(hooks.values[1]).toMatchObject({ editor: edited }),
  );
  synced = true;
  button(render(), "開く").props.onClick?.();
  await vi.waitFor(() =>
    expect(hooks.values[1]).toMatchObject({ id: next.id }),
  );
  expect(session.confirmBattleStart).toHaveBeenLastCalledWith(next);
  expect(localStorage.getItem(key)).toBeNull();
});

it("端末一覧の空結果と読取失敗を区別し、保存済み対戦を変更しない", async () => {
  const saved = { id: initial().battle.id, sequence: 0, editor: initial() };
  const list = vi.fn().mockResolvedValue([]);
  const render = () => renderWorkspace();
  render();
  hooks.values[0] = { list };
  hooks.values[1] = saved;
  button(render(), "端末の保存対戦を表示").props.onClick?.();
  await vi.waitFor(() =>
    expect(
      elements(render()).some(
        (e) =>
          e.props.children === "このアカウントの端末保存対戦はありません。",
      ),
    ).toBe(true),
  );
  list.mockRejectedValue(new Error("Read failed"));
  button(render(), "端末の保存対戦を表示").props.onClick?.();
  await vi.waitFor(() =>
    expect(
      elements(render()).some(
        (e) =>
          typeof e.props.children === "string" &&
          e.props.children.includes("操作・保存に失敗"),
      ),
    ).toBe(true),
  );
  expect(hooks.values[1]).toEqual(saved);
});

it.each([
  false,
  true,
])("保存中の操作を最新editorへ直列適用し、失敗時は入力を保持する (failure=%s)", async (failure) => {
  const editor = initial();
  const saved = { id: editor.battle.id, sequence: 3, editor };
  let complete: () => void = () => {};
  const receipt = new Promise<void>((resolve) => {
    complete = resolve;
  });
  let failNext = failure;
  const save = vi.fn(async (id, sequence, next) => {
    await receipt;
    if (failNext) {
      failNext = false;
      throw new Error("Write failed");
    }
    return { id, sequence: sequence + 1, editor: next };
  });
  const render = () => renderWorkspace();
  render();
  hooks.values[0] = { save };
  hooks.values[1] = saved;
  hooks.values[8] = loadedMaster(editor);
  const view = () =>
    elements(render()).find(
      (e) => e.type === BattleEditorView,
    ) as ReactElement<{
      editor: typeof editor;
      dispatch: (action: (value: typeof editor) => typeof editor) => void;
    }>;
  view().props.dispatch((value) =>
    editBattle(
      value,
      setSelection(value.battle, "own", value.battle.own[0]?.id ?? "", {
        status: "selected",
        order: 1,
      }),
    ),
  );
  await vi.waitFor(() => expect(save).toHaveBeenCalledTimes(1));
  const manual = elements(render()).find(
    (e) =>
      e.type === "fieldset" &&
      elements(e).some((child) => child.type === BattleEditorView),
  );
  expect(manual?.props.disabled).toBe(false);
  view().props.dispatch((value) => moveBattleHistory(value, "undo"));
  expect(save).toHaveBeenCalledTimes(1);
  complete();
  await vi.waitFor(() => {
    if (failure) {
      expect(button(render(), "端末保存を再試行")).toBeDefined();
      expect(preparationGuide(render())).toBeUndefined();
    } else
      expect(hooks.values[1]).toMatchObject({
        sequence: 5,
        editor: { battle: editor.battle },
      });
  });
  if (failure) {
    expect(hooks.values[1]).toEqual(saved);
    button(render(), "端末保存を再試行").props.onClick?.();
    await vi.waitFor(() => {
      expect(hooks.values[1]).toMatchObject({
        sequence: 4,
        editor: { battle: editor.battle },
      });
      expect(preparationGuide(render())).toBeDefined();
    });
  }
  expect(save).toHaveBeenCalledTimes(2);
  expect(save.mock.calls[1]?.[1]).toBe(failure ? 3 : 4);
});

it.each([
  undefined,
  "create" as const,
  "finished" as const,
])("サーバー採用は端末保存完了後に競合を解消し、古い端末比較では保存しない (%s)", async (operation) => {
  const editor = initial();
  if (operation === "finished")
    editor.battle = finishBattle(editor.battle, {
      outcome: "loss",
      reason: "端末終了",
      tags: [],
      memo: "",
      finishedAt: "2026-12-06T01:00:00.000Z",
    });
  const saved = { id: editor.battle.id, sequence: 3, editor };
  const server =
    operation === "finished"
      ? { ...editor.battle, revision: 4 }
      : { ...editor.battle, status: "active" as const, revision: 4 };
  const comparison = {
    mutationId: id(90),
    operation: operation === "finished" ? undefined : operation,
    local: editor.battle,
    server: { resourceId: saved.id, revision: 4, payload: server },
    deleted: false,
    httpStatus: 200,
  };
  const load = vi.fn().mockResolvedValue(saved);
  const save = vi.fn(async (id, sequence, next) => ({
    id,
    sequence: sequence + 1,
    editor: next,
  }));
  const adoptBattleConflict = vi.fn(async (_comparison, _local, persist) => {
    await persist(server);
  });
  const session = {
    conflicts: vi.fn().mockResolvedValue([comparison]),
    adoptBattleConflict,
  } as unknown as SyncSession;
  const render = () => renderWorkspace(session);
  render();
  hooks.values[0] = { load, save: vi.fn(), adopt: save };
  hooks.values[1] = saved;
  button(render(), "この対戦の最新版と比較").props.onClick?.();
  await vi.waitFor(() =>
    expect(button(render(), "確認したサーバー版を採用")).toBeDefined(),
  );
  expect(button(render(), "確認した端末の最新編集を再送").props.disabled).toBe(
    operation === "create" || operation === "finished",
  );
  expect(button(render(), "確認したサーバー版を採用").props.disabled).toBe(
    false,
  );
  button(render(), "確認したサーバー版を採用").props.onClick?.();
  await vi.waitFor(() =>
    expect(save).toHaveBeenCalledWith(
      saved.id,
      3,
      adoptBattleEditor(editor, server),
    ),
  );
  await vi.waitFor(() =>
    expect(
      elements(render()).find((e) => e.type === "fieldset")?.props.disabled,
    ).toBe(false),
  );
  expect(hooks.values[1]).toMatchObject({
    sequence: 4,
    editor: { battle: server },
  });
  expect(editor.battle.status).toBe(
    operation === "finished" ? "finished" : "preparing",
  );
  button(render(), "この対戦の最新版と比較").props.onClick?.();
  await vi.waitFor(() =>
    expect(button(render(), "確認したサーバー版を採用")).toBeDefined(),
  );
  load.mockResolvedValue({ ...saved, sequence: 9 });
  button(render(), "確認したサーバー版を採用").props.onClick?.();
  await vi.waitFor(() =>
    expect(
      elements(render()).some(
        (e) =>
          typeof e.props.children === "string" &&
          e.props.children.includes("操作・保存に失敗"),
      ),
    ).toBe(true),
  );
  expect(save).toHaveBeenCalledTimes(1);
  expect(adoptBattleConflict).toHaveBeenCalledTimes(1);
});

it("準備中のクラウド競合比較中は準備案内を隠し、解消後に再表示する", async () => {
  const editor = initial();
  const saved = { id: editor.battle.id, sequence: 3, editor };
  const server = { ...editor.battle, revision: 4 };
  const comparison = {
    mutationId: id(90),
    local: editor.battle,
    server: { resourceId: saved.id, revision: 4, payload: server },
    deleted: false,
    httpStatus: 200,
  };
  const load = vi.fn().mockResolvedValue(saved);
  const adopt = vi.fn(async (battleId, sequence, next) => ({
    id: battleId,
    sequence: sequence + 1,
    editor: next,
  }));
  const session = {
    conflicts: vi.fn().mockResolvedValue([comparison]),
    adoptBattleConflict: vi.fn(async (_comparison, _local, persist) => {
      await persist(server);
    }),
  } as unknown as SyncSession;
  const render = () => renderWorkspace(session);
  render();
  hooks.values[0] = { load, adopt };
  hooks.values[1] = saved;
  hooks.values[8] = loadedMaster(editor);
  const nextSelection =
    "相手の入力と自分の選出・選出順を確認してから「対戦開始」を押します。";
  expectPreparation(render(), "selection", "選出途中", nextSelection);

  button(render(), "この対戦の最新版と比較").props.onClick?.();
  await vi.waitFor(() =>
    expect(button(render(), "確認したサーバー版を採用")).toBeDefined(),
  );
  expect(
    elements(render()).some(
      (element) => element.props["aria-label"] === "比較したサーバーの対戦",
    ),
  ).toBe(true);
  expect(preparationGuide(render())).toBeUndefined();

  button(render(), "確認したサーバー版を採用").props.onClick?.();
  await vi.waitFor(() => {
    expect(hooks.values[1]).toMatchObject({ sequence: 4 });
    expect(preparationGuide(render())).toBeDefined();
  });
  expectPreparation(render(), "selection", "選出途中", nextSelection);
});

it("開始時コピーが異なる競合では採用・再送を無効にし、保存内容と比較を保持する", async () => {
  const editor = initial();
  const saved = { id: editor.battle.id, sequence: 3, editor };
  const comparison = {
    mutationId: id(90),
    local: editor.battle,
    server: {
      resourceId: saved.id,
      revision: 4,
      payload: {
        ...editor.battle,
        revision: 4,
        startedAt: "2026-12-05T00:00:00.000Z",
      },
    },
    deleted: false,
    httpStatus: 200,
  };
  const adopt = vi.fn();
  const session = {
    conflicts: vi.fn().mockResolvedValue([comparison]),
    adoptBattleConflict: vi.fn(),
    retryBattleConflict: vi.fn(),
  } as unknown as SyncSession;
  const render = () => renderWorkspace(session);
  render();
  hooks.values[0] = { adopt };
  hooks.values[1] = saved;
  button(render(), "この対戦の最新版と比較").props.onClick?.();
  await vi.waitFor(() =>
    expect(button(render(), "確認したサーバー版を採用").props.disabled).toBe(
      true,
    ),
  );
  expect(button(render(), "確認した端末の最新編集を再送").props.disabled).toBe(
    true,
  );
  expect(
    elements(render()).some(
      (e) =>
        e.type === "output" &&
        String(e.props.children).includes("開始時コピーが異なる"),
    ),
  ).toBe(true);
  expect(hooks.values[1]).toEqual(saved);
  expect(adopt).not.toHaveBeenCalled();
  expect(session.adoptBattleConflict).not.toHaveBeenCalled();
  expect(session.retryBattleConflict).not.toHaveBeenCalled();
});

it.each([
  false,
  true,
])("採用保存失敗後は原本と比較を保持し、採用全体を再試行する (finished=%s)", async (finished) => {
  const editor = initial();
  if (finished)
    editor.battle = finishBattle(editor.battle, {
      outcome: "loss",
      reason: "端末終了",
      tags: [],
      memo: "",
      finishedAt: "2026-12-06T01:00:00.000Z",
    });
  const saved = { id: editor.battle.id, sequence: 3, editor };
  const server = { ...editor.battle, revision: 4 };
  const comparison = {
    mutationId: id(90),
    local: editor.battle,
    server: { resourceId: saved.id, revision: 4, payload: server },
    deleted: false,
    httpStatus: 200,
  };
  const adopt = vi
    .fn()
    .mockRejectedValueOnce(new Error("Write failed"))
    .mockResolvedValue({
      ...saved,
      sequence: 4,
      editor: adoptBattleEditor(editor, server),
    });
  const save = vi.fn();
  const resolved = vi.fn();
  const adoptBattleConflict = vi.fn(async (_comparison, _local, persist) => {
    await persist(server);
    resolved();
  });
  const session = {
    conflicts: vi.fn().mockResolvedValue([comparison]),
    adoptBattleConflict,
  } as unknown as SyncSession;
  const render = () => renderWorkspace(session);
  render();
  hooks.values[0] = { load: vi.fn().mockResolvedValue(saved), save, adopt };
  hooks.values[1] = saved;
  button(render(), "この対戦の最新版と比較").props.onClick?.();
  await vi.waitFor(() =>
    expect(button(render(), "確認したサーバー版を採用")).toBeDefined(),
  );
  button(render(), "確認したサーバー版を採用").props.onClick?.();
  await vi.waitFor(() =>
    expect(
      elements(render()).some(
        (e) =>
          typeof e.props.children === "string" &&
          e.props.children.includes("操作・保存に失敗"),
      ),
    ).toBe(true),
  );
  expect(hooks.values[1]).toEqual(saved);
  expect(resolved).not.toHaveBeenCalled();
  expect(
    elements(render()).find((e) => e.type === "fieldset")?.props.disabled,
  ).toBe(false);
  expect(
    elements(render()).some((e) => e.props.children === "端末保存を再試行"),
  ).toBe(false);
  button(render(), "確認したサーバー版を採用").props.onClick?.();
  await vi.waitFor(() => expect(resolved).toHaveBeenCalledTimes(1));
  expect(adoptBattleConflict).toHaveBeenCalledTimes(2);
  expect(adopt).toHaveBeenCalledTimes(2);
  expect(save).not.toHaveBeenCalled();
  expect(hooks.values[1]).toMatchObject({
    sequence: 4,
    editor: { battle: server },
  });
});

it("競合の再送は確認した最新端末編集を使い、別タブの変更後は再比較を要求する", async () => {
  const editor = initial();
  const saved = { id: editor.battle.id, sequence: 3, editor };
  const comparison = {
    mutationId: id(90),
    local: editor.battle,
    server: {
      resourceId: saved.id,
      revision: 2,
      payload: { ...editor.battle, revision: 2 },
    },
    deleted: false,
    httpStatus: 200,
  };
  const load = vi.fn().mockResolvedValue(saved);
  const retryBattleConflict = vi.fn().mockResolvedValue(undefined);
  const session = {
    conflicts: vi.fn().mockResolvedValue([comparison]),
    retryBattleConflict,
  } as unknown as SyncSession;
  const render = () => renderWorkspace(session);
  render();
  hooks.values[0] = { load };
  hooks.values[1] = saved;
  const before = structuredClone(editor);
  button(render(), "この対戦の最新版と比較").props.onClick?.();
  await vi.waitFor(() =>
    expect(button(render(), "確認した端末の最新編集を再送")).toBeDefined(),
  );
  button(render(), "確認した端末の最新編集を再送").props.onClick?.();
  await vi.waitFor(() =>
    expect(retryBattleConflict).toHaveBeenCalledWith(comparison, editor.battle),
  );
  expect(editor).toEqual(before);
  await vi.waitFor(() =>
    expect(
      elements(render()).find((e) => e.type === "fieldset")?.props.disabled,
    ).toBe(false),
  );
  button(render(), "この対戦の最新版と比較").props.onClick?.();
  await vi.waitFor(() =>
    expect(button(render(), "確認した端末の最新編集を再送")).toBeDefined(),
  );
  load.mockResolvedValue({ ...saved, sequence: 4 });
  button(render(), "確認した端末の最新編集を再送").props.onClick?.();
  await vi.waitFor(() =>
    expect(
      elements(render()).some(
        (e) =>
          typeof e.props.children === "string" &&
          e.props.children.includes("操作・保存に失敗"),
      ),
    ).toBe(true),
  );
  expect(retryBattleConflict).toHaveBeenCalledTimes(1);
  expect(editor).toEqual(before);
});

it("計算対象を切り替えると場と双方の技行を連動させ、対戦内容は変更しない", () => {
  let editor = twoSideMembers();
  const master = targetCatalog();
  const before = structuredClone(editor);
  const render = () => {
    hooks.cursor = 0;
    return BattleEditorView({
      editor,
      change: (next) => {
        editor = next;
      },
      species: master.species,
      master,
    });
  };
  const previewDescription = (input: unknown) => {
    const preview = BattlefieldPreview(targetUi(input).preview);
    return {
      label: preview.props["aria-label"],
      headings: elements(preview)
        .filter((entry) => entry.type === "h4")
        .map(text),
      actual: elements(preview)
        .filter(
          (entry) => entry.type === "p" && text(entry).startsWith("実際の場: "),
        )
        .map(text),
    };
  };
  const rows = (
    targets: Parameters<typeof BattleCalculation>[0]["targets"],
  ) => {
    const calculated = battleCalculations(
      master,
      editor.battle,
      opponentBaseline(master, editor.battle, targets.opponent),
      false,
      targets,
    );
    return {
      own: [
        ...new Set(
          calculated
            .filter((row) => row.side === "own")
            .map((row) => row.moveId),
        ),
      ],
      opponent: [
        ...new Set(
          calculated
            .filter((row) => row.side === "opponent")
            .map((row) => row.moveId),
        ),
      ],
    };
  };

  let tree = render();
  const initial = targetUi(tree).calculation.targets;
  expect(initial).toEqual({ own: id(22), opponent: id(41) });
  expect(previewFrames(tree).map((e) => e.props.name)).toEqual([
    "自分甲",
    "相手甲",
  ]);
  expect(previewDescription(tree)).toEqual({
    label: "実際の場",
    headings: ["自分の場", "相手の場"],
    actual: [],
  });
  expect(rows(initial)).toEqual({ own: ["tackle"], opponent: ["tackle"] });

  clickTarget(render(), "2: 自分乙");
  tree = render();
  const ownTargets = targetUi(tree).calculation.targets;
  expect(ownTargets).toEqual({ own: id(40), opponent: id(41) });
  expect(previewFrames(tree).map((e) => e.props.name)).toEqual([
    "自分乙",
    "相手甲",
  ]);
  expect(previewFrames(tree).map((e) => e.props.form)).toEqual([
    "ownbeta",
    "oppalpha",
  ]);
  expect(previewFrames(tree)[0]?.props.hp).toMatchObject({
    maxHp: 155,
    state: { currentHp: { kind: "exact", value: 102 } },
  });
  expect(previewDescription(tree)).toEqual({
    label: "計算対象の場",
    headings: ["自分の計算対象", "相手の計算対象"],
    actual: ["実際の場: 自分甲"],
  });
  expect(rows(ownTargets)).toEqual({
    own: ["bodyslam"],
    opponent: ["tackle"],
  });

  clickTarget(render(), "2: 相手乙");
  tree = render();
  const opponentTargets = targetUi(tree).calculation.targets;
  expect(opponentTargets).toEqual({ own: id(40), opponent: id(42) });
  expect(previewFrames(tree).map((e) => e.props.name)).toEqual([
    "自分乙",
    "相手乙",
  ]);
  expect(previewFrames(tree)[1]?.props.hp).toMatchObject({
    maxHp: 155,
    state: { currentHp: { kind: "exact", value: 104 } },
  });
  expect(previewDescription(tree)).toEqual({
    label: "計算対象の場",
    headings: ["自分の計算対象", "相手の計算対象"],
    actual: ["実際の場: 自分甲", "実際の場: 相手甲"],
  });
  expect(rows(opponentTargets)).toEqual({
    own: ["bodyslam"],
    opponent: ["bodyslam"],
  });
  expect(button(tree, "元に戻す").props.disabled).toBe(true);
  expect(editor).toEqual(before);

  const actualState = elements(tree).find(
    (entry) => entry.type === BattleStateFields,
  ) as ReactElement<Parameters<typeof BattleStateFields>[0]>;
  actualState.props.change({
    ...actualState.props.state,
    pokemon: actualState.props.state.pokemon.map((row, index) =>
      index === 0 ? { ...row, maxHp: 156 } : row,
    ),
  });
  tree = render();
  expect(targetUi(tree).calculation.targets).toEqual({
    own: id(40),
    opponent: id(42),
  });
  expect(previewFrames(tree).map((entry) => entry.props.name)).toEqual([
    "自分乙",
    "相手乙",
  ]);
  button(tree, "元に戻す").props.onClick?.();
  tree = render();
  expect(targetUi(tree).calculation.targets).toEqual({
    own: id(40),
    opponent: id(42),
  });
  expect(editor.battle).toEqual(before.battle);

  const emptyActualBattle = structuredClone(editor.battle);
  if (!emptyActualBattle.latest) throw new Error("Missing latest state");
  emptyActualBattle.latest.activeSlots.own = [];
  const emptyActual = BattlefieldPreview({
    battle: emptyActualBattle,
    species: master.species,
    targets: { own: id(40), opponent: id(42) },
  });
  expect(
    elements(emptyActual)
      .filter(
        (entry) => entry.type === "p" && text(entry).startsWith("実際の場: "),
      )
      .map(text),
  ).toEqual(["実際の場: 未選択", "実際の場: 相手甲"]);
});

it("を場に出すとその側の計算対象と場の表示を更新する", () => {
  let editor = twoSideMembers();
  const master = targetCatalog();
  const render = () => {
    hooks.cursor = 0;
    return BattleEditorView({
      editor,
      change: (next) => {
        editor = next;
      },
      species: master.species,
      master,
    });
  };

  button(render(), "自分乙を場に出す").props.onClick?.();
  let tree = render();
  expect(editor.battle.latest?.activeSlots.own).toEqual([id(40)]);
  expect(targetUi(tree).calculation.targets).toEqual({
    own: id(40),
    opponent: id(41),
  });
  expect(previewFrames(tree).map((e) => e.props.name)).toEqual([
    "自分乙",
    "相手甲",
  ]);
  expect(editor.undo).toHaveLength(1);

  button(tree, "相手乙を場に出す").props.onClick?.();
  tree = render();
  expect(editor.battle.latest?.activeSlots.opponent).toEqual([id(42)]);
  expect(targetUi(tree).calculation.targets).toEqual({
    own: id(40),
    opponent: id(42),
  });
  expect(previewFrames(tree).map((e) => e.props.name)).toEqual([
    "自分乙",
    "相手乙",
  ]);
  expect(editor.undo).toHaveLength(2);

  clickTarget(tree, "2: 自分乙");
  button(tree, "元に戻す").props.onClick?.();
  tree = render();
  expect(editor.battle.latest?.activeSlots.opponent).toEqual([id(41)]);
  expect(targetUi(tree).calculation.targets).toEqual({
    own: id(40),
    opponent: id(41),
  });
  expect(previewFrames(tree).map((e) => e.props.name)).toEqual([
    "自分乙",
    "相手甲",
  ]);
  expect(previewFrames(tree).map((e) => e.props.hp?.state.currentHp)).toEqual([
    { kind: "exact", value: 102, full: false, fainted: false },
    { kind: "exact", value: 103, full: false, fainted: false },
  ]);

  button(tree, "元に戻す").props.onClick?.();
  tree = render();
  expect(editor.battle.latest?.activeSlots.own).toEqual([id(22)]);
  expect(targetUi(tree).calculation.targets).toEqual({
    own: id(40),
    opponent: id(41),
  });
  expect(previewFrames(tree).map((e) => e.props.name)).toEqual([
    "自分乙",
    "相手甲",
  ]);
  expect(previewFrames(tree).map((e) => e.props.hp?.state.currentHp)).toEqual([
    { kind: "exact", value: 102, full: false, fainted: false },
    { kind: "exact", value: 103, full: false, fainted: false },
  ]);

  button(tree, "やり直す").props.onClick?.();
  tree = render();
  expect(targetUi(tree).calculation.targets).toEqual({
    own: id(40),
    opponent: id(41),
  });
  expect(previewFrames(tree).map((e) => e.props.name)).toEqual([
    "自分乙",
    "相手甲",
  ]);
  expect(previewFrames(tree).map((e) => e.props.hp?.state.currentHp)).toEqual([
    { kind: "exact", value: 102, full: false, fainted: false },
    { kind: "exact", value: 103, full: false, fainted: false },
  ]);

  button(tree, "やり直す").props.onClick?.();
  tree = render();
  expect(targetUi(tree).calculation.targets).toEqual({
    own: id(40),
    opponent: id(42),
  });
  expect(previewFrames(tree).map((e) => e.props.name)).toEqual([
    "自分乙",
    "相手乙",
  ]);
  expect(previewFrames(tree).map((e) => e.props.hp?.state.currentHp)).toEqual([
    { kind: "exact", value: 102, full: false, fainted: false },
    { kind: "exact", value: 104, full: false, fainted: false },
  ]);
});

it("カタログ未取得時も手動の場変更とUndo/Redoに表示対象を追従させる", () => {
  let editor = twoSideMembers();
  const species = targetCatalog().species;
  const render = () => {
    hooks.cursor = 0;
    return BattleEditorView({
      editor,
      change: (next) => {
        editor = next;
      },
      species,
    });
  };
  const preview = (input: unknown) => {
    const field = elements(input).find(
      (entry) => entry.type === BattlefieldPreview,
    );
    if (!field) throw new Error("Missing battlefield preview");
    return BattlefieldPreview(
      field.props as Parameters<typeof BattlefieldPreview>[0],
    );
  };
  const names = (input: unknown) =>
    elements(preview(input))
      .filter((entry) => entry.type === PokemonFrame)
      .map((entry) => entry.props.name);

  let tree = render();
  expect(preview(tree).props["aria-label"]).toBe("実際の場");
  expect(names(tree)).toEqual(["自分甲", "相手甲"]);

  button(tree, "自分乙を場に出す").props.onClick?.();
  tree = render();
  expect(names(tree)).toEqual(["自分乙", "相手甲"]);

  button(tree, "元に戻す").props.onClick?.();
  tree = render();
  expect(names(tree)).toEqual(["自分甲", "相手甲"]);

  button(tree, "やり直す").props.onClick?.();
  tree = render();
  expect(names(tree)).toEqual(["自分乙", "相手甲"]);
});

it("計算対象を選んだ後にカタログが失われると同じ対戦でも実際の場へ戻す", () => {
  let editor = twoSideMembers();
  const master = targetCatalog();
  let available: BattleCatalog | undefined = master;
  const render = () => {
    hooks.cursor = 0;
    return BattleEditorView({
      editor,
      change: (next) => {
        editor = next;
      },
      species: master.species,
      ...(available ? { master: available } : {}),
    });
  };
  const preview = (input: unknown) => {
    const field = elements(input).find(
      (entry) => entry.type === BattlefieldPreview,
    );
    if (!field) throw new Error("Missing battlefield preview");
    return BattlefieldPreview(
      field.props as Parameters<typeof BattlefieldPreview>[0],
    );
  };
  const frames = (input: unknown) =>
    elements(preview(input)).filter((entry) => entry.type === PokemonFrame);

  clickTarget(render(), "2: 自分乙");
  let tree = render();
  expect(preview(tree).props["aria-label"]).toBe("計算対象の場");
  expect(frames(tree).map((entry) => entry.props.name)).toEqual([
    "自分乙",
    "相手甲",
  ]);

  available = undefined;
  tree = render();
  expect(preview(tree).props["aria-label"]).toBe("実際の場");
  expect(frames(tree).map((entry) => entry.props.name)).toEqual([
    "自分甲",
    "相手甲",
  ]);
  expect(frames(tree).map((entry) => entry.props.hp?.state.currentHp)).toEqual([
    { kind: "exact", value: 101, full: false, fainted: false },
    { kind: "exact", value: 103, full: false, fainted: false },
  ]);
});

it("計算対象のメンバーを置換すると旧対象の表示と比較を閉じる", () => {
  let editor = twoSideMembers();
  const master = targetCatalog();
  const render = () => {
    hooks.cursor = 0;
    return BattleEditorView({
      editor,
      change: (next) => {
        editor = next;
      },
      species: master.species,
      master,
    });
  };

  clickTarget(render(), "2: 自分乙");
  clickTarget(render(), "2: 相手乙");
  expect(targetUi(render()).calculation.targets).toEqual({
    own: id(40),
    opponent: id(42),
  });

  editor.battle = setOpponent(editor.battle, 1, "oppalpha", id(43));
  let tree = render();
  const calculation = targetUi(tree).calculation;
  expect(calculation.targets).toEqual({ own: id(40), opponent: "" });
  expect(previewFrames(tree).map((e) => e.props.name)).toEqual([
    "自分乙",
    "未知のポケモン",
  ]);
  const calculationTree = BattleCalculation(calculation);
  expect(
    elements(calculationTree).some(
      (e) =>
        e.type === "p" &&
        text(e.props.children) ===
          "計算対象を選んでください。準備中も計算できます。",
    ),
  ).toBe(true);
  expect(
    elements(calculationTree).some((e) => typeof e.type === "function"),
  ).toBe(false);

  button(calculationTree, "1: 自分甲").props.onClick?.();
  tree = render();
  expect(targetUi(tree).calculation.targets).toEqual({
    own: id(22),
    opponent: "",
  });
  expect(previewFrames(tree).map((e) => e.props.name)).toEqual([
    "自分甲",
    "未知のポケモン",
  ]);
});

it("計算対象を選択済みでも計算できる技がなければ不足を案内する", () => {
  const source = initial();
  const own = source.battle.own[0];
  if (!own?.startBuild) throw new Error("Missing own member");
  own.startBuild.moves = [];
  const editor = createBattleEditor(source.battle);
  const view = calculationView(editor, calculationCatalog());
  const output = text(
    view.renderResults(view.actualResults(view.renderComparison())),
  );
  expect(output).toContain("計算できる技がありません。");
  expect(output).toContain("相手の判明技を入力");
  expect(output).toContain("「相手の全習得技を展開」を有効にしてください。");
  expect(output).not.toContain("計算する自分と相手の対象を選んでください。");
});

it("計算入力の検査失敗は確認先と保持を案内し、修正後に再計算する", () => {
  const editor = initial();
  const before = structuredClone(editor);
  const view = calculationView(editor, calculationCatalog());
  let comparison = view.renderComparison();
  const level = field(comparison, "レベル");
  expect(level.props.value).toBe(50);
  level.props.onChange?.({ target: { value: "" } });
  comparison = view.renderComparison();
  let output = text(view.renderResults(view.actualResults(comparison)));
  expect(output).toContain("計算入力を確認してください。");
  expect(output).toContain("相手のレベル・配分などを確認してください。");
  expect(output).toContain("対戦の入力は保持しています。");
  expect(output).not.toMatch(/Invalid|level|minimum/i);
  expect(editor).toEqual(before);

  field(comparison, "レベル").props.onChange?.({ target: { value: "50" } });
  comparison = view.renderComparison();
  output = text(view.renderResults(view.actualResults(comparison)));
  expect(output).toContain("計算中");
  expect(output).toContain("試験技");
  expect(output).not.toContain("計算入力を確認してください。");
  expect(editor).toEqual(before);
});

it("Worker失敗時は入力を保持して再計算経路を案内する", async () => {
  const editor = initial();
  const before = structuredClone(editor);
  const view = calculationView(editor, calculationCatalog());
  const results = view.actualResults(view.renderComparison());
  const renderResults = () => view.renderResults(results);
  renderResults();
  matchupWorker.start.mockImplementation(() => {
    throw new Error("Worker unavailable");
  });
  hooks.effects.at(-1)?.();
  await vi.waitFor(() =>
    expect(text(renderResults())).toContain("計算できませんでした。"),
  );
  const output = text(renderResults());
  expect(output).toContain("対戦の入力は保持しています。");
  expect(output).toContain(
    "「相手の全習得技を展開」を切り替えるか、状態を変更して再試行",
  );
  expect(output).not.toContain("計算対象を選び直");
  expect(output).not.toContain("未対応・候補を除外しません");
  expect(editor).toEqual(before);
});

it("正常完了した未対応結果は操作失敗と区別し、内部IDを表示しない", async () => {
  const editor = initial();
  const before = structuredClone(editor);
  const view = calculationView(editor, calculationCatalog(false));
  const results = view.actualResults(view.renderComparison());
  const renderResults = () => view.renderResults(results);
  renderResults();
  matchupWorker.start.mockImplementation(() => ({
    run: async (requests: readonly unknown[]) => ({
      status: "completed" as const,
      results: requests.map(() => ({
        status: "unsupported" as const,
        versions: editor.battle.versions,
        reason: "internal-unsupported-id",
      })),
      total: requests.length,
    }),
    cancel: vi.fn(),
    dispose: vi.fn(),
  }));
  hooks.effects.at(-1)?.();
  await vi.waitFor(() =>
    expect(text(renderResults())).toContain("未対応・候補を除外しません"),
  );
  const output = text(renderResults());
  expect(output).toContain("名称不明");
  expect(output).not.toContain("計算できませんでした。");
  expect(output).not.toContain("internal-unsupported-id");
  expect(output).not.toContain(build.speciesId);
  expect(output).not.toContain("synthetic");
  expect(editor).toEqual(before);
});

it("計算対象変更後は旧範囲を消して計算中を示し、失敗時は旧値なしでalertを出す", async () => {
  const editor = twoSideMembers();
  const view = calculationView(editor, targetCatalog(), [
    "1: 自分甲",
    "1: 相手甲",
  ]);
  mockWorkerResults(() => calculationResult(editor));
  let results = view.actualResults(view.renderComparison());
  const render = () => view.renderResults(results);
  render();
  hooks.effects.at(-1)?.();
  await vi.waitFor(() => expect(text(render())).toContain("120–340"));
  button(view.renderBattle(), "2: 自分乙").props.onClick?.();
  results = view.actualResults(view.renderComparison());
  const pending = render();
  expect(text(pending)).not.toContain("120–340");
  expect(text(pending)).toContain("計算中");
  expect(alertText(pending)).toBe("");
  const partial = calculationResult(editor, [560, 780]);
  matchupWorker.start.mockImplementation(() => ({
    run: async (requests: readonly unknown[]) => ({
      status: "failed" as const,
      results: [partial],
      total: requests.length,
    }),
    cancel: vi.fn(),
    dispose: vi.fn(),
  }));
  hooks.effects.at(-1)?.();
  const running = render();
  expect(text(running)).toContain("計算中");
  expect(alertText(running)).toBe("");
  await vi.waitFor(() => expect(text(render())).toContain("再試行"));
  const failed = render();
  expect(text(failed)).not.toContain("120–340");
  expect(text(failed)).not.toContain("560–780");
  expect(text(failed)).not.toContain("計算中");
  expect(alertText(failed)).toContain("計算できませんでした。");
});

it("カタログ参照が変わった場合は同じ入力でも旧範囲を消して計算中にする", async () => {
  const editor = twoSideMembers();
  const master = targetCatalog();
  const view = calculationView(editor, master, ["1: 自分甲", "1: 相手甲"]);
  mockWorkerResults(() => calculationResult(editor));
  const render = () =>
    view.renderResults(view.actualResults(view.renderComparison()));
  render();
  hooks.effects.at(-1)?.();
  await vi.waitFor(() => expect(text(render())).toContain("120–340"));

  view.setMaster({ ...master });
  const pending = render();
  expect(text(pending)).not.toContain("120–340");
  expect(text(pending)).toContain("計算中");
  expect(alertText(pending)).toBe("");
});

it("計算対象の変更後、新しい要求に対応する与被範囲を技行へ表示する", async () => {
  const editor = twoSideMembers();
  const view = calculationView(editor, targetCatalog(), [
    "1: 自分甲",
    "1: 相手甲",
  ]);
  const batches: unknown[][] = [];
  mockWorkerResults(
    (request) =>
      calculationResult(
        editor,
        calculationRange((request as { payload: Context }).payload),
      ),
    batches,
  );
  let results = view.actualResults(view.renderComparison());
  const render = () => view.renderResults(results);
  render();
  hooks.effects.at(-1)?.();
  await vi.waitFor(() => expect(text(render())).toContain("120–340"));
  expect(damageRows(render())).toEqual([
    ["与ダメージ", "試験技一", "通常", "120–340"],
    ["与ダメージ", "試験技一", "急所", "120–340"],
    ["被ダメージ", "試験技一", "通常", "12–34"],
    ["被ダメージ", "試験技一", "急所", "12–34"],
  ]);

  button(view.renderBattle(), "2: 自分乙").props.onClick?.();
  results = view.actualResults(view.renderComparison());
  const pending = render();
  expect(text(pending)).not.toContain("120–340");
  expect(text(pending)).not.toContain("12–34");
  expect(text(pending)).toContain("計算中");
  expect(alertText(pending)).toBe("");
  hooks.effects.at(-1)?.();
  await vi.waitFor(() => expect(text(render())).toContain("560–780"));
  expect(damageRows(render())).toEqual([
    ["与ダメージ", "試験技二", "通常", "560–780"],
    ["与ダメージ", "試験技二", "急所", "560–780"],
    ["被ダメージ", "試験技一", "通常", "56–78"],
    ["被ダメージ", "試験技一", "急所", "56–78"],
  ]);
  expect(
    (batches[1] ?? []).map((request) => {
      const { attacker, defender, moveId, critical } = (
        request as { payload: Context }
      ).payload;
      return [attacker.speciesId, defender.speciesId, moveId, critical];
    }),
  ).toEqual([
    ["ownbeta", "oppalpha", "bodyslam", false],
    ["ownbeta", "oppalpha", "bodyslam", true],
    ["oppalpha", "ownbeta", "tackle", false],
    ["oppalpha", "ownbeta", "tackle", true],
  ]);
});

it("判明技の変更後、旧範囲を消して変更後の技行に対応する範囲を表示する", async () => {
  const editor = twoSideMembers();
  const view = calculationView(editor, targetCatalog(), [
    "1: 自分甲",
    "1: 相手甲",
  ]);
  const batches: unknown[][] = [];
  mockWorkerResults(
    (request) =>
      calculationResult(
        editor,
        calculationRange((request as { payload: Context }).payload),
      ),
    batches,
  );
  let results = view.actualResults(view.renderComparison());
  const render = () => view.renderResults(results);
  render();
  hooks.effects.at(-1)?.();
  await vi.waitFor(() => expect(text(render())).toContain("12–34"));

  const opponent = editor.battle.opponent[0];
  if (!opponent) throw new Error("Missing opponent");
  editor.battle = revealBattleInfo(editor.battle, {
    ...opponent.revealed,
    moves: [showdownIdSchema.parse("bodyslam")],
  });
  results = view.actualResults(view.renderComparison());
  const pending = render();
  expect(text(pending)).not.toContain("120–340");
  expect(text(pending)).not.toContain("12–34");
  expect(text(pending)).toContain("計算中");
  expect(alertText(pending)).toBe("");
  hooks.effects.at(-1)?.();
  await vi.waitFor(() => expect(text(render())).toContain("56–78"));
  expect(damageRows(render())).toEqual([
    ["与ダメージ", "試験技一", "通常", "120–340"],
    ["与ダメージ", "試験技一", "急所", "120–340"],
    ["被ダメージ", "試験技二", "通常", "56–78"],
    ["被ダメージ", "試験技二", "急所", "56–78"],
  ]);
  expect(
    (batches[1] ?? []).map((request) => {
      const { attacker, defender, moveId, critical } = (
        request as { payload: Context }
      ).payload;
      return [attacker.speciesId, defender.speciesId, moveId, critical];
    }),
  ).toEqual([
    ["ownalpha", "oppalpha", "tackle", false],
    ["ownalpha", "oppalpha", "tackle", true],
    ["oppalpha", "ownalpha", "bodyslam", false],
    ["oppalpha", "ownalpha", "bodyslam", true],
  ]);
});

it("仮想状態変更後は旧結果を隠して計算中となり、新しい仮想結果へ切り替わる", async () => {
  let editor = twoSideMembers();
  const latest = editor.battle.latest;
  if (!latest) throw new Error("Missing latest state");
  editor = compareBattleState(editor, latest);
  const master = targetCatalog();
  const labels = ["1: 自分甲", "1: 相手甲"] as const;
  const batches: unknown[][] = [];
  mockWorkerResults((request) => {
    const context = (request as { payload: Context }).payload;
    return calculationResult(
      editor,
      context.weather === "sun" ? [560, 780] : [120, 340],
    );
  }, batches);
  let view = calculationView(editor, master, labels);
  let results = view.virtualResults(view.renderComparison());
  const render = () => view.renderResults(results);
  render();
  hooks.effects.at(-1)?.();
  await vi.waitFor(() => expect(text(render())).toContain("120–340"));

  const virtual = editor.virtual;
  if (!virtual) throw new Error("Missing virtual state");
  const fields = BattleStateFields({
    state: virtual,
    battle: editor.battle,
    species: [],
    change: (state) => {
      editor = compareBattleState(editor, state);
      return true;
    },
  });
  field(fields, "天候").props.onChange?.({ target: { value: "sun" } });
  expect(editor.virtual?.weather).toBe("sun");
  expect(editor.battle.latest?.weather).toBeNull();

  view = calculationView(editor, master, labels);
  results = view.virtualResults(view.renderComparison());
  const pending = render();
  expect(text(pending)).not.toContain("120–340");
  expect(text(pending)).toContain("計算中");
  expect(alertText(pending)).toBe("");
  hooks.effects.at(-1)?.();
  await vi.waitFor(() => expect(text(render())).toContain("560–780"));
  expect(text(render())).not.toContain("120–340");
  expect(
    (batches[1] ?? []).map(
      (request) => (request as { payload: Context }).payload.weather,
    ),
  ).toEqual(["sun", "sun", "sun", "sun"]);
  expect(editor.battle.latest?.weather).toBeNull();
});

it("未検証成功の警告を保持し、未対応では旧範囲を消して候補除外なしを表示する", async () => {
  const editor = initial();
  const view = calculationView(editor, calculationCatalog());
  mockWorkerResults(() => calculationResult(editor, [56, 78], false));
  let results = view.actualResults(view.renderComparison());
  const render = () => view.renderResults(results);
  render();
  hooks.effects.at(-1)?.();
  await vi.waitFor(() => expect(text(render())).toContain("未検証"));
  const completed = render();
  expect(text(completed)).toContain("56–78");
  expect(alertText(completed)).toContain("未検証の条件を含みます。");
  const comparison = view.renderComparison();
  field(comparison, "レベル").props.onChange?.({ target: { value: "49" } });
  results = view.actualResults(view.renderComparison());
  render();
  mockWorkerResults(() => calculationResult(editor, "unsupported"));
  hooks.effects.at(-1)?.();
  await vi.waitFor(() => expect(text(render())).toContain("除外しません"));
  const unsupported = render();
  expect(text(unsupported)).not.toContain("56–78");
});

it("HP入力は不明を保持し、正確値と割合値を別契約として渡す", () => {
  const editor = initial();
  const state = editor.battle.latest as BattleState;
  const change = vi.fn();
  let tree = BattleStateFields({
    state,
    change,
    battle: editor.battle,
    species: [],
  });
  expect(
    elements(tree).some((e) => e.type === "input" && e.props.value === 100),
  ).toBe(false);
  field(tree, "最大HP").props.onChange?.({ target: { value: "100" } });
  expect(change.mock.lastCall?.[0].pokemon[0].maxHp).toBe(100);
  field(tree, "正確HP").props.onChange?.({ target: { value: "0" } });
  expect(change.mock.lastCall?.[0].pokemon[0].state.currentHp).toEqual({
    kind: "exact",
    value: 0,
    full: null,
    fainted: null,
  });
  field(tree, "割合HP（%）").props.onChange?.({ target: { value: "100" } });
  expect(change.mock.lastCall?.[0].pokemon[0].state.currentHp).toEqual({
    kind: "rounded-percent",
    value: 100,
    full: null,
    fainted: null,
  });
  tree = BattleStateFields({
    state: {
      ...state,
      pokemon: state.pokemon.map((row) => ({
        ...row,
        maxHp: 100,
        state: {
          ...row.state,
          currentHp: { kind: "exact", value: 10, full: null, fainted: null },
        },
      })),
    },
    change,
    battle: editor.battle,
    species: [],
  });
  field(tree, "HPゲージ").props.onChange?.({ target: { value: "0" } });
  expect(change.mock.lastCall?.[0].pokemon[0].state.currentHp.value).toBe(0);
  expect(state.pokemon[0]?.state.currentHp).toBeNull();
});

it("手動状態は日本語ラベルを表示し、内部値を保持して保存する", () => {
  const state = structuredClone(initial().battle.latest) as BattleState;
  const row = state.pokemon[0];
  if (!row) throw new Error("Missing state");
  row.state.status = "brn";
  row.state.ranks.atk = 2;
  state.weather = "rain" as BattleState["weather"];
  state.terrain = "grassyterrain" as BattleState["terrain"];
  state.screens.own.lightScreen = true;
  const change = vi.fn();
  const tree = BattleStateFields({
    state,
    change,
    battle: initial().battle,
    species: [],
  });

  const status = field(tree, "状態異常");
  expect(status.props.value).toBe("brn");
  const statusOptions = elements(status).filter((e) => e.type === "option");
  expect(statusOptions.map((e) => e.props.value)).toContain("brn");
  expect(
    text(statusOptions.find((option) => option.props.value === "brn")),
  ).toBe("やけど");
  expect(field(tree, "攻撃ランク").props.value).toBe(2);
  expect(field(tree, "天候").props.value).toBe("rain");
  expect(field(tree, "フィールド").props.value).toBe("grassyterrain");
  expect(field(tree, "ひかりのかべ").props.value).toBe("true");
  expect(text(tree)).toContain("あまごい");
  expect(text(tree)).toContain("グラスフィールド");
  expect(text(tree)).toContain("ひかりのかべ");
  expect(text(tree)).not.toContain(row.pokemonId);
  expect(text(tree)).not.toContain("brn");
  expect(text(tree)).not.toContain("atk");
  const unknownTree = BattleStateFields({
    state: {
      ...state,
      weather: "futureweather" as BattleState["weather"],
    },
    change,
    battle: initial().battle,
    species: [],
  });
  expect(field(unknownTree, "天候").props.value).toBe("futureweather");
  expect(text(unknownTree)).toContain("名称不明");
  expect(text(unknownTree)).not.toContain("futureweather");

  field(tree, "天候").props.onChange?.({ target: { value: "sun" } });
  expect(change).toHaveBeenLastCalledWith(
    expect.objectContaining({ weather: "sun" }),
  );
  field(tree, "状態異常").props.onChange?.({ target: { value: "par" } });
  expect(change).toHaveBeenLastCalledWith(
    expect.objectContaining({
      pokemon: expect.arrayContaining([
        expect.objectContaining({
          state: expect.objectContaining({ status: "par" }),
        }),
      ]),
    }),
  );
});

it("手動状態の見出しは登録順に依存せず陣営・枠・日本語名を示す", () => {
  let editor = initial();
  editor.battle = setOpponent(editor.battle, 1, "other", id(24));
  editor.battle = setOpponent(editor.battle, 0, build.speciesId, id(25));
  const species = [
    { id: build.speciesId, nameJa: "試験個体" },
    { id: "other" },
  ];
  const render = () => {
    hooks.cursor = 0;
    return BattleEditorView({
      editor,
      change: (next) => {
        editor = next;
      },
      species,
    });
  };
  const labels = (virtual = false) => {
    const node = elements(render()).filter(
      (element) => element.type === BattleStateFields,
    )[virtual ? 1 : 0] as ReactElement<Parameters<typeof BattleStateFields>[0]>;
    return elements(BattleStateFields(node.props))
      .filter(
        (element) =>
          element.type === "legend" && text(element).includes("の枠"),
      )
      .map(text);
  };
  const expected = [
    "自分の枠1：試験個体",
    "相手の枠2：名称不明",
    "相手の枠1：試験個体",
  ];
  expect(labels()).toEqual(expected);
  expect(text(render())).not.toContain(id(24));
  expect(text(render())).not.toContain(id(25));
  button(render(), "実際から仮想を作成").props.onClick?.();
  expect(labels(true)).toEqual(expected);
});

it("現在の特性・持ち物を実際と仮想で独立編集し、判明情報と開始時コピーを保持する", () => {
  let editor = initial();
  const facts = {
    moves: [],
    abilities: [{ id: "static", nameJa: "せいでんき" }],
    items: [{ id: "leftovers", nameJa: "たべのこし" }],
  };
  const original = structuredClone(editor.battle.own);
  const render = () => {
    hooks.cursor = 0;
    return BattleEditorView({
      editor,
      change: (next) => {
        editor = next;
      },
      species: [],
      facts,
    });
  };
  const states = (virtual = false) => {
    const nodes = elements(render()).filter(
      (e) => e.type === BattleStateFields,
    );
    const node = nodes[virtual ? 1 : 0] as ReactElement<
      Parameters<typeof BattleStateFields>[0]
    >;
    expect(node.props.facts).toEqual(facts);
    return BattleStateFields(node.props);
  };
  const pick = (label: string, value: string, virtual = false) => {
    const node = elements(states(virtual)).find(
      (e) =>
        e.type === CatalogChoice &&
        (e.props as { label?: string }).label === label,
    ) as unknown as ReactElement<{ onChange: (value: string) => void }>;
    node.props.onChange(value);
  };
  pick("現在の特性", "static");
  pick("現在の持ち物", "leftovers");
  expect(editor.battle.latest?.pokemon[0]?.state).toMatchObject({
    abilityId: "static",
    itemId: "leftovers",
  });
  button(render(), "実際から仮想を作成").props.onClick?.();
  const actual = structuredClone(editor.battle);
  button(states(true), "現在の持ち物をなしにする").props.onClick?.();
  pick("現在の特性", "", true);
  expect(editor.virtual?.pokemon[0]?.state).toMatchObject({
    abilityId: null,
    itemId: null,
  });
  button(states(true), "現在の持ち物を不明に戻す").props.onClick?.();
  expect(editor.virtual?.pokemon[0]?.state.itemId).toEqual({ kind: "unknown" });
  expect(editor.battle).toEqual(actual);
  button(states(), "現在の持ち物をなしにする").props.onClick?.();
  expect(editor.battle.latest?.pokemon[0]?.state.itemId).toBeNull();
  button(render(), "元に戻す").props.onClick?.();
  expect(editor.battle.latest?.pokemon[0]?.state.itemId).toBe("leftovers");
  button(render(), "やり直す").props.onClick?.();
  expect(editor.battle.latest?.pokemon[0]?.state.itemId).toBeNull();
  pick("現在の持ち物", "");
  expect(editor.battle.latest?.pokemon[0]?.state.itemId).toEqual({
    kind: "unknown",
  });
  expect(editor.battle.own).toEqual(original);
});

it("最大HP不明の割合ゲージは0〜100を割合のまま編集し、実際・仮想を分離する", () => {
  let editor = initial();
  const state = structuredClone(editor.battle.latest) as BattleState;
  const row = state.pokemon[0];
  if (!row) throw new Error("State required");
  row.state.currentHp = {
    kind: "rounded-percent",
    value: 50,
    full: null,
    fainted: null,
  };
  editor = { ...editor, battle: { ...editor.battle, latest: state } };
  editor = { ...editor, virtual: structuredClone(state) };
  const before = structuredClone(editor);
  for (const value of [0, 100]) {
    const change = vi.fn();
    const tree = BattleStateFields({
      state: editor.virtual as BattleState,
      change,
      battle: editor.battle,
      species: [],
    });
    const gauge = field(tree, "割合HPゲージ（%）");
    expect(gauge.props).toMatchObject({
      type: "range",
      min: 0,
      max: 100,
      value: 50,
    });
    gauge.props.onChange?.({ target: { value: String(value) } });
    const next = change.mock.lastCall?.[0] as BattleState;
    expect(next.pokemon[0]).toMatchObject({
      maxHp: null,
      state: {
        currentHp: {
          kind: "rounded-percent",
          value,
          full: null,
          fainted: null,
        },
      },
    });
    const compared = compareBattleState(editor, next);
    expect(compared.virtual?.pokemon[0]?.state.currentHp).toMatchObject({
      kind: "rounded-percent",
      value,
    });
    expect(compared.battle).toEqual(before.battle);
    expect(compared.undo).toEqual(before.undo);
    expect(editor).toEqual(before);
  }
  for (const value of [-1, 101]) {
    const invalid = structuredClone(state);
    const target = invalid.pokemon[0];
    if (!target) throw new Error("State required");
    target.state.currentHp = {
      kind: "rounded-percent",
      value,
      full: null,
      fainted: null,
    };
    expect(() => compareBattleState(editor, invalid)).toThrow();
    expect(editor).toEqual(before);
  }
});

it("推定検証を無効にすると外部の不一致候補と現在の相手の判明情報を表示し、仮想編集と干渉しない", () => {
  let editor = initial();
  const opponent = editor.battle.opponent[0];
  if (!opponent) throw new Error("Missing opponent");
  editor = {
    ...editor,
    battle: activateBattle(
      revealBattleInfo(editor.battle, {
        ...opponent.revealed,
        abilityId: showdownIdSchema.parse("pressure"),
      }),
    ),
  };
  const result = inferenceResultFor(
    "other-version",
    "rotomwash",
    id(999),
    undefined,
    0.42,
  );
  const inference: OpponentInferenceState = { status: "ready", result };
  const render = () => {
    hooks.cursor = 0;
    return BattleEditorView({
      editor,
      change: (next) => {
        editor = next;
      },
      species: [
        { id: build.speciesId, nameJa: "試験甲" },
        { id: "rotomwash", nameJa: "ウォッシュロトム" },
      ],
      facts: {
        moves: [],
        abilities: [{ id: "pressure", nameJa: "プレッシャー" }],
        items: [],
      },
      inference,
      validateInference: false,
    });
  };
  const inferenceMarkup = () => {
    const panel = elements(render()).find(
      (element) => element.type === OpponentInference,
    );
    if (!panel) throw new Error("Missing inference panel");
    return renderToStaticMarkup(
      OpponentInference(panel.props as InferencePanelProps),
    );
  };
  const actualBefore = structuredClone(editor.battle);
  const inferenceBefore = inferenceMarkup();
  expect(inferenceBefore).toContain("ウォッシュロトム");
  expect(inferenceBefore).toContain("探索済み候補内の近似スコア: 42%");
  expect(inferenceBefore).toContain("試験甲");
  expect(inferenceBefore).toContain("プレッシャー");
  expect(inferenceBefore).not.toContain("現在の対面相手は未選択です。");

  button(render(), "実際から仮想を作成").props.onClick?.();
  const virtualArea = elements(render()).find(
    (entry) => entry.props.className === "battle-virtual",
  );
  const stateFields = elements(virtualArea).find(
    (entry) => entry.type === BattleStateFields,
  ) as ReactElement<Parameters<typeof BattleStateFields>[0]> | undefined;
  if (!stateFields) throw new Error("Missing virtual state fields");
  field(BattleStateFields(stateFields.props), "天候").props.onChange?.({
    target: { value: "sun" },
  });
  expect(editor.battle).toEqual(actualBefore);
  expect(inferenceMarkup()).toBe(inferenceBefore);
});

it("仮想の天候・壁・HP・候補は実観測と判明情報を変えず、Undo/Redoと独立する", () => {
  let editor = initial();
  const opponent = editor.battle.opponent[0];
  if (!opponent) throw new Error("Missing opponent");
  const known = {
    ...opponent.revealed,
    abilityId: showdownIdSchema.parse("pressure"),
  };
  editor = {
    ...editor,
    battle: activateBattle(revealBattleInfo(editor.battle, known)),
  };
  const baseInference = inferenceResultFor(
    "v",
    build.speciesId,
    opponent.id,
    undefined,
    0.37,
  );
  const inference: OpponentInferenceState = {
    status: "ready",
    result: {
      ...baseInference,
      candidates: baseInference.candidates.map((candidate) => ({
        ...candidate,
        listed: false,
      })),
      search: {
        ...baseInference.search,
        explored: 4,
        unexplored: 7,
        cutoffReason: "candidate-generation",
      },
    },
  };
  const render = () => {
    hooks.cursor = 0;
    return BattleEditorView({
      editor,
      change: (next) => {
        editor = next;
      },
      species: [{ id: build.speciesId, nameJa: "試験甲" }],
      inference,
    });
  };
  const stateFields = (className: string) => {
    const area = elements(render()).find(
      (entry) => entry.props.className === className,
    );
    const element = elements(area).find(
      (entry) => entry.type === BattleStateFields,
    ) as ReactElement<Parameters<typeof BattleStateFields>[0]> | undefined;
    if (!element) throw new Error(`Missing state fields in ${className}`);
    return BattleStateFields(element.props);
  };
  const change = (className: string, label: string, value: string) =>
    field(stateFields(className), label).props.onChange?.({
      target: { value },
    });
  const inferenceMarkup = () => {
    const panel = elements(render()).find(
      (element) => element.type === OpponentInference,
    );
    if (!panel) throw new Error("Missing inference panel");
    return renderToStaticMarkup(
      OpponentInference(panel.props as InferencePanelProps),
    );
  };
  const actualBefore = structuredClone(editor.battle);
  const inferenceBefore = inferenceMarkup();
  for (const expected of ["37%", "なし（未掲載）", "未探索 7 件"])
    expect(inferenceBefore).toContain(expected);
  button(render(), "実際から仮想を作成").props.onClick?.();
  expect(editor.undo).toEqual([]);
  change("battle-virtual", "天候", "sun");
  change("battle-virtual", "リフレクター", "true");
  change("battle-virtual", "最大HP", "100");
  change("battle-virtual", "正確HP", "75");
  const virtualBefore = structuredClone(editor.virtual);
  expect(virtualBefore).toMatchObject({
    weather: "sun",
    screens: { own: { reflect: true } },
  });
  expect(virtualBefore?.pokemon[0]).toMatchObject({
    maxHp: 100,
    state: { currentHp: { kind: "exact", value: 75 } },
  });
  expect(editor.battle).toEqual(actualBefore);
  expect([
    field(stateFields("battle-center"), "天候").props.value,
    field(stateFields("battle-center"), "最大HP").props.value,
    field(stateFields("battle-center"), "正確HP").props.value,
    field(stateFields("battle-center"), "リフレクター").props.value,
  ]).toEqual(["", "", "", "unknown"]);
  expect(editor.battle.opponent[0]?.revealed).toEqual(known);
  const inferenceAfter = inferenceMarkup();
  expect(inferenceAfter).toBe(inferenceBefore);
  expect(inferenceAfter).not.toMatch(/(?:^|\D)0(?:\.0+)?%/);

  change("battle-center", "天候", "rain");
  expect(editor.battle.latest?.weather).toBe("rain");
  expect(editor.virtual).toEqual(virtualBefore);
  expect(editor.undo).toHaveLength(1);
  button(render(), "元に戻す").props.onClick?.();
  expect(editor.battle).toEqual(actualBefore);
  expect(editor.virtual).toEqual(virtualBefore);
  expect(editor.redo).toHaveLength(1);
  button(render(), "やり直す").props.onClick?.();
  expect(editor.battle.latest?.weather).toBe("rain");
  expect(editor.virtual).toEqual(virtualBefore);
  button(render(), "仮想を閉じる").props.onClick?.();
  expect(editor.virtual).toBeNull();
  expect(editor.battle.latest?.weather).toBe("rain");
  expect(editor.battle.opponent[0]?.revealed).toEqual(known);
});

it("拒否したHP入力を保存値へ戻し、別項目の正常な編集後も表示と状態が一致する", () => {
  let editor = initial();
  const render = () => {
    hooks.cursor = 0;
    return BattleEditorView({
      editor,
      change: (next) => {
        editor = next;
      },
      species: [],
    });
  };
  const fields = () => {
    const element = elements(render()).find(
      (e) => e.type === BattleStateFields,
    ) as ReactElement<Parameters<typeof BattleStateFields>[0]>;
    return BattleStateFields(element.props);
  };
  field(fields(), "最大HP").props.onChange?.({ target: { value: "10" } });
  field(fields(), "正確HP").props.onChange?.({ target: { value: "5" } });
  const input = () => {
    const element = field(fields(), "正確HP");
    return (
      element.type as (props: unknown) => ReactElement<{
        value: unknown;
        onChange: (event: { target: { value: string } }) => void;
        onBlur: (event: { target: { value: string } }) => void;
      }>
    )(element.props);
  };
  input().props.onChange({ target: { value: "11" } });
  expect(input().props.value).toBe("11");
  input().props.onBlur({ target: { value: "11" } });
  expect(input().props.value).toBe(5);
  field(fields(), "最大HP").props.onChange?.({ target: { value: "12" } });
  expect(input().props.value).toBe(5);
  expect(editor.battle.latest?.pokemon[0]?.state.currentHp).toMatchObject({
    kind: "exact",
    value: 5,
  });
  expect(
    elements(render()).some(
      (e) =>
        e.props.children === "入力を確認してください。変更は採用していません。",
    ),
  ).toBe(false);
});

it("終了確認を取り消すと入力とUndo/Redoを保ち、確定時だけ終了する", () => {
  let editor = twoSideMembers();
  const change = vi.fn((next: BattleEditor) => {
    editor = next;
  });
  const confirm = vi.fn(() => false);
  vi.stubGlobal("window", { confirm });
  try {
    const render = () => {
      hooks.cursor = 0;
      return BattleEditorView({ editor, change, species: [] });
    };
    const actual = elements(render()).find(
      (element) => element.type === BattleStateFields,
    ) as ReactElement<Parameters<typeof BattleStateFields>[0]>;
    actual.props.change({
      ...actual.props.state,
      pokemon: actual.props.state.pokemon.map((row, index) =>
        index === 0 ? { ...row, maxHp: 156 } : row,
      ),
    });
    let tree = render();
    expect(editor.undo).toHaveLength(1);
    field(tree, "勝敗").props.onChange?.({ target: { value: "win" } });
    field(tree, "理由").props.onChange?.({
      target: { value: "取消後にも残す理由" },
    });
    field(tree, "タグ（カンマ区切り）").props.onChange?.({
      target: { value: "取消,継続" },
    });
    field(tree, "メモ").props.onChange?.({
      target: { value: "取消後にも残すメモ" },
    });
    tree = render();
    const beforeCancel = structuredClone(editor);
    const changesBeforeCancel = change.mock.calls.length;
    button(tree, "結果を保存して終了").props.onClick?.();
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(change).toHaveBeenCalledTimes(changesBeforeCancel);
    expect(editor).toEqual(beforeCancel);

    tree = render();
    expect(field(tree, "勝敗").props.value).toBe("win");
    expect(field(tree, "理由").props.value).toBe("取消後にも残す理由");
    expect(field(tree, "タグ（カンマ区切り）").props.value).toBe("取消,継続");
    expect(field(tree, "メモ").props.value).toBe("取消後にも残すメモ");
    button(tree, "元に戻す").props.onClick?.();
    tree = render();
    expect(editor.battle.latest?.pokemon[0]?.maxHp).toBe(155);
    expect(field(tree, "理由").props.value).toBe("取消後にも残す理由");
    button(tree, "やり直す").props.onClick?.();
    tree = render();
    expect(editor.battle.latest?.pokemon[0]?.maxHp).toBe(156);

    confirm.mockReturnValueOnce(true);
    button(tree, "結果を保存して終了").props.onClick?.();
    expect(confirm).toHaveBeenCalledTimes(2);
    expect(editor.battle.status).toBe("finished");
    expect(editor.battle.result).toMatchObject({
      outcome: "win",
      reason: "取消後にも残す理由",
      tags: ["取消", "継続"],
      memo: "取消後にも残すメモ",
    });
    expect(editor.undo).toEqual([]);
    expect(editor.redo).toEqual([]);
  } finally {
    vi.unstubAllGlobals();
  }
});

it("不正HPを採用せず、終了結果から最新状態・履歴・仮想を削減する", () => {
  let editor = initial();
  const opponent = editor.battle.opponent[0];
  if (!opponent) throw new Error("Missing opponent");
  const known = {
    ...opponent.revealed,
    abilityId: showdownIdSchema.parse("pressure"),
  };
  editor = {
    ...editor,
    battle: revealBattleInfo(editor.battle, known),
  };
  const render = () => {
    hooks.cursor = 0;
    return BattleEditorView({
      editor,
      change: (next) => {
        editor = next;
      },
      species: [],
    });
  };
  const before = structuredClone(editor);
  const actual = elements(render()).find(
    (e) => e.type === BattleStateFields,
  ) as ReactElement<{ change: (s: BattleState) => void }>;
  const invalid = structuredClone(editor.battle.latest) as BattleState;
  const row = invalid.pokemon[0];
  if (!row) throw new Error("State required");
  row.maxHp = 10;
  row.state.currentHp = { kind: "exact", value: 11, full: null, fainted: null };
  actual.props.change(invalid);
  expect(editor).toEqual(before);
  expect(
    elements(render()).some(
      (e) =>
        e.props.children === "入力を確認してください。変更は採用していません。",
    ),
  ).toBe(true);
  button(render(), "実際から仮想を作成").props.onClick?.();
  const virtual = elements(render())
    .filter((e) => e.type === BattleStateFields)
    .at(-1) as ReactElement<{ change: (state: BattleState) => void }>;
  virtual.props.change({
    ...(editor.virtual as BattleState),
    weather: "sun" as BattleState["weather"],
  });
  expect(editor.virtual?.weather).toBe("sun");
  field(render(), "理由").props.onChange?.({ target: { value: "手動終了" } });
  field(render(), "メモ").props.onChange?.({
    target: { value: "保存するメモ" },
  });
  field(render(), "タグ（カンマ区切り）").props.onChange?.({
    target: { value: "テスト,境界" },
  });
  const confirm = vi.fn(() => true);
  vi.stubGlobal("window", { confirm });
  button(render(), "結果を保存して終了").props.onClick?.();
  expect(confirm).toHaveBeenCalledTimes(1);
  vi.unstubAllGlobals();
  expect(editor.battle.result).toMatchObject({
    outcome: "unknown",
    reason: "手動終了",
    memo: "保存するメモ",
    tags: ["テスト", "境界"],
  });
  expect(editor.battle.opponent[0]?.revealed).toEqual(known);
  expect(editor.battle.latest).toBeNull();
  expect(editor.undo).toEqual([]);
  expect(editor.redo).toEqual([]);
  expect(editor.virtual).toBeNull();
  expect(elements(render()).some((e) => e.type === BattleStateFields)).toBe(
    false,
  );
  expect(
    elements(render()).some((e) => e.props.className === "battle-virtual"),
  ).toBe(false);
});

it("判明情報を明示編集し、未知・持ち物なしを分け、選出と場の対象を手動変更する", () => {
  let editor = initial();
  const own = editor.battle.own[0];
  const opponent = editor.battle.opponent[0];
  if (!own || !opponent) throw new Error("Members required");
  const startBuild = structuredClone(own.startBuild);
  const render = () => {
    hooks.cursor = 0;
    return BattleEditorView({
      editor,
      change: (next) => {
        editor = next;
      },
      species: [],
      facts: { moves: [], abilities: [], items: [] },
    });
  };
  const pick = (label: string, value: string) => {
    const node = elements(render()).find(
      (e) =>
        e.type === CatalogChoice &&
        (e.props as { label?: string }).label === label,
    ) as unknown as ReactElement<{ onChange: (value: string) => void }>;
    expect(node).toBeDefined();
    node.props.onChange(value);
  };
  pick("枠1の判明技1", "tackle");
  pick("枠1の判明特性", "pressure");
  pick("枠1の判明持ち物", "leftovers");
  expect(editor.battle.own[0]?.revealed).toMatchObject({
    moves: ["tackle"],
    abilityId: "pressure",
    itemId: "leftovers",
  });
  button(render(), "持ち物なしを確認").props.onClick?.();
  expect(editor.battle.own[0]?.revealed.itemId).toBeNull();
  expect(
    elements(render()).find((e) => e.props.label === "枠1の判明持ち物")?.props,
  ).toMatchObject({ empty: "なし", value: "" });
  button(render(), "判明持ち物を不明に戻す").props.onClick?.();
  expect(editor.battle.own[0]?.revealed.itemId).toEqual({ kind: "unknown" });
  expect(
    elements(render()).find((e) => e.props.label === "枠1の判明持ち物")?.props,
  ).toMatchObject({ empty: "不明", value: "" });
  pick("枠1の判明持ち物", "");
  expect(editor.battle.own[0]?.revealed.itemId).toEqual({ kind: "unknown" });
  field(render(), "選出").props.onChange?.({ target: { value: "selected" } });
  field(render(), "選出順").props.onChange?.({ target: { value: "1" } });
  expect(editor.battle.own[0]?.selection).toEqual({
    status: "selected",
    order: 1,
  });
  expect(editor.battle.opponent[0]?.selection.status).toBe("unknown");
  const active = elements(render()).find(
    (e) =>
      e.type === "button" &&
      Array.isArray(e.props.children) &&
      e.props.children.at(-1) === "を場に出す",
  );
  active?.props.onClick?.();
  expect(editor.battle.latest?.activeSlots.own).toEqual([own.id]);
  expect(editor.battle.own[0]?.startBuild).toEqual(startBuild);
  expect(editor.battle.opponent[0]).toEqual(opponent);
});

it("判明技は日本語名を優先し、名称欠損でも内部IDを表示しない", () => {
  let editor = initial();
  const opponent = editor.battle.opponent[0];
  if (!opponent) throw new Error("Missing opponent");
  editor = createBattleEditor(
    revealBattleInfo(editor.battle, {
      ...opponent.revealed,
      moves: [
        showdownIdSchema.parse("tackle"),
        showdownIdSchema.parse("missingmove"),
      ],
    }),
  );
  const tree = BattleEditorView({
    editor,
    change: () => {},
    species: [],
    facts: {
      moves: [{ id: "tackle", nameJa: "たいあたり" }],
      abilities: [],
      items: [],
    },
  });
  expect(text(tree)).toContain("判明技: たいあたり、名称不明");
  expect(text(tree)).not.toContain("tackle");
  expect(text(tree)).not.toContain("missingmove");
  const choices = elements(tree).filter(
    (element) => element.type === CatalogChoice,
  );
  expect(choices.length).toBeGreaterThan(0);
  for (const choice of choices)
    expect(choice.props).toMatchObject({
      missingNameLabel: "名称不明",
      unknownValueLabel: "名称不明",
    });
});

it("相手検索は上下Enterで候補を登録し、IME変換中と結果なしでは登録しない", () => {
  const onChange = vi.fn();
  const entries = [
    { id: "alpha", nameJa: "アルファ" },
    { id: "beta", nameJa: "ベータ" },
  ];
  const render = () => {
    hooks.cursor = 0;
    return CatalogChoice({
      label: "相手枠1",
      entries,
      value: "alpha",
      onChange,
      keyboardSearch: true,
    });
  };
  const key = (name: string, composing = false) => {
    const input = elements(render()).find(
      (e) => e.type === "input",
    ) as ReactElement<{
      onKeyDown: (event: {
        key: string;
        nativeEvent: { isComposing: boolean };
        preventDefault: () => void;
      }) => void;
    }>;
    input.props.onKeyDown({
      key: name,
      nativeEvent: { isComposing: composing },
      preventDefault: vi.fn(),
    });
  };
  key("ArrowDown");
  key("Enter", true);
  expect(onChange).not.toHaveBeenCalled();
  key("Enter");
  expect(onChange).toHaveBeenLastCalledWith("beta");
  key("ArrowUp");
  key("Enter");
  expect(onChange).toHaveBeenLastCalledWith("alpha");
  key("ArrowUp");
  key("Enter");
  expect(onChange).toHaveBeenLastCalledWith("beta");
  elements(render())
    .find((e) => e.type === "input")
    ?.props.onChange?.({
      target: { value: "存在しない" },
    });
  const calls = onChange.mock.calls.length;
  key("ArrowDown");
  key("Enter");
  expect(onChange).toHaveBeenCalledTimes(calls);
});

it.each([
  ["通常", false],
  ["再取得", true],
  ["再取得失敗", true],
] as const)("認証セッションの構築一覧をページ送りし、%sページの結果を反映する", async (scenario, restarted) => {
  const party = partySchema.parse({
    schemaVersion: 1,
    revision: 0,
    kind: "party",
    id: id(50),
    name: "最初の構築",
    rulesetId: "r",
    dataVersion: "v",
    engineVersion: "m02-v2",
    slots: [null, null, null, null, null, null],
  });
  const fresh = { ...party, id: id(51), name: "次の構築" };
  const listCollection = vi
    .fn()
    .mockResolvedValueOnce({ items: [{ payload: party }], nextCursor: "next" })
    .mockImplementationOnce(async (_kind, _cursor, _signal, restart) => {
      if (restarted) restart();
      if (scenario === "再取得失敗") throw new Error("offline");
      return restarted
        ? {
            items: [{ payload: fresh }],
            nextCursor: null,
            restarted: true,
          }
        : {
            items: [
              { payload: { ...party, name: "更新された構築" } },
              { payload: fresh },
            ],
            nextCursor: null,
          };
    });
  const render = () => {
    hooks.cursor = 0;
    return BattleWorkspace({
      session: { listCollection } as unknown as SyncSession,
      owner: "owner",
      onEditing: vi.fn(),
      onBattleState: vi.fn(),
    });
  };
  render();
  hooks.effects[0]?.();
  await Promise.resolve();
  button(render(), "構築一覧を更新").props.onClick?.();
  await vi.waitFor(() => expect(listCollection).toHaveBeenCalledTimes(1));
  await vi.waitFor(() =>
    expect(
      elements(render()).find((e) => e.type === "fieldset")?.props.disabled,
    ).toBe(false),
  );
  expect(listCollection).toHaveBeenLastCalledWith("party");
  field(render(), "保存済み構築").props.onChange?.({
    target: { value: party.id },
  });
  expect(field(render(), "構築ID（空欄なら保存対戦を復元）").props.value).toBe(
    party.id,
  );
  button(render(), "次の構築を表示").props.onClick?.();
  await vi.waitFor(() => expect(listCollection).toHaveBeenCalledTimes(2));
  await vi.waitFor(() =>
    expect(
      elements(render()).find((e) => e.type === "fieldset")?.props.disabled,
    ).toBe(false),
  );
  expect(listCollection).toHaveBeenLastCalledWith(
    "party",
    "next",
    undefined,
    expect.any(Function),
  );
  if (scenario === "再取得失敗") {
    expect(
      elements(render()).some(
        (e) =>
          e.props.children === "次の構築を表示" || e.props.value === party.id,
      ),
    ).toBe(false);
    return;
  }
  const selector = field(render(), "保存済み構築");
  expect(selector.props.value).toBe(restarted ? "" : party.id);
  expect(
    elements(selector)
      .filter((e) => e.type === "option" && e.props.value)
      .map((e) => e.props.value),
  ).toEqual(restarted ? [fresh.id] : [party.id, fresh.id]);
  expect(
    elements(render()).some((e) => e.props.children === "次の構築を表示"),
  ).toBe(false);
});

it.each([
  "reapply",
  "discard",
] as const)("別タブの保存競合後に比較して未保存入力を保持・解決する (%s)", async (action) => {
  const editor = initial();
  const saved = { id: editor.battle.id, sequence: 3, editor };
  const latest = {
    ...saved,
    sequence: 4,
    editor: { ...editor, battle: { ...editor.battle, revision: 2 } },
  };
  const save = vi
    .fn()
    .mockRejectedValueOnce(new Error("Local battle conflict"))
    .mockResolvedValue({ ...latest, sequence: 5 });
  const load = vi.fn().mockResolvedValue(latest);
  const render = () => renderWorkspace();
  render();
  hooks.values[0] = { load, save };
  hooks.values[1] = saved;
  hooks.values[8] = loadedMaster(editor);
  const view = elements(render()).find((e) => e.type === BattleEditorView);
  (view?.props as unknown as { change: (value: typeof editor) => void }).change(
    editor,
  );
  await vi.waitFor(() =>
    expect(button(render(), "最新の端末記録と比較")).toBeDefined(),
  );
  expect(preparationGuide(render())).toBeUndefined();
  expect(hooks.values[1]).toEqual(saved);
  button(render(), "最新の端末記録と比較").props.onClick?.();
  await vi.waitFor(() =>
    expect(button(render(), "未保存入力を最新版へ再適用")).toBeDefined(),
  );
  expect(preparationGuide(render())).toBeUndefined();
  const viewKeyBeforeResolve = editorKey(render());
  const resolveButton = () =>
    button(
      render(),
      action === "reapply"
        ? "未保存入力を最新版へ再適用"
        : "未保存入力を破棄して最新版を開く",
    );
  if (action === "discard")
    load.mockRejectedValueOnce(new Error("Reload failed"));
  resolveButton().props.onClick?.();
  if (action === "discard") {
    await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(2));
    await vi.waitFor(() =>
      expect(text(render())).toContain("操作・保存に失敗しました"),
    );
    expect(editorKey(render())).toBe(viewKeyBeforeResolve);
    expect(hooks.values[1]).toEqual(saved);
    resolveButton().props.onClick?.();
  }
  await vi.waitFor(() => {
    expect(hooks.values[1]).toMatchObject({
      sequence: action === "reapply" ? 5 : 4,
    });
    expect(preparationGuide(render())).toBeDefined();
  });
  expect(save).toHaveBeenCalledTimes(action === "reapply" ? 2 : 1);
  if (action === "reapply")
    expect(save).toHaveBeenLastCalledWith(saved.id, 4, {
      ...editor,
      battle: { ...editor.battle, revision: 2 },
    });
  else expect(editorKey(render())).not.toBe(viewKeyBeforeResolve);
  expect(button(render(), "この対戦の最新版と比較")).toBeDefined();
});

it("同じ相手種族の再確定は編集も仮想状態の削除も行わない", () => {
  const editor = initial();
  const change = vi.fn();
  hooks.cursor = 0;
  const tree = BattleEditorView({ editor, change, species: [] });
  const node = elements(tree).find(
    (e) =>
      e.type === CatalogChoice &&
      (e.props as { label?: string }).label === "相手枠1",
  ) as unknown as ReactElement<{ onChange: (value: string) => void }>;
  node.props.onChange(editor.battle.opponent[0]?.speciesId ?? "");
  expect(change).not.toHaveBeenCalled();
});

it("合成対戦の初期状態を渡すと復元・同期・認証を使わず即座に表示する", async () => {
  const store = await createDemoBattleStore();
  const row = (await store.list())[0];
  if (!row) throw new Error("Missing demo battle");
  const catalog = await createDemoBattleCatalog();
  const initialBattle = prepareInitialBattle(row, catalog);
  const listLocalBattles = vi.fn();
  const loadCatalog = vi.fn();
  const loadTemporary = vi.fn();
  const restoreCloudBattle = vi.fn();
  const listCollection = vi.fn();
  const session = {
    owner: "owner",
    generation: 1,
    listLocalBattles,
    loadCatalog,
    loadTemporary,
    restoreCloudBattle,
    listCollection,
  } as unknown as SyncSession;
  vi.mocked(openBattleLocal).mockClear();

  const tree = renderWorkspace(session, undefined, initialBattle);
  expect(editor(tree)).toEqual(initialBattle.saved.editor);
  expect(text(tree)).toContain(
    "この対戦は保存・同期しない初期表示です。手動操作はできません。",
  );
  expect(text(tree)).not.toContain("手動編集を端末へ保存");
  expect(text(tree)).not.toContain("入力欄を離れると保存します。");
  const manual = elements(tree).find(
    (element) =>
      element.type === "fieldset" &&
      elements(element).some((child) => child.type === BattleEditorView),
  );
  expect(manual?.props.disabled).toBe(true);
  const own = initialBattle.saved.editor.battle.own[0];
  if (!own) throw new Error("Missing own member");
  const view = elements(tree).find(
    (element) => element.type === BattleEditorView,
  ) as ReactElement<{
    dispatch: (action: (editor: BattleEditor) => BattleEditor) => void;
  }>;
  view.props.dispatch((value) =>
    editBattle(
      value,
      setSelection(value.battle, "own", own.id, {
        status: "unknown",
        order: null,
      }),
    ),
  );
  const readonlyTree = renderWorkspace(session, undefined, initialBattle);
  expect(editor(readonlyTree)).toEqual(initialBattle.saved.editor);
  expect(text(readonlyTree)).not.toContain("端末保存を再試行");
  const battleView = text(renderedEditor(readonlyTree));
  expect(battleView).toContain("ガブリアス");
  expect(battleView).toContain("ウォッシュロトム");
  expect(battleView).toContain("相手の判明情報");
  for (const effect of hooks.effects) effect?.();

  expect(openBattleLocal).not.toHaveBeenCalled();
  expect(listLocalBattles).not.toHaveBeenCalled();
  expect(loadCatalog).not.toHaveBeenCalled();
  expect(loadTemporary).not.toHaveBeenCalled();
  expect(restoreCloudBattle).not.toHaveBeenCalled();
  expect(listCollection).not.toHaveBeenCalled();

  const editableTree = renderWorkspace(session, store, initialBattle);
  expect(text(editableTree)).toContain(
    "手動編集をメモリ内のデモ記録へ保存します。デモ終了時に破棄されます。",
  );
  const editableManual = elements(editableTree).find(
    (element) =>
      element.type === "fieldset" &&
      elements(element).some((child) => child.type === BattleEditorView),
  );
  expect(editableManual?.props.disabled).toBe(false);
  store.close();
});

it("デモのワークスペースは選出画面へ3体選択の規則を渡す", async () => {
  const store = await createDemoBattleStore();
  try {
    const row = (await store.list())[0];
    if (!row) throw new Error("Demo battle required");
    const initialBattle = prepareInitialBattle(
      row,
      await createDemoBattleCatalog(),
    );
    const tree = renderWorkspace(
      {} as SyncSession,
      store,
      initialBattle,
      demoBattleSelectionPolicy,
    );
    const view = elements(tree).find(
      (element) => element.type === BattleEditorView,
    );
    expect(view?.props.selectionPolicy).toBe(demoBattleSelectionPolicy);
  } finally {
    store.close();
  }
});

it("デモの初期対戦中も既存の選出状態と選出順を直接編集できる", async () => {
  const store = await createDemoBattleStore();
  try {
    const active = (await store.list())[0]?.editor;
    if (!active) throw new Error("Active battle required");
    const change = vi.fn();
    const render = () => {
      hooks.cursor = 0;
      return BattleEditorView({
        editor: active,
        change,
        species: [],
        selectionPolicy: demoBattleSelectionPolicy,
      });
    };
    const own = () =>
      elements(render()).find(
        (element) => element.props["aria-label"] === "自分の6枠",
      );
    const order = fieldsByLabelAll(own(), "選出順");
    expect(order).toHaveLength(6);
    expect(order[0]?.props.disabled).toBe(false);
    order[0]?.props.onChange?.({ target: { value: "" } });
    expect(change.mock.calls[0]?.[0].battle.own[0]?.selection).toEqual({
      status: "selected",
      order: null,
    });

    fieldsByLabelAll(own(), "選出")[0]?.props.onChange?.({
      target: { value: "unknown" },
    });
    expect(change.mock.calls[1]?.[0].battle.own[0]?.selection).toEqual({
      status: "unknown",
      order: null,
    });
  } finally {
    store.close();
  }
});

it("デモ選出画面は6枠から順に3体を選び、解除後の繰上げと4体目拒否を表示する", async () => {
  const store = await createDemoBattleStore();
  const catalog = await createDemoBattleCatalog();
  try {
    const rows = await store.list();
    const preparing = rows[1]?.editor;
    if (!preparing) throw new Error("Preparing battle required");
    let current = preparing;
    const change = vi.fn((next: BattleEditor) => {
      current = next;
    });
    const render = () => {
      hooks.cursor = 0;
      return BattleEditorView({
        editor: current,
        change,
        species: catalog.species,
        master: catalog,
        selectionPolicy: demoBattleSelectionPolicy,
      });
    };
    const own = () =>
      elements(render()).find(
        (element) => element.props["aria-label"] === "自分の6枠",
      );
    const selects = () => fieldsByLabelAll(own(), "選出");
    const slotText = (index: number) => {
      const fieldsets = elements(own()).filter(
        (element) => element.type === "fieldset",
      );
      return text(fieldsets[index]?.props.children);
    };
    const opponentChoice = () =>
      elements(render()).find(
        (element) =>
          element.type === CatalogChoice &&
          (element.props as { label?: string }).label === "相手枠1",
      ) as unknown as ReactElement<{ onChange: (value: string) => void }>;
    const opponentSpecies = current.battle.opponent[0]?.speciesId;
    if (!opponentSpecies) throw new Error("Opponent species required");

    elements(own())
      .filter(
        (element) =>
          element.type === "button" &&
          text(element.props.children).endsWith("を場に出す"),
      )[3]
      ?.props.onClick?.();
    expect(current.battle.latest?.activeSlots.own).toEqual([
      current.battle.own[3]?.id,
    ]);

    expect(selects()).toHaveLength(6);
    expect(button(render(), "対戦開始").props.disabled).toBe(true);
    expect(text(render())).toContain("3体を選出してください。");

    selects()[2]?.props.onChange?.({ target: { value: "selected" } });
    selects()[0]?.props.onChange?.({ target: { value: "selected" } });
    expect(button(render(), "対戦開始").props.disabled).toBe(true);
    expect(selects()[1]?.props.disabled).toBe(false);

    selects()[4]?.props.onChange?.({ target: { value: "selected" } });
    expect(current.battle.own.map((member) => member?.selection.order)).toEqual(
      [2, null, 1, null, 3, null],
    );
    expect(selects()[1]?.props.disabled).toBe(true);
    expect(slotText(2)).toContain("選出順: 1番目");
    expect(slotText(0)).toContain("選出順: 2番目");
    expect(slotText(4)).toContain("選出順: 3番目");
    expect(button(render(), "対戦開始").props.disabled).toBe(false);

    const ownBeforeOpponent = structuredClone(current.battle.own);
    opponentChoice().props.onChange("");
    expect(current.battle.opponent).toEqual(Array(6).fill(null));
    expect(current.battle.own).toEqual(ownBeforeOpponent);
    expect(button(render(), "対戦開始").props.disabled).toBe(true);
    expect(text(render())).toContain("相手を1体以上入力してください。");
    opponentChoice().props.onChange(opponentSpecies);
    expect(button(render(), "対戦開始").props.disabled).toBe(false);

    selects()[2]?.props.onChange?.({ target: { value: "not-selected" } });
    expect(current.battle.own.map((member) => member?.selection.order)).toEqual(
      [1, null, null, null, 2, null],
    );
    selects()[2]?.props.onChange?.({ target: { value: "selected" } });
    expect(current.battle.own.map((member) => member?.selection.order)).toEqual(
      [1, null, 3, null, 2, null],
    );

    const opponent = structuredClone(current.battle.opponent);
    selects()[0]?.props.onChange?.({ target: { value: "not-selected" } });
    expect(button(render(), "対戦開始").props.disabled).toBe(true);
    expect(slotText(4)).toContain("選出順: 1番目");
    expect(slotText(2)).toContain("選出順: 2番目");
    expect(current.battle.opponent).toEqual(opponent);

    selects()[1]?.props.onChange?.({ target: { value: "selected" } });
    expect(current.battle.own.map((member) => member?.selection.order)).toEqual(
      [null, 3, 2, null, 1, null],
    );
    button(render(), "対戦開始").props.onClick?.();
    expect(current.battle.status).toBe("active");
    expect(current.battle.latest?.activeSlots.own).toEqual([
      current.battle.own[4]?.id,
    ]);
    expect(current.battle.opponent).toEqual(opponent);

    const activeOrder = fieldsByLabelAll(own(), "選出順");
    expect(activeOrder).toHaveLength(6);
    activeOrder[2]?.props.onChange?.({ target: { value: "" } });
    expect(current.battle.own[2]?.selection).toEqual({
      status: "selected",
      order: null,
    });
    fieldsByLabelAll(own(), "選出")[1]?.props.onChange?.({
      target: { value: "unknown" },
    });
    expect(current.battle.own[1]?.selection).toEqual({
      status: "unknown",
      order: null,
    });
  } finally {
    store.close();
  }
});

it("デモ選出の開始は選出順・相手枠・先発を引き継ぎ、連打で1回だけ開始する", async () => {
  const store = await createDemoBattleStore();
  const catalog = await createDemoBattleCatalog();
  try {
    const rows = await store.list();
    const preparing = rows[1]?.editor;
    if (!preparing) throw new Error("Preparing battle required");
    let current = preparing;
    for (const [slot, order] of [
      [2, 1],
      [0, 2],
      [4, 3],
    ] as const) {
      const member = current.battle.own[slot];
      if (!member) throw new Error("Own member required");
      current = editBattle(
        current,
        setSelection(current.battle, "own", member.id, {
          status: "selected",
          order,
        }),
      );
    }
    const before = structuredClone(current.battle);
    const change = vi.fn((next: BattleEditor) => {
      current = next;
    });
    const render = () => {
      hooks.cursor = 0;
      return BattleEditorView({
        editor: current,
        change,
        species: catalog.species,
        master: catalog,
        selectionPolicy: demoBattleSelectionPolicy,
      });
    };
    const start = button(render(), "対戦開始");
    expect(start.props.disabled).toBe(false);
    start.props.onClick?.();
    start.props.onClick?.();
    expect(change).toHaveBeenCalledTimes(1);
    expect(current.battle.status).toBe("active");
    expect(current.battle.own).toEqual(before.own);
    expect(current.battle.opponent).toEqual(before.opponent);
    expect(current.battle.latest?.activeSlots.own).toEqual([before.own[2]?.id]);
    expect(current.battle.latest?.activeSlots.opponent).toEqual([
      before.opponent[0]?.id,
    ]);
  } finally {
    store.close();
  }
});

it("開始保存に失敗した場合は対象の選出と相手枠を保持して選出中へ戻す", async () => {
  const store = await createDemoBattleStore();
  const catalog = await createDemoBattleCatalog();
  try {
    const rows = await store.list();
    const row = rows[1];
    if (!row) throw new Error("Preparing battle required");
    let initialEditor = row.editor;
    for (const [slot, order] of [
      [2, 1],
      [0, 2],
      [4, 3],
    ] as const) {
      const member = initialEditor.battle.own[slot];
      if (!member) throw new Error("Own member required");
      initialEditor = editBattle(
        initialEditor,
        setSelection(initialEditor.battle, "own", member.id, {
          status: "selected",
          order,
        }),
      );
    }
    const before = structuredClone(initialEditor.battle);
    const save = vi.fn(async () => {
      throw new Error("forced demo save failure");
    });
    const failingStore = { ...store, save };
    const initialBattle = {
      saved: { ...row, editor: initialEditor },
      catalog,
    };
    const render = () =>
      renderWorkspace(
        {} as SyncSession,
        failingStore,
        initialBattle,
        demoBattleSelectionPolicy,
      );
    const tree = render();
    const view = elements(tree).find(
      (element) => element.type === BattleEditorView,
    );
    if (!view) throw new Error("Missing battle editor");
    const dispatch = view.props.dispatch;
    if (!dispatch) throw new Error("Missing dispatch");
    dispatch((editor) => editBattle(editor, activateBattle(editor.battle)));
    await vi.waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    await vi.waitFor(() =>
      expect(text(render())).toContain("操作・保存に失敗しました"),
    );
    const after = editor(render());
    expect(after.battle.status).toBe("preparing");
    expect(after.battle.own).toEqual(before.own);
    expect(after.battle.opponent).toEqual(before.opponent);
  } finally {
    store.close();
  }
});

it("開始保存の失敗前に追加したUndoで選出を変更しない", async () => {
  const store = await createDemoBattleStore();
  const catalog = await createDemoBattleCatalog();
  try {
    const rows = await store.list();
    const row = rows[1];
    if (!row) throw new Error("Preparing battle required");
    let initialEditor = row.editor;
    for (const [slot, order] of [
      [2, 1],
      [0, 2],
      [4, 3],
    ] as const) {
      const member = initialEditor.battle.own[slot];
      if (!member) throw new Error("Own member required");
      initialEditor = editBattle(
        initialEditor,
        setSelection(initialEditor.battle, "own", member.id, {
          status: "selected",
          order,
        }),
      );
    }
    const before = structuredClone(initialEditor.battle);
    let rejectSave!: (reason?: unknown) => void;
    const pendingSave = new Promise<never>((_, reject) => {
      rejectSave = reject;
    });
    const save = vi
      .fn()
      .mockReturnValueOnce(pendingSave)
      .mockImplementation(async (battleId, sequence, next) => ({
        id: battleId,
        sequence: (sequence ?? -1) + 1,
        editor: next,
      }));
    const initialBattle = {
      saved: { ...row, editor: initialEditor },
      catalog,
    };
    const render = () =>
      renderWorkspace(
        {} as SyncSession,
        { ...store, save },
        initialBattle,
        demoBattleSelectionPolicy,
      );
    const view = elements(render()).find(
      (element) => element.type === BattleEditorView,
    );
    const dispatch = view?.props.dispatch;
    if (!dispatch) throw new Error("Missing dispatch");

    dispatch((current) => editBattle(current, activateBattle(current.battle)));
    await vi.waitFor(() => expect(save).toHaveBeenCalledOnce());
    dispatch((current) => moveBattleHistory(current, "undo"));
    rejectSave(new Error("forced demo save failure"));

    await vi.waitFor(() =>
      expect(text(render())).toContain("操作・保存に失敗しました"),
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(save).toHaveBeenCalledOnce();
    const after = editor(render());
    expect(after.battle.status).toBe("preparing");
    expect(after.battle.own).toEqual(before.own);
    expect(after.battle.opponent).toEqual(before.opponent);
  } finally {
    store.close();
  }
});

it("デモの終了取消は編集を保ち、確定連打は終了保存を重複せず次戦だけを表示する", async () => {
  const store = await createDemoBattleStore();
  const catalog = await createDemoBattleCatalog();
  vi.mocked(openBattleLocal).mockClear();
  const listLocalBattles = vi.fn();
  const loadCatalog = vi.fn();
  const loadTemporary = vi.fn();
  const restoreCloudBattle = vi.fn();
  const listCollection = vi.fn();
  const conflicts = vi.fn();
  const adoptBattleConflict = vi.fn();
  const retryBattleConflict = vi.fn();
  const recoverBattleConflict = vi.fn();
  const session = {
    owner: "owner",
    generation: 1,
    listLocalBattles,
    loadCatalog,
    loadTemporary,
    restoreCloudBattle,
    listCollection,
    conflicts,
    adoptBattleConflict,
    retryBattleConflict,
    recoverBattleConflict,
  } as unknown as SyncSession;
  const fetchSpy = vi.fn();
  const indexedDBOpen = vi.fn();
  const localStorageGetItem = vi.fn();
  const localStorageSetItem = vi.fn();
  const localStorage = {
    getItem: localStorageGetItem,
    setItem: localStorageSetItem,
    removeItem: vi.fn(),
  };
  const confirm = vi.fn(() => false);
  vi.stubGlobal("fetch", fetchSpy);
  vi.stubGlobal("indexedDB", { open: indexedDBOpen });
  vi.stubGlobal("localStorage", localStorage);
  vi.stubGlobal("window", { confirm, localStorage });
  try {
    const active = (await store.list())[0];
    if (!active) throw new Error("Active battle required");
    const initialBattle = prepareInitialBattle(active, catalog);
    let releaseSave!: () => void;
    const saveGate = new Promise<void>((resolve) => {
      releaseSave = resolve;
    });
    const save = vi.fn(async (...args: Parameters<typeof store.save>) => {
      if ((args[2] as BattleEditor).battle.status === "finished")
        await saveGate;
      return store.save(...args);
    });
    const finishedSaves = () =>
      save.mock.calls.filter(
        (call) => (call[2] as BattleEditor).battle.status === "finished",
      ).length;
    const onNextBattle = vi.fn();
    const render = () =>
      renderWorkspace(
        session,
        { ...store, save },
        initialBattle,
        demoBattleSelectionPolicy,
        undefined,
        undefined,
        undefined,
        onNextBattle,
      );
    const nextBattleButton = () =>
      elements(renderedEditor(render())).find(
        (element) =>
          element.type === "button" &&
          text(element.props.children) === "選出から次の対戦を始める",
      );
    const member = active.editor.battle.own[1];
    if (!member) throw new Error("Own member required");
    const view = elements(render()).find(
      (element) => element.type === BattleEditorView,
    );
    if (!view?.props.dispatch) throw new Error("Missing dispatch");
    view.props.dispatch((current) =>
      editBattle(
        current,
        setSelection(current.battle, "own", member.id, {
          status: "selected",
          order: 2,
        }),
      ),
    );
    await vi.waitFor(async () =>
      expect(
        (await store.load(active.id))?.editor.battle.own[1]?.selection,
      ).toEqual({ status: "selected", order: 2 }),
    );
    await vi.waitFor(() =>
      expect(openFieldset(render()).props.disabled).toBe(false),
    );
    const kept = structuredClone(editor(render()));
    const keptRow = await store.load(active.id);

    expect(nextBattleButton()).toBeUndefined();
    button(renderedEditor(render()), "結果を保存して終了").props.onClick?.();
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledTimes(1);
    expect(editor(render())).toEqual(kept);
    expect(await store.load(active.id)).toEqual(keptRow);

    confirm.mockReturnValue(true);
    const finish = button(renderedEditor(render()), "結果を保存して終了");
    finish.props.onClick?.();
    finish.props.onClick?.();
    await vi.waitFor(() => expect(save).toHaveBeenCalledTimes(2));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(finishedSaves()).toBe(1);
    expect((await store.load(active.id))?.editor.battle.status).toBe("active");
    expect(nextBattleButton()).toBeUndefined();
    expect(onNextBattle).not.toHaveBeenCalled();
    expect(openBattleLocal).not.toHaveBeenCalled();
    expect(listLocalBattles).not.toHaveBeenCalled();
    expect(loadCatalog).not.toHaveBeenCalled();
    expect(loadTemporary).not.toHaveBeenCalled();
    expect(restoreCloudBattle).not.toHaveBeenCalled();
    expect(listCollection).not.toHaveBeenCalled();
    expect(conflicts).not.toHaveBeenCalled();
    expect(adoptBattleConflict).not.toHaveBeenCalled();
    expect(retryBattleConflict).not.toHaveBeenCalled();
    expect(recoverBattleConflict).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(indexedDBOpen).not.toHaveBeenCalled();
    expect(localStorageGetItem).not.toHaveBeenCalled();
    expect(localStorageSetItem).not.toHaveBeenCalled();

    releaseSave();
    await vi.waitFor(() =>
      expect(
        button(renderedEditor(render()), "選出から次の対戦を始める"),
      ).toBeDefined(),
    );
    expect((await store.load(active.id))?.editor.battle.status).toBe(
      "finished",
    );
    expect(finishedSaves()).toBe(1);
    button(
      renderedEditor(render()),
      "選出から次の対戦を始める",
    ).props.onClick?.();
    expect(onNextBattle).toHaveBeenCalledTimes(1);
    expect(openBattleLocal).not.toHaveBeenCalled();
  } finally {
    store.close();
    vi.unstubAllGlobals();
  }
});

it("デモの終了後は別の選出中対戦を開き、選出ポリシーから開始する", async () => {
  const store = await createDemoBattleStore();
  const catalog = await createDemoBattleCatalog();
  const confirm = vi.fn(() => true);
  vi.stubGlobal("window", { confirm });
  vi.mocked(openBattleLocal).mockClear();
  try {
    const rows = await store.list();
    const active = rows[0];
    const preparing = rows[1];
    if (!active || !preparing)
      throw new Error("Demo battle scenarios required");
    const initialBattle = prepareInitialBattle(active, catalog);
    const battleIds = rows.map(({ id: battleId }) => battleId).sort();
    const render = () =>
      renderWorkspace(
        {} as SyncSession,
        store,
        initialBattle,
        demoBattleSelectionPolicy,
      );

    button(renderedEditor(render()), "結果を保存して終了").props.onClick?.();
    await vi.waitFor(async () =>
      expect((await store.load(active.id))?.editor.battle.status).toBe(
        "finished",
      ),
    );
    await vi.waitFor(() =>
      expect(openFieldset(render()).props.disabled).toBe(false),
    );
    field(render(), "保存対戦ID").props.onChange?.({
      target: { value: preparing.id },
    });
    button(render(), "開く").props.onClick?.();
    await vi.waitFor(() =>
      expect(editor(render()).battle.id).toBe(preparing.id),
    );

    const own = elements(renderedEditor(render())).find(
      (element) => element.props["aria-label"] === "自分の6枠",
    );
    const selections = fieldsByLabelAll(own, "選出");
    expect(selections).toHaveLength(6);
    for (const selection of selections.slice(0, 3))
      selection.props.onChange?.({ target: { value: "selected" } });
    await vi.waitFor(async () => {
      const row = await store.load(preparing.id);
      expect(row?.editor.battle.status).toBe("preparing");
      expect(
        row?.editor.battle.own.filter(
          (member) => member?.selection.status === "selected",
        ),
      ).toHaveLength(3);
    });
    await vi.waitFor(() =>
      expect(openFieldset(render()).props.disabled).toBe(false),
    );

    const start = button(renderedEditor(render()), "対戦開始");
    expect(start.props.disabled).toBe(false);
    start.props.onClick?.();
    await vi.waitFor(async () =>
      expect((await store.load(preparing.id))?.editor.battle.status).toBe(
        "active",
      ),
    );
    const after = await store.list();
    expect(after.map(({ id: battleId }) => battleId).sort()).toEqual(battleIds);
    const started = after.find(({ id: battleId }) => battleId === preparing.id);
    expect(started?.editor.battle.latest?.activeSlots.own).toEqual([
      preparing.editor.battle.own[0]?.id,
    ]);
    expect(started?.editor.battle.latest?.activeSlots.opponent).toEqual([
      preparing.editor.battle.opponent[0]?.id,
    ]);
    expect(openBattleLocal).not.toHaveBeenCalled();
  } finally {
    store.close();
    vi.unstubAllGlobals();
  }
});

it("通常版の開始保存に失敗しても開始済み入力を保持して再試行できる", async () => {
  let preparing = startable(initial());
  const own = preparing.battle.own[0];
  const opponent = preparing.battle.opponent[0];
  if (!own || !opponent) throw new Error("Missing members");
  preparing = createBattleEditor(
    setSelection(
      setSelection(preparing.battle, "own", own.id, {
        status: "selected",
        order: 1,
      }),
      "opponent",
      opponent.id,
      { status: "selected", order: 1 },
    ),
  );
  const saved = { id: preparing.battle.id, sequence: 3, editor: preparing };
  const save = vi
    .fn()
    .mockRejectedValueOnce(new Error("Write failed"))
    .mockImplementation(async (battleId, sequence, next) => ({
      id: battleId,
      sequence: sequence + 1,
      editor: next,
    }));
  const render = () => renderWorkspace();
  render();
  hooks.values[0] = { load: vi.fn(), save };
  hooks.values[1] = saved;
  hooks.values[7] = [{ id: build.speciesId, nameJa: "試験甲" }];
  hooks.values[8] = calculationCatalog();

  const start = button(renderedEditor(render()), "対戦開始");
  start.props.onClick?.();
  await vi.waitFor(() => expect(save).toHaveBeenCalledTimes(1));
  await vi.waitFor(() =>
    expect(text(render())).toContain("操作・保存に失敗しました"),
  );
  expect(editor(render()).battle.status).toBe("active");
  button(render(), "端末保存を再試行").props.onClick?.();
  await vi.waitFor(() => expect(save).toHaveBeenCalledTimes(2));
  await vi.waitFor(() =>
    expect(hooks.values[1]).toMatchObject({
      sequence: 4,
      editor: { battle: { status: "active" } },
    }),
  );
  expect(save.mock.calls.map((call) => call.slice(0, 2))).toEqual([
    [saved.id, 3],
    [saved.id, 3],
  ]);
});

it("デモ保存先で読込・連続編集・競合後の未保存入力を保持する", async () => {
  vi.mocked(openBattleLocal).mockClear();
  const store = await createDemoBattleStore();
  const fetchSpy = vi.fn();
  const indexedDBOpen = vi.fn();
  const listLocalBattles = vi.fn();
  const loadCatalog = vi.fn();
  const loadTemporary = vi.fn();
  const restoreCloudBattle = vi.fn();
  const listCollection = vi.fn();
  const conflicts = vi.fn();
  const adoptBattleConflict = vi.fn();
  const retryBattleConflict = vi.fn();
  const recoverBattleConflict = vi.fn();
  const localStorageGetItem = vi.fn();
  const localStorageSetItem = vi.fn();
  const session = {
    owner: "owner",
    generation: 1,
    listLocalBattles,
    loadCatalog,
    loadTemporary,
    restoreCloudBattle,
    listCollection,
    conflicts,
    adoptBattleConflict,
    retryBattleConflict,
    recoverBattleConflict,
  } as unknown as SyncSession;
  vi.stubGlobal("fetch", fetchSpy);
  vi.stubGlobal("indexedDB", { open: indexedDBOpen });
  const localStorage = {
    getItem: localStorageGetItem,
    setItem: localStorageSetItem,
    removeItem: vi.fn(),
  };
  vi.stubGlobal("localStorage", localStorage);
  vi.stubGlobal("window", { localStorage });

  try {
    const initial = (await store.list())[0];
    if (!initial) throw new Error("Missing demo battle");
    const own = initial.editor.battle.own[0];
    if (!own) throw new Error("Missing demo battle member");
    const firstEditor = editBattle(
      initial.editor,
      setSelection(initial.editor.battle, "own", own.id, {
        status: "unknown",
        order: null,
      }),
    );
    const secondEditor = editBattle(
      firstEditor,
      setSelection(firstEditor.battle, "own", own.id, {
        status: "selected",
        order: 2,
      }),
    );
    const latest = editBattle(
      secondEditor,
      setSelection(secondEditor.battle, "own", own.id, {
        status: "selected",
        order: 1,
      }),
    );
    const stale = editBattle(
      secondEditor,
      finishBattle(secondEditor.battle, {
        outcome: "loss",
        reason: "合成対戦の終了",
        tags: ["デモ"],
        memo: "",
        finishedAt: "2026-12-31T00:00:00.000Z",
      }),
    );
    const render = () => renderWorkspace(session, store);
    const runEffect = (index: number) => {
      const effect = hooks.effects[index] as unknown as
        | (() => unknown)
        | undefined;
      return effect?.();
    };

    const initialView = render();
    expect(text(initialView)).toContain(
      "手動編集をメモリ内のデモ記録へ保存します。デモ終了時に破棄されます。",
    );
    expect(text(initialView)).toContain(
      "開くデモの保存対戦がまだ選ばれていません。",
    );
    expect(text(initialView)).toContain("保存対戦を選び、「開く」を押します。");
    expect(text(initialView)).not.toContain("構築未選択");
    expect(() => button(initialView, "構築一覧を更新")).toThrow();
    expect(() =>
      field(initialView, "構築ID（空欄なら保存対戦を復元）"),
    ).toThrow();
    const connectionCleanup = runEffect(0);
    if (typeof connectionCleanup === "function") connectionCleanup();
    expect(openBattleLocal).not.toHaveBeenCalled();
    expect(indexedDBOpen).not.toHaveBeenCalled();

    field(render(), "保存対戦ID").props.onChange?.({
      target: { value: initial.id },
    });
    button(render(), "開く").props.onClick?.();
    await vi.waitFor(() => expect(hooks.values[1]).toEqual(initial));
    expect(hooks.values[8]).toEqual(
      expect.objectContaining({
        dataVersion: initial.editor.battle.versions.dataVersion,
      }),
    );
    expect(() => button(render(), "この対戦の最新版と比較")).toThrow();
    expect(loadCatalog).not.toHaveBeenCalled();
    expect(restoreCloudBattle).not.toHaveBeenCalled();

    const columns = elements(renderedEditor(render())).find(
      (element) => element.type === BattleColumns,
    );
    if (!columns) throw new Error("Missing battle columns");
    const workspaceHooks = {
      values: hooks.values,
      cursor: hooks.cursor,
      effects: hooks.effects,
    };
    hooks.values = [];
    hooks.cursor = 0;
    hooks.effects = [];
    try {
      const renderColumns = () => {
        hooks.cursor = 0;
        return elements(
          BattleColumns(columns.props as Parameters<typeof BattleColumns>[0]),
        );
      };
      renderColumns();
      hooks.effects[0]?.();
      const sliders = renderColumns().filter(
        (element) => element.type === "input",
      );
      sliders[0]?.props.onChange?.({ target: { value: "30" } });
      expect(
        renderColumns().find((element) => element.type === "div")?.props.style,
      ).toEqual({
        display: "grid",
        gridTemplateColumns: "minmax(0, 30fr) minmax(0, 45fr) minmax(0, 25fr)",
        gap: "1rem",
      });
    } finally {
      hooks.values = workspaceHooks.values;
      hooks.cursor = workspaceHooks.cursor;
      hooks.effects = workspaceHooks.effects;
    }
    expect(localStorageGetItem).not.toHaveBeenCalled();
    expect(localStorageSetItem).not.toHaveBeenCalled();

    const missingId = "00000000-0000-4000-8000-000000000999";
    field(render(), "保存対戦ID").props.onChange?.({
      target: { value: missingId },
    });
    button(render(), "開く").props.onClick?.();
    await vi.waitFor(() =>
      expect(hooks.values[10]).toMatchObject({
        text: "このデモ記録に登録されていない保存対戦IDです。",
      }),
    );
    expect(hooks.values[1]).toEqual(initial);
    expect(loadCatalog).not.toHaveBeenCalled();
    expect(restoreCloudBattle).not.toHaveBeenCalled();

    hooks.effects = [];
    render();
    const inferenceCleanup = runEffect(4);
    await Promise.resolve();
    if (typeof inferenceCleanup === "function") inferenceCleanup();
    expect(loadTemporary).not.toHaveBeenCalled();

    const firstView = elements(render()).find(
      (element) => element.type === BattleEditorView,
    ) as ReactElement<{ change: (editor: BattleEditor) => void }> | undefined;
    if (!firstView) throw new Error("Missing battle editor");
    firstView.props.change(firstEditor);
    await vi.waitFor(async () =>
      expect((await store.load(initial.id))?.sequence).toBe(1),
    );
    await vi.waitFor(() =>
      expect(hooks.values[1]).toMatchObject({ sequence: 1 }),
    );
    expect(text(render())).toContain(
      "メモリ内のデモ記録に保存しました。デモ終了時に破棄されます。",
    );
    expect(text(render())).not.toContain("端末に保存しました。");

    const secondView = elements(render()).find(
      (element) => element.type === BattleEditorView,
    ) as ReactElement<{ change: (editor: BattleEditor) => void }> | undefined;
    if (!secondView) throw new Error("Missing second battle editor");
    secondView.props.change(secondEditor);
    await vi.waitFor(async () =>
      expect((await store.load(initial.id))?.sequence).toBe(2),
    );
    await vi.waitFor(() =>
      expect(hooks.values[1]).toMatchObject({ sequence: 2 }),
    );

    const otherTab = await store.save(initial.id, 2, latest);
    const conflictView = elements(render()).find(
      (element) => element.type === BattleEditorView,
    ) as ReactElement<{ change: (editor: BattleEditor) => void }> | undefined;
    if (!conflictView) throw new Error("Missing conflict editor");
    conflictView.props.change(stale);
    await vi.waitFor(() =>
      expect(button(render(), "最新のデモ記録と比較")).toBeDefined(),
    );
    expect(text(render())).toContain("デモ記録の保存と競合しました。");
    button(render(), "最新のデモ記録と比較").props.onClick?.();
    await vi.waitFor(() => {
      const rendered = render();
      expect(
        elements(rendered).find(
          (element) =>
            element.type === "h4" &&
            text(element.props.children) === "最新のデモ記録",
        ),
      ).toBeDefined();
      expect(
        elements(rendered).some(
          (element) =>
            element.type === "pre" &&
            element.props.children === JSON.stringify(otherTab.editor, null, 2),
        ),
      ).toBe(true);
    });

    const displayed = elements(render()).find(
      (element) => element.type === BattleEditorView,
    ) as ReactElement<{ editor: BattleEditor }> | undefined;
    expect(displayed?.props.editor).toEqual(stale);
    expect(await store.load(initial.id)).toEqual(otherTab);

    hooks.effects = [];
    render();
    const syncCleanup = runEffect(3);
    await new Promise((resolve) => setTimeout(resolve, 0));
    if (typeof syncCleanup === "function") syncCleanup();
    expect(listLocalBattles).not.toHaveBeenCalled();
    expect(loadCatalog).not.toHaveBeenCalled();
    expect(loadTemporary).not.toHaveBeenCalled();
    expect(restoreCloudBattle).not.toHaveBeenCalled();
    expect(listCollection).not.toHaveBeenCalled();
    expect(conflicts).not.toHaveBeenCalled();
    expect(adoptBattleConflict).not.toHaveBeenCalled();
    expect(retryBattleConflict).not.toHaveBeenCalled();
    expect(recoverBattleConflict).not.toHaveBeenCalled();
    expect(localStorageGetItem).not.toHaveBeenCalled();
    expect(localStorageSetItem).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(indexedDBOpen).not.toHaveBeenCalled();
  } finally {
    store.close();
    vi.unstubAllGlobals();
  }
});
