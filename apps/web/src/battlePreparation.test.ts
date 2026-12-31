import { beforeEach, expect, it, vi } from "vitest";
import {
  battleSchema,
  checkBattleStart,
  setLatestState,
  setOpponent,
  setSelection,
} from "../../../packages/domain/src/battle";
import {
  individualSchema,
  partySchema,
  showdownIdSchema,
  uuidSchema,
} from "../../../packages/domain/src/index";
import { checkTeam } from "../../../packages/master/src/catalog.mjs";
import { SyncSession } from "../../../packages/sync/src/session.mjs";
import rawBuild from "../../../tests/fixtures/domain/build-v1.json";
import fixture from "../../../tests/fixtures/m04-catalog.json";
import {
  activateSelectedBattle,
  prepareInitialBattle,
  prepareSessionBattle,
} from "./battlePreparation";
import { createDemoBattleStore } from "./demo/battles";
import { createDemoBattleCatalog } from "./demo/catalog";
import {
  demoBattleStartBlockedReason,
  selectDemoBattleMember,
} from "./demo/selection";

beforeEach(() => {
  const rows = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => rows.get(key) ?? null,
    setItem: (key: string, value: string) => rows.set(key, value),
    removeItem: (key: string) => rows.delete(key),
  });
});

const individual = individualSchema.parse({
  schemaVersion: 1,
  revision: 0,
  id: rawBuild.id,
  kind: "individual",
  build: {
    ...rawBuild,
    speciesId: "alpha",
    natureId: "hardy",
    abilityId: "pressure",
    statPoints: { hp: 0, atk: 0, def: 0, spa: 0, spd: 0, spe: 0 },
    moves: ["tackle"],
  },
  boxId: null,
  memo: "原本",
});
const party = partySchema.parse({
  schemaVersion: 1,
  revision: 0,
  id: "00000000-0000-4000-8000-000000000002",
  kind: "party",
  name: "構築",
  dataVersion: fixture.dataVersion,
  rulesetId: "synthetic",
  engineVersion: "m02-v2",
  slots: [individual.id, null, null, null, null, null],
});
const options = {
  id: "00000000-0000-4000-8000-000000000003",
  startedAt: "2026-12-06T00:00:00.000Z",
  nextPokemonId: () => "00000000-0000-4000-8000-000000000004",
};
function session() {
  return {
    owner: "owner" as string | null,
    generation: 1,
    listLocalBattles: vi.fn<SyncSession["listLocalBattles"]>(async () => []),
    confirmBattleStart: vi.fn<SyncSession["confirmBattleStart"]>(
      async () => {},
    ),
    loadCatalog: vi.fn<SyncSession["loadCatalog"]>(async () => ({
      ...structuredClone(fixture),
      schemaVersion: 1,
      status: "fresh",
    })),
    loadCollection: vi.fn<SyncSession["loadCollection"]>(async (id) => {
      const payload = structuredClone(id === party.id ? party : individual);
      return { resourceId: payload.id, revision: payload.revision, payload };
    }),
  };
}

it("未認証では読まず、準備の各読取中の所有者・世代変更後はコピーを返さない", async () => {
  const signedOut = session();
  signedOut.owner = null;
  await expect(
    prepareSessionBattle(signedOut, party.id, options),
  ).rejects.toThrow("Session changed");
  expect(signedOut.loadCollection).not.toHaveBeenCalled();
  expect(signedOut.loadCatalog).not.toHaveBeenCalled();

  for (const stage of ["party", "catalog", "individual"] as const) {
    for (const change of ["owner", "generation"] as const) {
      const api = session();
      const invalidate = () => {
        if (change === "owner") api.owner = "other-owner";
        else api.generation += 1;
      };
      if (stage === "catalog") {
        api.loadCatalog.mockImplementationOnce(async () => {
          invalidate();
          return { ...fixture, schemaVersion: 1, status: "fresh" };
        });
      } else {
        api.loadCollection.mockImplementation(async (id) => {
          if (
            (stage === "party" && id === party.id) ||
            (stage === "individual" && id === individual.id)
          )
            invalidate();
          const payload = structuredClone(id === party.id ? party : individual);
          return {
            resourceId: payload.id,
            revision: payload.revision,
            payload,
          };
        });
      }
      await expect(
        prepareSessionBattle(api, party.id, options),
      ).rejects.toThrow("Session changed");
      expect(api.loadCollection).toHaveBeenCalledTimes(
        stage === "individual" ? 2 : 1,
      );
      expect(api.loadCatalog).toHaveBeenCalledTimes(stage === "party" ? 0 : 1);
    }
  }
});

