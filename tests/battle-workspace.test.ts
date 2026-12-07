import { describe, expect, it } from "vitest";
import {
  activateBattle,
  type Battle,
  type BattleResult,
  battleContext,
  battleSchema,
  finishBattle,
  parseSelection,
  prepareBattle,
  revealBattleInfo,
  setLatestState,
  setOpponent,
  setSelection,
} from "../packages/domain/src/battle";
import {
  adoptBattleEditor,
  assertBattleTransition,
  BATTLE_HISTORY_LIMIT,
  battleStartFingerprint,
  compareBattleState,
  createBattleEditor,
  editBattle,
  moveBattleHistory,
  parseBattleEditor,
} from "../packages/domain/src/battle-editor";
import {
  individualSchema,
  longTermResourceSchema,
  partySchema,
} from "../packages/domain/src/index";
import rawBuild from "./fixtures/domain/build-v1.json";

const id = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const source = individualSchema.parse({
  schemaVersion: 1,
  revision: 0,
  id: rawBuild.id,
  kind: "individual",
  build: rawBuild,
  memo: "原本",
  boxId: null,
});
const versions = { rulesetId: "r", dataVersion: "v", engineVersion: "e" };
const party = partySchema.parse({
  schemaVersion: 1,
  revision: 0,
  id: id(50),
  kind: "party",
  name: "構築",
  ...versions,
  slots: [source.id, null, null, null, null, null],
});
const options = {
  id: id(100),
  startedAt: "2026-12-06T00:00:00.000Z",
  nextPokemonId: () => id(101),
};
const legal = () => ({ status: "legal", reasons: [] });
function prepared() {
  return prepareBattle(party, [source], versions, legal, options);
}
function withOpponent() {
  return setOpponent(prepared(), 0, rawBuild.speciesId, id(102));
}
const result: BattleResult = {
  outcome: "unknown",
  reason: "手動終了",
  tags: [],
  memo: "",
  finishedAt: "2026-12-06T00:01:00.000Z",
};
function altered(input: Battle, change: (copy: Battle) => void) {
  const copy = structuredClone(input);
  change(copy);
  return copy;
}

