import { describe, expect, it, vi } from "vitest";
import {
  finishBattle,
  prepareBattle,
  setSelection,
} from "../../../packages/domain/src/battle";
import { createBattleEditor } from "../../../packages/domain/src/battle-editor";
import {
  individualSchema,
  partySchema,
} from "../../../packages/domain/src/index";
import type { ConflictComparison } from "../../../packages/sync/src/session.mjs";
import raw from "../../../tests/fixtures/domain/build-v1.json";
import type { LocalBattle } from "./battleLocal";
import {
  type BattleSyncSession,
  battleConflictActions,
  canRecoverBattleConflict,
  recoverSavedBattles,
  synchronizeBattle,
  synchronizeSavedBattle,
} from "./battleSync";

function fixture() {
  const individual = individualSchema.parse({
    schemaVersion: 1,
    revision: 0,
    id: raw.id,
    kind: "individual",
    build: raw,
    memo: "",
    boxId: null,
  });
  const versions = { rulesetId: "r", dataVersion: "v", engineVersion: "e" };
  const party = partySchema.parse({
    schemaVersion: 1,
    revision: 0,
    id: crypto.randomUUID(),
    kind: "party",
    name: "構築",
    ...versions,
    slots: [raw.id, null, null, null, null, null],
  });
  const battle = prepareBattle(
    party,
    [individual],
    versions,
    () => ({ status: "legal", reasons: [] }),
    {
      id: crypto.randomUUID(),
      startedAt: "2026-12-06T00:00:00.000Z",
      nextPokemonId: () => crypto.randomUUID(),
    },
  );
  const session = {
    owner: "owner" as string | null,
    generation: 1,
    listLocalBattles: vi
      .fn<BattleSyncSession["listLocalBattles"]>()
      .mockResolvedValue([]),
    createBattle: vi
      .fn<BattleSyncSession["createBattle"]>()
      .mockResolvedValue(),
    loadLocalBattle: vi.fn<BattleSyncSession["loadLocalBattle"]>(),
    finishBattleTemporary: vi
      .fn<BattleSyncSession["finishBattleTemporary"]>()
      .mockResolvedValue(true),
    saveBattleLocally: vi
      .fn<BattleSyncSession["saveBattleLocally"]>()
      .mockResolvedValue(),
  };
  return { battle, session };
}