it("認証済み読取と固定カタログから合法な開始時コピーを作り、原本と相手の不明を保持する", async () => {
  const api = session();
  const before = structuredClone(individual);
  const result = await prepareSessionBattle(api, party.id, options);
  expect(api.loadCollection.mock.calls).toEqual([[party.id], [individual.id]]);
  expect(api.loadCatalog).toHaveBeenCalledWith(party.dataVersion);
  expect(result.battle.own[0]).toMatchObject({
    id: options.nextPokemonId(),
    startBuild: individual.build,
    selection: { status: "unknown", order: null },
  });
  expect(result.battle.opponent).toEqual(Array(6).fill(null));
  expect(result.battle.latest?.activeSlots).toEqual({ own: [], opponent: [] });
  const member = result.battle.own[0];
  if (!member?.startBuild) throw new Error("Copy required");
  member.startBuild.moves.length = 0;
  expect(individual).toEqual(before);
});

it("開始判定はルール未指定で保存した個体にも対戦に固定したルールを適用し、判定結果と理由を返す", async () => {
  const api = session();
  const prepared = await prepareSessionBattle(api, party.id, options);
  prepared.complete();
  const member = prepared.battle.own[0];
  if (!member) throw new Error("Member required");
  const selected = setSelection(prepared.battle, "own", member.id, {
    status: "selected",
    order: 1,
  });
  const before = structuredClone(selected);
  const review = (input: unknown) =>
    checkBattleStart(input, (rulesetId, builds) =>
      checkTeam(fixture.master, rulesetId, builds),
    );
  expect(review(selected)).toEqual({ status: "legal", reasons: [] });
  const illegal = structuredClone(selected);
  if (!illegal.own[0]?.startBuild) throw new Error("Start build required");
  illegal.own[0].startBuild.level = 51;
  illegal.own[0].startBuild.moves = [showdownIdSchema.parse("unknown")];
  expect(review(illegal)).toEqual({
    status: "illegal",
    reasons: ["Level", "Moves unavailable"],
  });
  const empty = structuredClone(selected);
  if (!empty.latest) throw new Error("Latest state required");
  empty.own = Array(6).fill(null);
  empty.latest.activeSlots.own = [];
  empty.latest.pokemon = [];
  expect(review(empty)).toEqual({ status: "illegal", reasons: ["Team size"] });
  expect(
    review({
      ...selected,
      versions: { ...selected.versions, rulesetId: "missing" },
    }),
  ).toEqual({
    status: "unsupported",
    reasons: ["Unknown or unsupported ruleset"],
  });
  expect(
    review({
      ...selected,
      versions: { ...selected.versions, rulesetId: "未選択" },
    }),
  ).toEqual({ status: "unrestricted", reasons: [] });
  expect(selected).toEqual(before);
});