describe("M05 対戦の内部状態契約", () => {
  it("サーバー版採用は履歴と仮想を分離し、終了採用では一時編集を破棄する", () => {
    const editor = editBattle(
      createBattleEditor(prepared()),
      activateBattle(prepared()),
    );
    editor.virtual = structuredClone(editor.battle.latest);
    const before = structuredClone(editor);
    const server = { ...prepared(), revision: 4 };
    const adopted = adoptBattleEditor(editor, server);
    expect(adopted.battle).toEqual(server);
    expect(adopted.virtual).toEqual(editor.virtual);
    expect(moveBattleHistory(adopted, "undo").battle).toEqual({
      ...editor.battle,
      revision: 4,
    });
    const finished = adoptBattleEditor(editor, finishBattle(server, result));
    expect(finished).toEqual(createBattleEditor(finishBattle(server, result)));
    expect(editor).toEqual(before);
    expect(() =>
      adoptBattleEditor(editor, { ...server, partyRevision: 7 }),
    ).toThrow("immutable");
    expect(() => adoptBattleEditor(finished, server)).toThrow("finished");
    const serverResult = finishBattle(
      { ...server, revision: 5 },
      {
        ...result,
        outcome: "loss",
      },
    );
    expect(adoptBattleEditor(finished, serverResult)).toEqual(
      createBattleEditor(serverResult),
    );
    expect(() =>
      adoptBattleEditor(finished, { ...serverResult, partyRevision: 7 }),
    ).toThrow("immutable");
    expect(() => editBattle(finished, serverResult)).toThrow("finished");
  });
  it("合法性検査と版一致を必須にし、6枠と独立した対戦内IDを保持する", () => {
    const battle = prepared();
    expect(battle.status).toBe("preparing");
    expect(battle.partyId).toBe(party.id);
    expect(battle.own).toHaveLength(6);
    expect(battle.opponent).toEqual(Array(6).fill(null));
    expect(battle.own[0]?.id).not.toBe(source.id);
    expect(battle.own[0]?.startBuild).toEqual(source.build);
    expect(battle.own[0]?.selection).toEqual({
      status: "unknown",
      order: null,
    });
    if (!battle.own[0]?.startBuild) throw new Error("Missing fixture");
    battle.own[0].startBuild.moves.length = 0;
    expect(source.build.moves).toEqual(["synthetic"]);
    expect(prepared().own[0]?.startBuild?.moves).toEqual(["synthetic"]);
    for (const status of ["illegal", "unknown"])
      expect(() =>
        prepareBattle(
          party,
          [source],
          versions,
          () => ({ status, reasons: ["拒否"] }),
          options,
        ),
      ).toThrow();
    expect(() => prepareBattle(party, [], versions, legal, options)).toThrow();
    expect(() =>
      prepareBattle(
        party,
        [source],
        { ...versions, dataVersion: "other" },
        legal,
        options,
      ),
    ).toThrow();
    for (const newId of [source.id, party.id, options.id, "invalid"])
      expect(() =>
        prepareBattle(party, [source], versions, legal, {
          ...options,
          nextPokemonId: () => newId,
        }),
      ).toThrow();
    const two = {
      ...party,
      slots: [source.id, source.id, null, null, null, null],
    };
    expect(() =>
      prepareBattle(two, [source], versions, legal, options),
    ).toThrow();
  });

  it("相手の未知情報は未知のままで、入替と空枠化は当該最新状態だけを更新する", () => {
    const empty = prepared();
    const battle = setOpponent(empty, 5, "other", id(102));
    const opponent = battle.opponent[5];
    expect(opponent?.startBuild).toBeNull();
    expect(opponent?.revealed.itemId).toEqual({ kind: "unknown" });
    expect(opponent?.revealed.moves).toEqual([]);
    expect(battle.latest?.pokemon[1]?.state.currentHp).toBeNull();
    expect(empty.opponent[5]).toBeNull();
    expect(empty.latest?.pokemon).toHaveLength(1);
    if (!battle.latest || !opponent) throw new Error("Missing fixture");
    battle.latest.activeSlots.opponent = [opponent.id];
    const replacement = setOpponent(battle, 5, "another", id(103));
    expect(replacement.latest?.activeSlots.opponent).toEqual([]);
    expect(replacement.latest?.pokemon.map((row) => row.pokemonId)).toEqual([
      id(101),
      id(103),
    ]);
    const removed = setOpponent(replacement, 5, null, "unused");
    expect(removed.opponent[5]).toBeNull();
    expect(removed.latest?.pokemon).toHaveLength(1);
    for (const slot of [-1, 6, 0.5, NaN])
      expect(() => setOpponent(empty, slot, "other", id(102))).toThrow();
    expect(() => setOpponent(empty, 0, "Bad ID", id(102))).toThrow();
    expect(() => setOpponent(empty, 0, "other", id(101))).toThrow();
  });

  it("選出は不明/選出/非選出を区別し、順序・対象・3匹上限を検査する", () => {
    let battle = withOpponent();
    battle = setSelection(battle, "own", id(101), {
      status: "selected",
      order: 1,
    });
    expect(battle.opponent[0]?.selection.status).toBe("unknown");
    expect(
      setSelection(battle, "opponent", id(102), {
        status: "not-selected",
        order: null,
      }).opponent[0]?.selection.status,
    ).toBe("not-selected");
    expect(
      setSelection(battle, "own", id(101), { status: "selected", order: null })
        .own[0]?.selection.order,
    ).toBeNull();
    for (const order of [-1, 0, 4, 1.5])
      expect(() => parseSelection({ status: "selected", order })).toThrow();
    for (const status of ["unknown", "not-selected", "invalid"])
      expect(() => parseSelection({ status, order: 1 })).toThrow();
    expect(() =>
      parseSelection({ status: "unknown", order: null, extra: true }),
    ).toThrow();
    expect(() =>
      setSelection(battle, "own", id(102), { status: "unknown", order: null }),
    ).toThrow();
    battle = setOpponent(battle, 1, "other", id(103));
    battle = setSelection(battle, "opponent", id(102), {
      status: "selected",
      order: 1,
    });
    expect(() =>
      setSelection(battle, "opponent", id(103), {
        status: "selected",
        order: 1,
      }),
    ).toThrow();
    battle = setSelection(battle, "opponent", id(103), {
      status: "selected",
      order: 2,
    });
    battle = setOpponent(battle, 2, "other", id(104));
    battle = setSelection(battle, "opponent", id(104), {
      status: "selected",
      order: 3,
    });
    battle = setOpponent(battle, 3, "other", id(105));
    expect(() =>
      setSelection(battle, "opponent", id(105), {
        status: "selected",
        order: null,
      }),
    ).toThrow();
  });

  it("HP0/最大/割合100とランク±6を保持し、数値HPの上限・不正参照・未知キーを拒否する", () => {
    const battle = withOpponent();
    if (!battle.latest) throw new Error("Missing fixture");
    const state = structuredClone(battle.latest);
    const current = state.pokemon[0];
    if (!current) throw new Error("Missing fixture");
    current.maxHp = 200;
    for (const value of [0, 200]) {
      current.state.currentHp = {
        kind: "exact",
        value,
        full: null,
        fainted: null,
      };
      expect(
        setLatestState(battle, state).latest?.pokemon[0]?.state.currentHp,
      ).toEqual(current.state.currentHp);
    }
    current.state.ranks.atk = -6;
    current.state.ranks.spe = 6;
    current.state.status = "brn";
    state.activeSlots = { own: [uuid(id(101))], opponent: [uuid(id(102))] };
    state.weather = "rain" as typeof state.weather;
    state.terrain = "electricterrain" as typeof state.terrain;
    state.screens.opponent.reflect = true;
    expect(setLatestState(battle, state).latest).toEqual(state);
    expect(battle.latest.pokemon[0]?.state.currentHp).toBeNull();
    for (const hp of [
      { kind: "exact", value: 201 },
      { kind: "exact", value: -1 },
      { kind: "rounded-percent", value: 101 },
      { kind: "approximate", min: 20, max: 19 },
      { kind: "approximate", min: 0, max: 201 },
      { kind: "lower-bound", value: 201 },
    ]) {
      current.state.currentHp = {
        ...hp,
        full: null,
        fainted: null,
      } as typeof current.state.currentHp;
      expect(() => setLatestState(battle, state)).toThrow();
    }
    for (const value of [0, 100]) {
      current.maxHp = null;
      current.state.currentHp = {
        kind: "rounded-percent",
        value,
        full: null,
        fainted: null,
      };
      expect(
        setLatestState(battle, state).latest?.pokemon[0]?.maxHp,
      ).toBeNull();
    }
    current.state.currentHp = {
      kind: "exact",
      value: 0,
      full: null,
      fainted: null,
    };
    expect(() => setLatestState(battle, state)).toThrow();
    current.maxHp = 200;
    current.state.currentHp = {
      kind: "approximate",
      min: 0,
      max: 200,
      full: null,
      fainted: null,
    };
    expect(setLatestState(battle, state).latest).toEqual(state);
    current.state.currentHp = {
      kind: "lower-bound",
      value: 200,
      full: null,
      fainted: null,
    };
    expect(setLatestState(battle, state).latest).toEqual(state);
    current.state.ranks.atk = 7;
    expect(() => setLatestState(battle, state)).toThrow();
    current.state.ranks.atk = 0;
    for (const mutate of [
      (copy: Battle) => {
        copy.latest?.pokemon.pop();
      },
      (copy: Battle) => {
        if (copy.latest)
          copy.latest.pokemon.push(
            copy.latest.pokemon[0] as NonNullable<
              Battle["latest"]
            >["pokemon"][number],
          );
      },
      (copy: Battle) => {
        if (copy.latest) copy.latest.activeSlots.own = [uuid(id(102))];
      },
      (copy: Battle) => {
        if (copy.latest)
          copy.latest.activeSlots.own = [uuid(id(101)), uuid(id(101))];
      },
      (copy: Battle) => {
        if (copy.latest?.pokemon[0]) copy.latest.pokemon[0].maxHp = 0;
      },
    ])
      expect(() => battleSchema.parse(altered(battle, mutate))).toThrow();
    expect(() =>
      battleSchema.parse({ ...battle, latest: { ...state, observations: [] } }),
    ).toThrow();
    expect(() =>
      battleSchema.parse({
        ...battle,
        latest: {
          ...state,
          screens: {
            own: { ...state.screens.own, reflect: "yes" },
            opponent: state.screens.opponent,
          },
        },
      }),
    ).toThrow();
  });

  it("判明情報だけを終了時に保持し、最新状態を削減する。終了後の編集を拒否する", () => {
    const battle = withOpponent();
    const revealed = {
      ...battle.opponent[0]?.revealed,
      moves: ["known"],
      itemId: null,
    };
    const known = revealBattleInfo(
      battle,
      revealed as NonNullable<(typeof battle.opponent)[0]>["revealed"],
    );
    const selected = setSelection(known, "own", id(101), {
      status: "selected",
      order: 1,
    });
    const finished = finishBattle(activateBattle(selected), result);
    expect(finished.latest).toBeNull();
    expect(finished.own).toEqual(selected.own);
    expect(finished.opponent).toEqual(selected.opponent);
    expect(finished.opponent[0]?.selection.status).toBe("unknown");
    expect(finished.result).toEqual(result);
    expect(selected.latest).not.toBeNull();
    expect(battle.opponent[0]?.revealed.moves).toEqual([]);
    expect(() =>
      revealBattleInfo(battle, {
        ...known.opponent[0]?.revealed,
        pokemonId: uuid(id(999)),
      } as NonNullable<(typeof battle.opponent)[0]>["revealed"]),
    ).toThrow();
    for (const moves of [
      ["a", "a"],
      ["a", "b", "c", "d", "e"],
    ])
      expect(() =>
        revealBattleInfo(battle, {
          ...known.opponent[0]?.revealed,
          moves,
        } as NonNullable<(typeof battle.opponent)[0]>["revealed"]),
      ).toThrow();
    for (const operation of [
      () => activateBattle(finished),
      () => setOpponent(finished, 0, "other", id(103)),
      () =>
        setSelection(finished, "own", id(101), {
          status: "unknown",
          order: null,
        }),
      () => finishBattle(finished, result),
    ])
      expect(operation).toThrow();
    for (const changes of [
      { finishedAt: "2026-12-05T00:00:00.000Z" },
      { finishedAt: "bad" },
      { outcome: "bad" },
      { reason: "x".repeat(501) },
      { memo: "x".repeat(2001) },
      { tags: [" "] },
      { tags: ["a", "a"] },
      { tags: ["x".repeat(101)] },
      { tags: Array.from({ length: 21 }, (_, n) => `${n}`) },
    ])
      expect(() =>
        finishBattle(battle, { ...result, ...changes } as BattleResult),
      ).toThrow();
    expect(
      finishBattle(battle, {
        ...result,
        reason: "x".repeat(500),
        memo: "x".repeat(2000),
        tags: ["x".repeat(100)],
      }).result?.memo,
    ).toHaveLength(2000);
  });

  it("準備中に明示した仮定で計算入力を作り、仮想変更が実際/原本/判明情報へ波及しない", () => {
    const battle = withOpponent();
    const before = structuredClone(battle);
    const assumptions = {
      attacker: source.build,
      defender: source.build,
      moveId: "synthetic",
      critical: false,
    };
    const context = battleContext(battle, id(101), id(102), assumptions);
    expect(context.attacker.id).toBe(id(101));
    expect(context.defender.id).toBe(id(102));
    context.attacker.moves.length = 0;
    context.defenderState.ranks.atk = 6;
    expect(battle).toEqual(before);
    expect(source.build.moves).toEqual(["synthetic"]);
    const virtual = structuredClone(battle);
    if (!virtual.latest?.pokemon[0]) throw new Error("Missing fixture");
    virtual.latest.pokemon[0].state.ranks.atk = 6;
    expect(
      battleContext(virtual, id(101), id(102), assumptions).attackerState.ranks
        .atk,
    ).toBe(6);
    expect(
      battleContext(battle, id(102), id(101), assumptions).attackerState.ranks
        .atk,
    ).toBeNull();
    expect(battle).toEqual(before);
    expect(() =>
      battleContext(battle, id(101), id(101), assumptions),
    ).toThrow();
    expect(() =>
      battleContext(battle, id(999), id(102), assumptions),
    ).toThrow();
    expect(() =>
      battleContext(battle, id(101), id(102), {
        ...assumptions,
        defender: {
          ...source.build,
          speciesId: "wrong" as typeof source.build.speciesId,
        },
      }),
    ).toThrow();
  });

  it("長期APIで対戦を受け付け、一時情報と仮想の混入を拒否する", () => {
    const battle = withOpponent();
    expect(battleSchema.parse(battle)).toEqual(battle);
    expect(longTermResourceSchema.parse(battle)).toEqual(battle);
    for (const changes of [
      { schemaVersion: 2 },
      { kind: "unknown" },
      { revision: -1 },
      { partyRevision: Number.MAX_SAFE_INTEGER + 1 },
      { status: "bad" },
      { startedAt: "bad" },
      { observations: [] },
      { inference: {} },
      { versions: { ...versions, metaVersion: "temporary" } },
      { own: [...battle.own, null] },
      { own: [] },
      { own: null },
      { own: [{ ...battle.own[0], startBuild: null }, ...battle.own.slice(1)] },
      {
        opponent: [
          { ...battle.opponent[0], startBuild: source.build },
          ...battle.opponent.slice(1),
        ],
      },
      { latest: null },
      { result },
      { status: "finished", result: null },
      { status: "finished", result },
    ])
      expect(() => battleSchema.parse({ ...battle, ...changes })).toThrow();
    for (const input of [null, [], "bad", 1])
      expect(() => battleSchema.parse(input)).toThrow();
  });
});