describe("対戦の競合操作の可否", () => {
  it("別コピー・消失時の復旧だけを有効な比較内容から案内する", () => {
    const { battle } = fixture();
    const editor = createBattleEditor(battle);
    const comparison: ConflictComparison = {
      mutationId: crypto.randomUUID(),
      local: battle,
      server: null,
      deleted: null,
      httpStatus: 404,
    };
    expect(canRecoverBattleConflict(editor, comparison)).toBe(true);
    expect(
      canRecoverBattleConflict(editor, { ...comparison, httpStatus: 410 }),
    ).toBe(true);
    for (const httpStatus of [401, 403, 503])
      expect(
        canRecoverBattleConflict(editor, { ...comparison, httpStatus }),
      ).toBe(false);
    const server = {
      ...battle,
      revision: 4,
      partyRevision: battle.partyRevision + 1,
    };
    const collision = {
      ...comparison,
      httpStatus: 200,
      deleted: false,
      server: { resourceId: battle.id, revision: 4, payload: server },
    };
    expect(canRecoverBattleConflict(editor, collision)).toBe(true);
    expect(
      canRecoverBattleConflict(editor, { ...collision, deleted: null }),
    ).toBe(false);
    expect(
      canRecoverBattleConflict(editor, {
        ...collision,
        server: { ...collision.server, revision: 5 },
      }),
    ).toBe(false);
    expect(
      canRecoverBattleConflict(editor, {
        ...comparison,
        local: { ...battle, partyRevision: 99 },
      }),
    ).toBe(false);
  });
  it("ゴミ箱の同じコピーは明示採用だけを許可し、終了済み端末の再開は許可しない", () => {
    const { battle } = fixture();
    const editor = createBattleEditor(battle);
    const comparison: ConflictComparison = {
      mutationId: crypto.randomUUID(),
      local: battle,
      server: { resourceId: battle.id, revision: 0, payload: battle },
      deleted: true,
      httpStatus: 200,
    };
    for (const operation of [
      undefined,
      "create",
      "trash",
      "restore",
    ] as const) {
      const actions = battleConflictActions(editor, {
        ...comparison,
        ...(operation ? { operation } : {}),
      });
      expect(actions).toMatchObject({ canAdopt: true, canRetry: false });
      expect(actions.reason).toContain("サーバーの復元は行いません");
      expect(actions.reason).toContain("「元に戻す」");
    }
    const finished = finishBattle(battle, {
      outcome: "unknown",
      reason: "終了",
      tags: [],
      memo: "",
      finishedAt: "2026-12-06T01:00:00.000Z",
    });
    expect(
      battleConflictActions(createBattleEditor(finished), comparison),
    ).toMatchObject({ canAdopt: false, canRetry: false });
  });

  it("編集・作成・終了の採用と再送を区別し、入力を変更しない", () => {
    const { battle } = fixture();
    const editor = createBattleEditor(battle);
    const comparison: ConflictComparison = {
      mutationId: crypto.randomUUID(),
      local: battle,
      server: { resourceId: battle.id, revision: 0, payload: battle },
      deleted: false,
      httpStatus: 200,
    };
    const before = structuredClone({ editor, comparison });
    expect(battleConflictActions(editor, comparison)).toMatchObject({
      canAdopt: true,
      canRetry: true,
    });
    expect(
      battleConflictActions(editor, { ...comparison, operation: "create" }),
    ).toMatchObject({
      canAdopt: true,
      canRetry: false,
    });
    for (const operation of ["trash", "restore"] as const) {
      expect(
        battleConflictActions(editor, { ...comparison, operation }),
      ).toMatchObject({ canAdopt: true, canRetry: false });
      expect(
        battleConflictActions(editor, {
          ...comparison,
          operation,
          deleted: true,
        }),
      ).toMatchObject({ canAdopt: true, canRetry: false });
    }
    const finished = finishBattle(battle, {
      outcome: "win",
      reason: "手動終了",
      tags: [],
      memo: "",
      finishedAt: "2026-12-06T01:00:00.000Z",
    });
    const terminal = {
      ...comparison,
      server: { resourceId: battle.id, revision: 0, payload: finished },
    };
    expect(battleConflictActions(editor, terminal)).toMatchObject({
      canAdopt: true,
      canRetry: false,
    });
    expect(
      battleConflictActions(createBattleEditor(finished), terminal),
    ).toMatchObject({ canAdopt: true, canRetry: false });
    expect(
      battleConflictActions(createBattleEditor(finished), comparison),
    ).toMatchObject({ canAdopt: false, canRetry: true });
    expect({ editor, comparison }).toEqual(before);
  });

  it("コピー不一致・消失・不正な比較では採用と再送を止め、理由を表示する", () => {
    const { battle } = fixture();
    const editor = createBattleEditor(battle);
    const comparison: ConflictComparison = {
      mutationId: crypto.randomUUID(),
      local: battle,
      server: { resourceId: battle.id, revision: 0, payload: battle },
      deleted: false,
      httpStatus: 200,
    };
    for (const changed of [
      { ...comparison, server: null, httpStatus: 404 },
      { ...comparison, deleted: null },
      {
        ...comparison,
        local: { ...battle, startedAt: "2026-12-05T00:00:00.000Z" },
      },
      {
        ...comparison,
        server: {
          resourceId: battle.id,
          revision: 0,
          payload: { ...battle, startedAt: "2026-12-05T00:00:00.000Z" },
        },
      },
      {
        ...comparison,
        server: { resourceId: battle.id, revision: 0, payload: {} },
      },
      {
        ...comparison,
        server: { resourceId: battle.id, revision: 1, payload: battle },
      },
      {
        ...comparison,
        server: {
          resourceId: crypto.randomUUID(),
          revision: 0,
          payload: battle,
        },
      },
    ]) {
      const actions = battleConflictActions(editor, changed);
      expect(actions).toMatchObject({ canAdopt: false, canRetry: false });
      expect(actions.reason).not.toBe("");
    }
  });
});