it("開始判定は選出状態や空枠を含む自軍の全構築を再検査し、元の選出を変えない", async () => {
  const api = session();
  const prepared = await prepareSessionBattle(api, party.id, options);
  prepared.complete();
  const member = prepared.battle.own[0];
  if (!member) throw new Error("Member required");
  const selected = setSelection(prepared.battle, "own", member.id, {
    status: "selected",
    order: 1,
  });
  if (!selected.latest) throw new Error("Latest state required");
  const violating = structuredClone(member);
  violating.id = uuidSchema.parse("00000000-0000-4000-8000-000000000005");
  violating.revealed.pokemonId = violating.id;
  if (!violating.startBuild) throw new Error("Start build required");
  violating.startBuild = {
    ...violating.startBuild,
    id: uuidSchema.parse("00000000-0000-4000-8000-000000000006"),
    level: 51,
    moves: [showdownIdSchema.parse("unknown")],
  };
  const state = selected.latest.pokemon[0];
  if (!state) throw new Error("Pokemon state required");
  const battle = structuredClone(selected);
  battle.own[5] = violating;
  battle.latest?.pokemon.push({
    ...structuredClone(state),
    pokemonId: violating.id,
  });
  const before = structuredClone(battle);
  expect(
    checkBattleStart(battle, (rulesetId, builds) =>
      checkTeam(fixture.master, rulesetId, builds),
    ),
  ).toEqual({
    status: "illegal",
    reasons: ["Species clause", "Level", "Moves unavailable"],
  });
  expect(battle).toEqual(before);
  expect(battle.own[0]?.selection).toEqual({ status: "selected", order: 1 });
  expect(battle.own[5]?.selection).toEqual({ status: "unknown", order: null });
});

it("既存の対戦復元では開始時のルール再検査を行わず、保存済み入力を返す", async () => {
  const api = session();
  const prepared = await prepareSessionBattle(api, party.id, options);
  prepared.complete();
  const restored = structuredClone(prepared.battle);
  const member = restored.own[0];
  if (!member?.startBuild) throw new Error("Start build required");
  member.startBuild.moves = [showdownIdSchema.parse("unknown")];
  localStorage.setItem(
    `poke-ciel-battle-start-v1:${JSON.stringify([api.owner, party.id])}`,
    JSON.stringify(restored),
  );
  api.loadCollection.mockClear();
  const result = await prepareSessionBattle(api, party.id, options);
  expect(result.battle).toEqual(restored);
  expect(api.loadCollection).not.toHaveBeenCalled();
});

it("不一致参照・未知エンジン・未知カタログ・非合法構築を拒否する", async () => {
  for (const patch of [
    { resourceId: individual.id },
    { revision: 1 },
    { payload: { ...party, id: individual.id } },
    { payload: { ...party, engineVersion: "unknown" } },
    { payload: { ...party, rulesetId: "unknown" } },
  ]) {
    const api = session();
    api.loadCollection.mockResolvedValueOnce({
      resourceId: party.id,
      revision: 0,
      payload: party,
      ...patch,
    });
    await expect(
      prepareSessionBattle(api, party.id, options),
    ).rejects.toThrow();
  }
  const api = session();
  api.loadCatalog.mockResolvedValueOnce({
    ...fixture,
    dataVersion: "wrong",
    schemaVersion: 1,
    status: "fresh",
  });
  await expect(prepareSessionBattle(api, party.id, options)).rejects.toThrow(
    "Catalog version",
  );
  expect(api.loadCollection).toHaveBeenCalledTimes(1);
});

it("登録個体の参照不一致・失敗・非合法技をコピーとして採用しない", async () => {
  for (const patch of [
    { resourceId: party.id },
    { revision: 1 },
    {
      payload: {
        ...individual,
        id: party.id,
        build: { ...individual.build, id: party.id },
      },
    },
    {
      payload: {
        ...individual,
        build: {
          ...individual.build,
          moves: [showdownIdSchema.parse("unknown")],
        },
      },
    },
  ]) {
    const api = session();
    api.loadCollection.mockResolvedValueOnce({
      resourceId: party.id,
      revision: 0,
      payload: party,
    });
    api.loadCollection.mockResolvedValueOnce({
      resourceId: individual.id,
      revision: 0,
      payload: individual,
      ...patch,
    });
    await expect(
      prepareSessionBattle(api, party.id, options),
    ).rejects.toThrow();
  }
  const api = session();
  api.loadCollection.mockRejectedValueOnce(new Error("403"));
  await expect(prepareSessionBattle(api, party.id, options)).rejects.toThrow(
    "403",
  );
  expect(api.loadCatalog).not.toHaveBeenCalled();
});