function uuid(value: string) {
  return value as Battle["id"];
}

describe("M05 実際と仮想を分けた編集・履歴", () => {
  it("開始時コピーの変更を拒否し、選出・判明情報・相手枠は手動変更できる", () => {
    const battle = withOpponent();
    const fingerprint = battleStartFingerprint(battle);
    const changed = setSelection(battle, "own", id(101), {
      status: "selected",
      order: 1,
    });
    expect(battleStartFingerprint(changed)).toBe(fingerprint);
    expect(() => assertBattleTransition(battle, changed)).not.toThrow();
    for (const change of [
      (copy: Battle) => {
        copy.startedAt = "2026-12-05T00:00:00.000Z";
      },
      (copy: Battle) => {
        copy.versions.dataVersion = "new";
      },
      (copy: Battle) => {
        copy.partyRevision++;
      },
      (copy: Battle) => {
        copy.partyId = uuid(id(999));
      },
      (copy: Battle) => {
        copy.id = uuid(id(998));
      },
      (copy: Battle) => {
        if (copy.own[0]?.startBuild) copy.own[0].startBuild.level = 49;
      },
      (copy: Battle) => {
        copy.own[1] = copy.own[0] ?? null;
        copy.own[0] = null;
      },
    ])
      expect(() =>
        assertBattleTransition(battle, altered(battle, change)),
      ).toThrow();
    expect(() =>
      assertBattleTransition(finishBattle(battle, result), battle),
    ).toThrow("finished");
    expect(() =>
      editBattle(createBattleEditor(battle), { ...battle, revision: 1 }),
    ).toThrow("revision");
    const opponent = setOpponent(battle, 1, "other", id(103));
    expect(editBattle(createBattleEditor(battle), opponent).battle).toEqual(
      opponent,
    );
  });

  it("Undo/Redoは実際の状態だけを戻し、新規編集はRedoを消す。引数と原本は変更しない", () => {
    const battle = withOpponent();
    const initial = createBattleEditor(battle);
    const before = structuredClone(initial);
    const selected = setSelection(battle, "own", id(101), {
      status: "selected",
      order: 1,
    });
    const edited = editBattle(initial, selected);
    expect(initial).toEqual(before);
    expect(edited.undo).toEqual([battle]);
    const undone = moveBattleHistory(edited, "undo");
    expect(undone.battle).toEqual(battle);
    expect(undone.redo).toEqual([selected]);
    expect(moveBattleHistory(undone, "redo").battle).toEqual(selected);
    expect(moveBattleHistory(initial, "undo")).toEqual(initial);
    expect(moveBattleHistory(initial, "redo")).toEqual(initial);
    expect(editBattle(edited, selected)).toEqual(edited);
    const branched = editBattle(undone, activateBattle(battle));
    expect(branched.redo).toEqual([]);
    expect(branched.undo).toEqual([battle]);
    expect(() => moveBattleHistory(initial, "invalid" as "undo")).toThrow();
  });

  it("Undo/Redoでサーバーの受理済みrevisionを巻き戻さない", () => {
    const battle = withOpponent();
    const editor = editBattle(
      createBattleEditor(battle),
      activateBattle(battle),
    );
    const acknowledged = {
      ...editor,
      battle: { ...editor.battle, revision: 20 },
    };
    const undone = moveBattleHistory(acknowledged, "undo");
    expect(undone.battle.status).toBe("preparing");
    expect(undone.battle.revision).toBe(20);
    expect(moveBattleHistory(undone, "redo").battle.revision).toBe(20);
  });

  it("履歴は100件で有界。終了時にUndo/Redoと仮想下書きを同時に破棄する", () => {
    const battle = withOpponent();
    let editor = createBattleEditor(battle);
    for (let step = 0; step < BATTLE_HISTORY_LIMIT + 3; step++) {
      editor = editBattle(
        editor,
        setSelection(editor.battle, "own", id(101), {
          status: step % 2 === 0 ? "selected" : "unknown",
          order: null,
        }),
      );
    }
    expect(editor.undo).toHaveLength(BATTLE_HISTORY_LIMIT);
    editor = moveBattleHistory(editor, "undo");
    editor = compareBattleState(editor, battle.latest);
    expect(editor.redo).toHaveLength(1);
    const ended = editBattle(editor, finishBattle(editor.battle, result));
    expect(ended.battle.result).toEqual(result);
    expect(ended.undo).toEqual([]);
    expect(ended.redo).toEqual([]);
    expect(ended.virtual).toBeNull();
    expect(parseBattleEditor(ended)).toEqual(ended);
    expect(() => moveBattleHistory(ended, "undo")).toThrow();
    expect(() => compareBattleState(ended, null)).toThrow();
    expect(() => editBattle(ended, ended.battle)).toThrow();
    expect(() => parseBattleEditor({ ...ended, undo: [battle] })).toThrow();
    expect(() => parseBattleEditor({ ...ended, redo: [battle] })).toThrow();
    expect(() =>
      parseBattleEditor({ ...ended, virtual: battle.latest }),
    ).toThrow();
    // Repeated edits validate the growing history under coverage and parallel load.
  }, 15_000);

  it("仮想のHP/ランク変更を実際/判明情報/履歴へ採用せず、再読込可能な値を返す", () => {
    const battle = withOpponent();
    const editor = createBattleEditor(battle);
    const state = structuredClone(battle.latest);
    if (!state?.pokemon[0]) throw new Error("Missing fixture");
    state.pokemon[0].maxHp = 200;
    state.pokemon[0].state.currentHp = {
      kind: "exact",
      value: 0,
      full: false,
      fainted: true,
    };
    state.pokemon[0].state.ranks.atk = 6;
    const virtual = compareBattleState(editor, state);
    state.pokemon[0].state.ranks.atk = -6;
    expect(virtual.virtual?.pokemon[0]?.state.ranks.atk).toBe(6);
    expect(virtual.battle).toEqual(battle);
    expect(virtual.undo).toEqual([]);
    expect(editor.virtual).toBeNull();
    expect(parseBattleEditor(JSON.parse(JSON.stringify(virtual)))).toEqual(
      virtual,
    );
    expect(compareBattleState(virtual, null).virtual).toBeNull();
    const selected = editBattle(
      virtual,
      setSelection(battle, "own", id(101), { status: "selected", order: 1 }),
    );
    expect(selected.virtual).toEqual(virtual.virtual);
    expect(moveBattleHistory(selected, "undo").virtual).toEqual(
      virtual.virtual,
    );
  });

  it("相手の入替やUndoで参照先が変わった仮想下書きを保持しない", () => {
    const battle = withOpponent();
    let editor = compareBattleState(createBattleEditor(battle), battle.latest);
    const swapped = setOpponent(battle, 0, "other", id(103));
    editor = editBattle(editor, swapped);
    expect(editor.virtual).toBeNull();
    editor = compareBattleState(editor, swapped.latest);
    expect(moveBattleHistory(editor, "undo").virtual).toBeNull();
  });

  it("壊れた履歴、他対戦の混入、未知の一時情報、終了済み履歴を拒否する", () => {
    const battle = withOpponent();
    const editor = createBattleEditor(battle);
    for (const input of [null, [], "bad", 1])
      expect(() => parseBattleEditor(input)).toThrow();
    for (const changes of [
      { schemaVersion: 2 },
      { extra: true },
      { observations: [] },
      { undo: null },
      { redo: Array(BATTLE_HISTORY_LIMIT + 1).fill(battle) },
      { undo: [{ ...battle, partyRevision: 99 }] },
      { undo: [finishBattle(battle, result)] },
      { virtual: {} },
    ])
      expect(() => parseBattleEditor({ ...editor, ...changes })).toThrow();
    const parsed = parseBattleEditor({
      ...editor,
      undo: [battle],
      redo: [battle],
    });
    if (!parsed.battle.own[0]?.startBuild) throw new Error("Missing fixture");
    parsed.battle.own[0].startBuild.moves.length = 0;
    expect(battle.own[0]?.startBuild?.moves).toEqual(["synthetic"]);
    expect(parsed.undo[0]?.own[0]?.startBuild?.moves).toEqual(["synthetic"]);
    expect(parsed.redo[0]?.own[0]?.startBuild?.moves).toEqual(["synthetic"]);
  });
});