describe("対戦の端末最新状態から outbox への投影", () => {
  it("復旧済み元IDは再作成せず、照会中の復旧も古い送信を停止する", async () => {
    const { battle, session } = fixture();
    const source = {
      id: battle.id,
      sequence: 0,
      editor: createBattleEditor(battle),
    };
    const recovered = {
      ...source,
      sequence: 1,
      recoveredAs: crypto.randomUUID(),
    };
    const load = vi.fn().mockResolvedValue(recovered);
    await expect(
      synchronizeSavedBattle(session, { load }, battle.id, () => true),
    ).resolves.toBe("recovered");
    await expect(
      recoverSavedBattles(
        session,
        { list: vi.fn().mockResolvedValue([recovered]), load },
        () => true,
      ),
    ).resolves.toEqual({ unsynced: false });
    expect(session.listLocalBattles).not.toHaveBeenCalled();
    load.mockResolvedValueOnce(source).mockResolvedValueOnce(recovered);
    await expect(
      synchronizeSavedBattle(session, { load }, battle.id, () => true),
    ).rejects.toThrow("Saved battle changed");
    expect(session.createBattle).not.toHaveBeenCalled();
  });
  it("未認証・終了済みの回収では端末一覧を読まず、空一覧も同期成功としない", async () => {
    for (const state of ["signed-out", "inactive"] as const) {
      const { session } = fixture();
      if (state === "signed-out") session.owner = null;
      const list = vi.fn().mockResolvedValue([]);
      const load = vi.fn();
      await expect(
        recoverSavedBattles(
          session,
          { list, load },
          () => state !== "inactive",
        ),
      ).rejects.toThrow("Session changed");
      expect(list).not.toHaveBeenCalled();
      expect(load).not.toHaveBeenCalled();
      expect(session.createBattle).not.toHaveBeenCalled();
    }
  });

  it("認証済みの空一覧は回収済みとし、一覧照会中のログアウトは拒否する", async () => {
    const { session } = fixture();
    const load = vi.fn();
    const list = vi.fn().mockResolvedValue([]);
    await expect(
      recoverSavedBattles(session, { list, load }, () => true),
    ).resolves.toEqual({ unsynced: false });
    list.mockImplementation(async () => {
      session.owner = null;
      return [];
    });
    await expect(
      recoverSavedBattles(session, { list, load }, () => true),
    ).rejects.toThrow("Session changed");
    expect(load).not.toHaveBeenCalled();
    expect(session.createBattle).not.toHaveBeenCalled();
  });

  it("別タブの確定済み編集を毎回読み、画面や一覧の古い状態を再送し続けない", async () => {
    const { battle, session } = fixture();
    const changed = setSelection(battle, "own", battle.own[0]?.id ?? "", {
      status: "selected",
      order: 1,
    });
    const load = vi.fn().mockResolvedValue({
      id: battle.id,
      sequence: 1,
      editor: createBattleEditor(changed),
    });
    const list = vi
      .fn()
      .mockResolvedValue([
        { id: battle.id, sequence: 0, editor: createBattleEditor(battle) },
      ]);
    expect(
      await recoverSavedBattles(session, { list, load }, () => true),
    ).toEqual({ unsynced: true });
    expect(session.createBattle).toHaveBeenCalledWith(changed);
    const baseline = { ...changed, revision: 1 };
    session.listLocalBattles.mockResolvedValue([
      { resourceId: battle.id, status: "synced", payload: baseline },
    ]);
    expect(
      await synchronizeSavedBattle(session, { load }, battle.id, () => true),
    ).toBe("synced");
    expect(session.saveBattleLocally).not.toHaveBeenCalled();
    expect(load).toHaveBeenCalledTimes(4);
    await expect(list.mock.results[0]?.value).resolves.toMatchObject([
      { sequence: 0, editor: { battle } },
    ]);
  });

  it("同期原本の照会中に端末が更新されたら作成・編集・一時終了を送らない", async () => {
    for (const operation of ["create", "edit", "finish"] as const) {
      const { battle, session } = fixture();
      const intent =
        operation === "finish"
          ? finishBattle(battle, {
              outcome: "unknown",
              reason: "手動",
              tags: [],
              memo: "",
              finishedAt: "2026-12-06T00:01:00.000Z",
            })
          : setSelection(battle, "own", battle.own[0]?.id ?? "", {
              status: "selected",
              order: 1,
            });
      let latest = intent;
      const load = vi.fn(async () => ({
        id: battle.id,
        sequence: 1,
        editor: createBattleEditor(latest),
      }));
      const draft = { resourceId: battle.id, revision: 0, payload: battle };
      session.listLocalBattles.mockImplementation(async () => {
        if (operation !== "edit") latest = { ...intent, revision: 1 };
        return operation === "create"
          ? []
          : [
              {
                ...draft,
                status: "synced",
                payload: operation === "finish" ? intent : battle,
              },
            ];
      });
      session.loadLocalBattle.mockImplementation(async () => {
        // The second asynchronous baseline lookup can also race with an edit.
        latest = battle;
        return draft;
      });
      await expect(
        synchronizeSavedBattle(session, { load }, battle.id, () => true),
      ).rejects.toThrow("Saved battle changed");
      expect(session.createBattle).not.toHaveBeenCalled();
      expect(session.saveBattleLocally).not.toHaveBeenCalled();
      expect(session.finishBattleTemporary).not.toHaveBeenCalled();
    }
  });

  it("同期原本の照会中に画面を閉じたら新規要求を開始しない", async () => {
    const { battle, session } = fixture();
    let active = true;
    const load = vi.fn().mockResolvedValue({
      id: battle.id,
      sequence: 0,
      editor: createBattleEditor(battle),
    });
    session.listLocalBattles.mockImplementation(async () => {
      active = false;
      return [];
    });
    await expect(
      synchronizeSavedBattle(session, { load }, battle.id, () => active),
    ).rejects.toThrow("Session changed");
    expect(session.createBattle).not.toHaveBeenCalled();
  });

  it("照会時点の値が一致しても、別タブの新しい編集を同期済みと報告しない", async () => {
    const { battle, session } = fixture();
    let latest = battle;
    const load = vi.fn(async () => ({
      id: battle.id,
      sequence: 1,
      editor: createBattleEditor(latest),
    }));
    session.listLocalBattles.mockImplementation(async () => {
      latest = setSelection(battle, "own", battle.own[0]?.id ?? "", {
        status: "selected",
        order: 1,
      });
      return [{ resourceId: battle.id, status: "synced", payload: battle }];
    });
    await expect(
      synchronizeSavedBattle(session, { load }, battle.id, () => true),
    ).rejects.toThrow("Saved battle changed");
    expect(session.createBattle).not.toHaveBeenCalled();
    expect(session.saveBattleLocally).not.toHaveBeenCalled();
    expect(session.finishBattleTemporary).not.toHaveBeenCalled();
    expect(latest.own[0]?.selection).toEqual({ status: "selected", order: 1 });
  });

  it("端末読取失敗・消失・ID不一致・所有者切替・画面終了では古い編集を送らない", async () => {
    const { battle, session } = fixture();
    const load = vi.fn();
    const row = {
      id: battle.id,
      sequence: 0,
      editor: createBattleEditor(battle),
    };
    for (const result of [null, { ...row, id: crypto.randomUUID() }]) {
      load.mockResolvedValue(result);
      await expect(
        synchronizeSavedBattle(session, { load }, battle.id, () => true),
      ).rejects.toThrow("Saved battle unavailable");
    }
    load.mockRejectedValue(new Error("IDB unavailable"));
    await expect(
      synchronizeSavedBattle(session, { load }, battle.id, () => true),
    ).rejects.toThrow("IDB unavailable");
    load.mockImplementation(async () => {
      session.owner = "other";
      return row;
    });
    await expect(
      synchronizeSavedBattle(session, { load }, battle.id, () => true),
    ).rejects.toThrow("Session changed");
    session.owner = "owner";
    let active = true;
    load.mockImplementation(async () => {
      active = false;
      return row;
    });
    await expect(
      synchronizeSavedBattle(session, { load }, battle.id, () => active),
    ).rejects.toThrow("Session changed");
    expect(session.listLocalBattles).not.toHaveBeenCalled();
    expect(session.createBattle).not.toHaveBeenCalled();
    expect(session.saveBattleLocally).not.toHaveBeenCalled();
  });

  it("画面を閉じる直前に保存した未送信編集・終了を、対戦を開かず再認証後に回収する", async () => {
    const { battle, session } = fixture();
    const finished = finishBattle(
      { ...battle, id: crypto.randomUUID() as typeof battle.id },
      {
        outcome: "unknown",
        reason: "手動",
        tags: [],
        memo: "",
        finishedAt: "2026-12-06T00:01:00.000Z",
      },
    );
    const list = vi.fn().mockResolvedValue([
      { id: battle.id, sequence: 1, editor: createBattleEditor(battle) },
      { id: finished.id, sequence: 2, editor: createBattleEditor(finished) },
    ]);
    const load = vi.fn(async (id: string) => ({
      id,
      sequence: 2,
      editor: createBattleEditor(id === battle.id ? battle : finished),
    }));
    session.listLocalBattles.mockResolvedValue([
      { resourceId: finished.id, status: "synced", payload: finished },
    ]);
    expect(
      await recoverSavedBattles(session, { list, load }, () => true),
    ).toEqual({
      unsynced: true,
    });
    expect(session.createBattle).toHaveBeenCalledWith(battle);
    expect(session.finishBattleTemporary).toHaveBeenCalledWith(finished.id);
    session.createBattle.mockClear();
    list.mockImplementation(async () => {
      session.owner = "other";
      return [
        { id: battle.id, sequence: 1, editor: createBattleEditor(battle) },
      ];
    });
    await expect(
      recoverSavedBattles(session, { list, load }, () => true),
    ).rejects.toThrow("Session changed");
    expect(session.createBattle).not.toHaveBeenCalled();
  });
  it("終了結果が同期済みになってから一時情報を終了し、失敗は同期済みと表示しない", async () => {
    const { battle, session } = fixture();
    const finished = finishBattle(battle, {
      outcome: "unknown",
      reason: "手動",
      tags: [],
      memo: "",
      finishedAt: "2026-12-06T00:01:00.000Z",
    });
    session.listLocalBattles.mockResolvedValue([
      { resourceId: battle.id, status: "pending", payload: finished },
    ]);
    expect(await synchronizeBattle(session, finished)).toBe("pending");
    expect(session.finishBattleTemporary).not.toHaveBeenCalled();
    session.listLocalBattles.mockResolvedValue([
      { resourceId: battle.id, status: "synced", payload: finished },
    ]);
    expect(await synchronizeBattle(session, finished)).toBe("synced");
    expect(session.finishBattleTemporary).toHaveBeenCalledWith(battle.id);
    session.finishBattleTemporary.mockRejectedValue(new Error("offline"));
    await expect(synchronizeBattle(session, finished)).rejects.toThrow(
      "offline",
    );
  });
  it("終了済みの原本と一致するゴミ箱の履歴だけを同期済みとする", async () => {
    const { battle, session } = fixture();
    const finished = finishBattle(battle, {
      outcome: "unknown",
      reason: "手動",
      tags: [],
      memo: "",
      finishedAt: "2026-12-06T00:01:00.000Z",
    });
    if (!finished.result) throw new Error("missing result");
    const row = {
      id: battle.id,
      sequence: 0,
      editor: createBattleEditor(finished),
    };
    const local = { list: async () => [row], load: async () => row };
    for (const memo of ["", "別端末"]) {
      session.listLocalBattles.mockResolvedValue([
        {
          resourceId: battle.id,
          status: "trashed",
          payload: {
            ...finished,
            revision: 4,
            result: { ...finished.result, memo },
          },
        },
      ]);
      expect(await recoverSavedBattles(session, local, () => true)).toEqual({
        unsynced: memo !== "",
      });
    }
    expect(session.saveBattleLocally).not.toHaveBeenCalled();
  });
  it("新規作成を待ち行列へ保存し、仮想・Undo履歴を送らない", async () => {
    const { battle, session } = fixture();
    expect(await synchronizeBattle(session, battle)).toBe("pending");
    expect(session.createBattle).toHaveBeenCalledWith(battle);
    expect(session.saveBattleLocally).not.toHaveBeenCalled();
    expect(battle.revision).toBe(0);
  });
  it("送信中・競合・権限停止・ゴミ箱の要求を上書きしない", async () => {
    const { battle, session } = fixture();
    for (const status of [
      "pending",
      "conflict",
      "blocked",
      "trashed",
    ] as const) {
      session.listLocalBattles.mockResolvedValue([
        { resourceId: battle.id, status, payload: battle },
      ]);
      expect(await synchronizeBattle(session, battle)).toBe(status);
    }
    expect(session.createBattle).not.toHaveBeenCalled();
    expect(session.saveBattleLocally).not.toHaveBeenCalled();
  });
  it("応答後の版で次の最新編集を送るが端末のUndo版を書き換えない", async () => {
    const { battle, session } = fixture();
    const baseline = { ...battle, revision: 4 };
    const draft = { resourceId: battle.id, revision: 4, payload: baseline };
    session.listLocalBattles.mockResolvedValue([
      { ...draft, status: "synced" },
    ]);
    expect(await synchronizeBattle(session, battle)).toBe("synced");
    const changed = setSelection(battle, "own", battle.own[0]?.id ?? "", {
      status: "selected",
      order: 1,
    });
    session.loadLocalBattle.mockResolvedValue(draft);
    expect(await synchronizeBattle(session, changed)).toBe("pending");
    expect(session.saveBattleLocally).toHaveBeenCalledWith(draft, {
      ...changed,
      revision: 4,
    });
    expect(changed.revision).toBe(0);
  });
  it("所有者切替後の遅延応答と版・開始時コピーの不一致を拒否する", async () => {
    const { battle, session } = fixture();
    session.listLocalBattles.mockImplementation(async () => {
      session.owner = "other";
      return [];
    });
    await expect(synchronizeBattle(session, battle)).rejects.toThrow(
      "Session changed",
    );
    expect(session.createBattle).not.toHaveBeenCalled();
    session.owner = "owner";
    session.listLocalBattles.mockResolvedValue([]);
    await expect(
      synchronizeBattle(session, { ...battle, revision: 1 }),
    ).rejects.toThrow("baseline");
    session.listLocalBattles.mockResolvedValue([
      {
        resourceId: battle.id,
        status: "synced",
        payload: { ...battle, startedAt: "2026-12-05T00:00:00.000Z" },
      },
    ]);
    await expect(synchronizeBattle(session, battle)).rejects.toThrow(
      "start mismatch",
    );
  });
});