it("保存カタログでも版一致と合法性を要求し、空構築を拒否する", async () => {
  const api = session();
  api.loadCatalog.mockResolvedValue({
    ...fixture,
    schemaVersion: 1,
    status: "stale",
  });
  const prepared = await prepareSessionBattle(api, party.id, options);
  expect(prepared.catalog.status).toBe("stale");
  prepared.complete();
  api.loadCollection.mockResolvedValueOnce({
    resourceId: party.id,
    revision: 0,
    payload: { ...party, slots: Array(6).fill(null) },
  });
  await expect(prepareSessionBattle(api, party.id, options)).rejects.toThrow();
});

it("編集開始前にサーバーでコピーを確定し、失敗や所有者変更なら開始しない", async () => {
  const api = session();
  const result = await prepareSessionBattle(api, party.id, options);
  expect(api.confirmBattleStart).toHaveBeenCalledWith(result.battle);
  api.confirmBattleStart.mockRejectedValueOnce(new Error("offline"));
  await expect(prepareSessionBattle(api, party.id, options)).rejects.toThrow(
    "offline",
  );
  api.confirmBattleStart.mockImplementationOnce(async () => {
    api.generation++;
  });
  await expect(prepareSessionBattle(api, party.id, options)).rejects.toThrow(
    "Session changed",
  );
});

it("応答消失後は端末の同じ開始IDとコピーで確認し、構築を再取得しない", async () => {
  const api = session();
  const prepared = await prepareSessionBattle(api, party.id, options);
  api.listLocalBattles.mockResolvedValueOnce([
    {
      resourceId: prepared.battle.id,
      status: "pending",
      payload: prepared.battle,
    },
  ]);
  api.loadCollection.mockClear();
  const retried = await prepareSessionBattle(api, party.id, {
    ...options,
    id: "00000000-0000-4000-8000-000000000099",
  });
  expect(retried.battle).toEqual(prepared.battle);
  expect(api.loadCollection).not.toHaveBeenCalled();
  expect(api.confirmBattleStart).toHaveBeenLastCalledWith(prepared.battle);
});

it.each([
  "synced",
  "conflict",
  "blocked",
] as const)("%sの開始コピーを再利用せず新しいIDで最新版を取得する", async (status) => {
  const api = session();
  const previous = await prepareSessionBattle(api, party.id, options);
  previous.complete();
  api.listLocalBattles.mockResolvedValueOnce([
    {
      resourceId: previous.battle.id,
      status,
      payload: previous.battle,
    },
  ]);
  api.loadCollection.mockClear();
  const next = await prepareSessionBattle(api, party.id, {
    ...options,
    id: "00000000-0000-4000-8000-000000000099",
  });
  expect(next.battle.id).not.toBe(previous.battle.id);
  expect(api.loadCollection).toHaveBeenCalledWith(party.id);
});

it("応答消失後に定期同期が完了しても元の開始コピーを使い、editor保存完了まで保持する", async () => {
  const api = session();
  api.confirmBattleStart.mockRejectedValueOnce(new Error("response lost"));
  await expect(prepareSessionBattle(api, party.id, options)).rejects.toThrow(
    "response lost",
  );
  const original = api.confirmBattleStart.mock.calls[0]?.[0];
  if (!original) throw new Error("Start request required");
  // The periodic sync acknowledges the create before the user retries.
  api.listLocalBattles.mockResolvedValue([
    {
      resourceId: options.id,
      status: "synced",
      payload: original as Awaited<
        ReturnType<typeof prepareSessionBattle>
      >["battle"],
    },
  ]);
  api.loadCollection.mockClear();
  api.loadCollection.mockRejectedValue(new Error("collection changed"));
  const retryOptions = {
    ...options,
    id: "00000000-0000-4000-8000-000000000099",
  };
  const retried = await prepareSessionBattle(api, party.id, retryOptions);
  expect(retried.battle).toEqual(original);
  expect(api.loadCollection).not.toHaveBeenCalled();
  // Preparation success alone must not clear the request: editor save can fail.
  const afterSaveFailure = await prepareSessionBattle(
    api,
    party.id,
    retryOptions,
  );
  expect(afterSaveFailure.battle).toEqual(original);
  expect(api.confirmBattleStart).toHaveBeenLastCalledWith(original);
  afterSaveFailure.complete();
  api.loadCollection.mockReset().mockImplementation(session().loadCollection);
  const next = await prepareSessionBattle(api, party.id, retryOptions);
  expect(next.battle.id).toBe(retryOptions.id);
  expect(api.loadCollection).toHaveBeenCalledWith(party.id);
});

it("開始競合を取り下げると開始キャッシュを解除し、最新版から別IDで準備する", async () => {
  const api = session();
  api.confirmBattleStart.mockRejectedValueOnce(
    new Error("battle start rejected"),
  );
  await expect(prepareSessionBattle(api, party.id, options)).rejects.toThrow();
  const original = battleSchema.parse(
    api.confirmBattleStart.mock.calls[0]?.[0],
  );
  const sync = new SyncSession();
  const internal = sync as unknown as {
    owner: string | null;
    publish: () => Promise<void>;
    store: { discardCreateConflict: () => Promise<void> };
    comparisons: WeakMap<object, object>;
  };
  internal.owner = api.owner;
  vi.spyOn(internal, "publish").mockResolvedValue();
  vi.spyOn(sync, "tick").mockResolvedValue();
  const discard = vi.fn(async () => {});
  internal.store = { discardCreateConflict: discard };
  const report = {
    local: original,
    server: null,
    httpStatus: 404,
    operation: "create",
  };
  internal.comparisons.set(report, {
    operation: "create",
    payload: original,
    resourceId: original.id,
  });
  await sync.resolveCreateConflict(
    report as unknown as Parameters<SyncSession["resolveCreateConflict"]>[0],
  );
  expect(discard).toHaveBeenCalledOnce();
  api.loadCollection.mockImplementation(async (id) => {
    const payload =
      id === party.id
        ? { ...party, revision: 1 }
        : {
            ...individual,
            revision: 1,
            memo: "最新版",
            build: { ...individual.build, revision: 1 },
          };
    return { resourceId: id, revision: 1, payload };
  });
  const next = await prepareSessionBattle(api, party.id, {
    ...options,
    id: "00000000-0000-4000-8000-000000000099",
  });
  expect(next.battle.id).not.toBe(original.id);
  expect(next.battle.partyRevision).toBe(1);
  expect(next.battle.own[0]?.startBuild).toEqual({
    ...individual.build,
    revision: 1,
  });
  expect(api.loadCollection).toHaveBeenCalledTimes(4);
});

it("合成対戦の先頭行と版一致カタログから独立した初期状態を返す", async () => {
  const { row, catalog } = await demoBattleInputs();
  const expectedSaved = structuredClone(row);
  const expectedCatalog = structuredClone(catalog);
  const result = await prepareInitialBattle(row, catalog);

  expect(result.saved).toEqual(expectedSaved);
  const battle = row.editor.battle;
  for (const side of ["own", "opponent"] as const) {
    const activeId = battle.latest?.activeSlots[side][0];
    expect(
      battle.latest?.pokemon.find(({ pokemonId }) => pokemonId === activeId)
        ?.maxHp,
    ).toBe(155);
  }
  expect(result.saved.id).toBe(row.id);
  expect(result.saved.sequence).toBe(row.sequence);
  expect(result.saved.editor).toEqual(row.editor);
  expect(result.catalog).toEqual(expectedCatalog);
  expect(result.catalog.dataVersion).toBe(
    row.editor.battle.versions.dataVersion,
  );
  expect(result.saved).not.toBe(row);
  expect(result.catalog).not.toBe(catalog);

  row.sequence += 1;
  row.editor.battle.own.length = 0;
  catalog.species.length = 0;
  catalog.moves.length = 0;
  expect(result.saved).toEqual(expectedSaved);
  expect(result.catalog).toEqual(expectedCatalog);
});