it("終了確認を永続化し、再読込後は再実行せず、失敗時だけ再試行する", async () => {
  const { battle, session } = fixture();
  const finished = finishBattle(battle, {
    outcome: "unknown",
    reason: "",
    memo: "",
    tags: [],
    finishedAt: "2026-12-06T01:00:00.000Z",
  });
  let row: LocalBattle = {
    id: battle.id,
    sequence: 0,
    editor: createBattleEditor(finished),
  };
  const local = {
    load: vi.fn(async () => structuredClone(row)),
    markTemporaryFinished: vi.fn(async () => {
      row = { ...row, temporaryFinished: true };
    }),
  };
  session.listLocalBattles.mockResolvedValue([
    { resourceId: battle.id, status: "synced", payload: finished },
  ]);
  session.finishBattleTemporary.mockResolvedValueOnce(false);
  await synchronizeSavedBattle(session, local, battle.id, () => true);
  expect(local.markTemporaryFinished).not.toHaveBeenCalled();
  session.finishBattleTemporary.mockRejectedValueOnce(new Error("offline"));
  await expect(
    synchronizeSavedBattle(session, local, battle.id, () => true),
  ).rejects.toThrow("offline");
  expect(local.markTemporaryFinished).not.toHaveBeenCalled();
  await synchronizeSavedBattle(session, local, battle.id, () => true);
  await synchronizeSavedBattle(session, local, battle.id, () => true);
  expect(session.finishBattleTemporary).toHaveBeenCalledTimes(3);
  expect(local.markTemporaryFinished).toHaveBeenCalledOnce();
});