it("カタログ版が対戦と一致しない場合は初期状態を作らない", async () => {
  const { row, catalog } = await demoBattleInputs();
  catalog.dataVersion = "other-version";

  await expectInitialRejected(row, catalog);
});

it("未対応のエンジン版では初期状態を作らない", async () => {
  const { row, catalog } = await demoBattleInputs();
  row.editor.battle.versions.engineVersion = "m02-unknown";

  await expectInitialRejected(row, catalog);
});

it.each([
  "own",
  "opponent",
] as const)("%s側の対象種族がカタログにない場合は初期状態を作らない", async (side) => {
  const { row, catalog } = await demoBattleInputs();
  const battle = row.editor.battle;
  const targetId = battle.latest?.activeSlots[side][0];
  const target = (side === "own" ? battle.own : battle.opponent).find(
    (member) => member?.id === targetId,
  );
  if (!target) throw new Error("Target member required");
  catalog.species = catalog.species.filter(({ id }) => id !== target.speciesId);

  await expectInitialRejected(row, catalog);
});

it.each([
  "own",
  "opponent",
] as const)("%s側の入力最大HPが計算用構築と一致しない場合は初期状態を作らない", async (side) => {
  const { row, catalog } = await demoBattleInputs();
  const battle = row.editor.battle;
  const targetId = battle.latest?.activeSlots[side][0];
  const target = battle.latest?.pokemon.find(
    ({ pokemonId }) => pokemonId === targetId,
  );
  if (!target) throw new Error("Target HP required");
  target.maxHp = 9999;

  await expectInitialRejected(row, catalog);
});

it.each([
  "own",
  "opponent",
] as const)("%s側の現在HPが未入力・割合表示でも最大HPが欠ける場合は初期状態を作らない", async (side) => {
  const { row, catalog } = await demoBattleInputs();
  const battle = row.editor.battle;
  const targetId = battle.latest?.activeSlots[side][0];
  const target = battle.latest?.pokemon.find(
    ({ pokemonId }) => pokemonId === targetId,
  );
  if (!target) throw new Error("Target HP required");

  target.maxHp = null;
  target.state.currentHp = null;
  await expectInitialRejected(row, catalog);
  target.state.currentHp = {
    kind: "rounded-percent",
    value: 50,
    full: null,
    fainted: null,
  };
  await expectInitialRejected(row, catalog);
});

it("最新状態がない場合は初期状態を作らない", async () => {
  const { row, catalog } = await demoBattleInputs();
  row.editor.battle.latest = null;

  await expectInitialRejected(row, catalog);
});

it.each([
  "own",
  "opponent",
] as const)("%s側のactiveSlotsが欠けている場合は初期状態を作らない", async (side) => {
  const { row, catalog } = await demoBattleInputs();
  const latest = row.editor.battle.latest;
  if (!latest) throw new Error("Latest state required");
  latest.activeSlots[side] = [];

  await expectInitialRejected(row, catalog);
});

it.each([
  "own",
  "opponent",
] as const)("%s側の対象HP行がlatest.pokemonにない場合は初期状態を作らない", async (side) => {
  const { row, catalog } = await demoBattleInputs();
  const latest = row.editor.battle.latest;
  if (!latest) throw new Error("Latest state required");
  const targetId = latest.activeSlots[side][0];
  if (!targetId) throw new Error("Target required");
  latest.pokemon = latest.pokemon.filter(
    ({ pokemonId }) => pokemonId !== targetId,
  );

  await expectInitialRejected(row, catalog);
});

it("デモの選出は6枠から順に3体まで選び、解除後に順番を詰める", async () => {
  const store = await createDemoBattleStore();
  try {
    const rows = await store.list();
    const preparing = rows[1]?.editor.battle;
    if (!preparing) throw new Error("Preparing battle required");
    const memberId = (index: number) => {
      const member = preparing.own[index];
      if (!member) throw new Error("Own member required");
      return member.id;
    };
    const orders = (battle: typeof preparing) =>
      battle.own.map((member) => member?.selection.order ?? null);

    let battle = selectDemoBattleMember(preparing, memberId(2), true);
    battle = selectDemoBattleMember(battle, memberId(0), true);
    battle = selectDemoBattleMember(battle, memberId(4), true);
    expect(orders(battle)).toEqual([2, null, 1, null, 3, null]);

    const beforeLimit = structuredClone(battle);
    expect(() => selectDemoBattleMember(battle, memberId(1), true)).toThrow(
      "Selection limit reached",
    );
    expect(battle).toEqual(beforeLimit);

    battle = selectDemoBattleMember(battle, memberId(0), false);
    expect(orders(battle)).toEqual([null, null, 1, null, 2, null]);
    expect(battle.own[0]?.selection.status).toBe("not-selected");
    battle = selectDemoBattleMember(battle, memberId(1), true);
    expect(orders(battle)).toEqual([null, 3, 1, null, 2, null]);
  } finally {
    store.close();
  }
});

it("デモの開始は未選出・重複・4体目・相手未入力では不可とする", async () => {
  const store = await createDemoBattleStore();
  try {
    const rows = await store.list();
    const preparing = rows[1]?.editor.battle;
    if (!preparing) throw new Error("Preparing battle required");
    expect(demoBattleStartBlockedReason(preparing)).toBe(
      "3体を選出してください。",
    );
    let valid = preparing;
    for (const index of [0, 1, 2]) {
      const member = valid.own[index];
      if (!member) throw new Error("Own member required");
      valid = selectDemoBattleMember(valid, member.id, true);
    }
    expect(demoBattleStartBlockedReason(valid)).toBeNull();

    const opponentEmpty = structuredClone(valid);
    opponentEmpty.opponent = Array(6).fill(null);
    expect(demoBattleStartBlockedReason(opponentEmpty)).toBe(
      "相手を1体以上入力してください。",
    );

    const duplicate = structuredClone(valid);
    for (const [index, order] of [
      [0, 1],
      [1, 1],
      [2, 2],
    ] as const) {
      const member = duplicate.own[index];
      if (!member) throw new Error("Own member required");
      member.selection = { status: "selected", order };
    }
    expect(demoBattleStartBlockedReason(duplicate)).toBe(
      "選出順が重複しています。",
    );

    const fourth = structuredClone(valid);
    const fourthMember = fourth.own[3];
    if (!fourthMember) throw new Error("Own member required");
    fourthMember.selection = { status: "selected", order: 4 };
    expect(demoBattleStartBlockedReason(fourth)).toBe("選出は3体までです。");
  } finally {
    store.close();
  }
});

it("デモの準備対戦を開始すると選出順1の先発と相手を反映し、端末保存へ触れない", async () => {
  const store = await createDemoBattleStore();
  try {
    const rows = await store.list();
    const preparing = rows[1]?.editor.battle;
    if (!preparing) throw new Error("Preparing battle required");
    let battle = preparing;
    for (const index of [2, 0, 1]) {
      const member = battle.own[index];
      if (!member) throw new Error("Own member required");
      battle = selectDemoBattleMember(battle, member.id, true);
    }
    const firstOpponent = battle.opponent[0];
    if (!firstOpponent) throw new Error("Opponent member required");
    const opponentId = "00000000-0000-4000-8000-000000000205";
    battle = setOpponent(battle, 1, "rotomwash", opponentId);
    battle = setSelection(battle, "opponent", opponentId, {
      status: "selected",
      order: 1,
    });
    const before = structuredClone(battle);
    const getItem = vi.spyOn(globalThis.localStorage, "getItem");
    const setItem = vi.spyOn(globalThis.localStorage, "setItem");
    const removeItem = vi.spyOn(globalThis.localStorage, "removeItem");

    const active = activateSelectedBattle(battle);

    const starter = before.own.find(
      (member) =>
        member?.selection.status === "selected" && member.selection.order === 1,
    );
    if (!starter) throw new Error("Starting member required");
    expect(active.status).toBe("active");
    expect(active.own).toEqual(before.own);
    expect(active.opponent).toEqual(before.opponent);
    expect(active.latest).toEqual({
      ...before.latest,
      activeSlots: {
        own: [starter.id],
        opponent: [opponentId],
      },
    });
    expect(before.opponent[0]?.id).not.toBe(opponentId);
    expect(getItem).not.toHaveBeenCalled();
    expect(setItem).not.toHaveBeenCalled();
    expect(removeItem).not.toHaveBeenCalled();
  } finally {
    store.close();
  }
});

it("デモの準備対戦の開始は選出順1より既存の相手の場を優先する", async () => {
  const store = await createDemoBattleStore();
  try {
    const rows = await store.list();
    const preparing = rows[1]?.editor.battle;
    if (!preparing?.latest)
      throw new Error("Preparing battle with state required");
    let battle = preparing;
    for (const index of [0, 1, 2]) {
      const member = battle.own[index];
      if (!member) throw new Error("Own member required");
      battle = selectDemoBattleMember(battle, member.id, true);
    }
    const activeOpponent = battle.opponent[0];
    if (!activeOpponent) throw new Error("Opponent member required");
    const selectedOpponentId = "00000000-0000-4000-8000-000000000205";
    battle = setOpponent(battle, 1, "rotomwash", selectedOpponentId);
    battle = setSelection(battle, "opponent", selectedOpponentId, {
      status: "selected",
      order: 1,
    });
    if (!battle.latest) throw new Error("Battle state required");
    battle = setLatestState(battle, {
      ...battle.latest,
      activeSlots: {
        ...battle.latest.activeSlots,
        opponent: [activeOpponent.id],
      },
    });
    const before = structuredClone(battle);

    const active = activateSelectedBattle(battle);

    expect(active.latest?.activeSlots.opponent).toEqual([activeOpponent.id]);
    expect(active.opponent).toEqual(before.opponent);
  } finally {
    store.close();
  }
});

it("デモの準備対戦の開始は相手の選出順1がなければ最初の相手枠を使う", async () => {
  const store = await createDemoBattleStore();
  try {
    const rows = await store.list();
    const preparing = rows[1]?.editor.battle;
    if (!preparing) throw new Error("Preparing battle required");
    let battle = preparing;
    for (const index of [0, 1, 2]) {
      const member = battle.own[index];
      if (!member) throw new Error("Own member required");
      battle = selectDemoBattleMember(battle, member.id, true);
    }
    const opponentMember = battle.opponent[0];
    if (!opponentMember) throw new Error("Opponent member required");
    const active = activateSelectedBattle(battle);

    expect(active.latest?.activeSlots.opponent).toEqual([opponentMember.id]);
  } finally {
    store.close();
  }
});

it("先発または最新状態がなければ準備対戦を開始しない", async () => {
  const store = await createDemoBattleStore();
  try {
    const rows = await store.list();
    const preparing = rows[1]?.editor.battle;
    if (!preparing) throw new Error("Preparing battle required");
    expect(() => activateSelectedBattle(preparing)).toThrow(TypeError);
    const withoutLatest = structuredClone(preparing);
    withoutLatest.latest = null;
    expect(() => activateSelectedBattle(withoutLatest)).toThrow(TypeError);
    const alreadyActive = structuredClone(preparing);
    alreadyActive.status = "active";
    expect(() => activateSelectedBattle(alreadyActive)).toThrow(TypeError);
  } finally {
    store.close();
  }
});

type InitialBattleArgs = Parameters<typeof prepareInitialBattle>;

async function demoBattleInputs() {
  const store = await createDemoBattleStore();
  try {
    const [row] = await store.list();
    if (!row) throw new Error("Demo battle required");
    return {
      row,
      catalog: await createDemoBattleCatalog(),
    };
  } finally {
    store.close();
  }
}

async function expectInitialRejected(...args: InitialBattleArgs) {
  await expect(
    (async () => prepareInitialBattle(...args))(),
  ).rejects.toBeInstanceOf(TypeError);
}
