import { describe, expect, it } from "vitest";
import {
  activateBattle,
  finishBattle,
  prepareBattle,
} from "../../../packages/domain/src/battle";
import {
  adoptBattleEditor,
  createBattleEditor,
  editBattle,
} from "../../../packages/domain/src/battle-editor";
import {
  individualSchema,
  partySchema,
} from "../../../packages/domain/src/index";
import rawBuild from "../../../tests/fixtures/domain/build-v1.json";
import { BattleLocal, openBattleLocal } from "./battleLocal";

function editor() {
  const individual = individualSchema.parse({
    schemaVersion: 1,
    kind: "individual",
    id: rawBuild.id,
    revision: 0,
    build: rawBuild,
    memo: "",
    boxId: null,
  });
  const versions = { rulesetId: "r", dataVersion: "v", engineVersion: "e" };
  const party = partySchema.parse({
    schemaVersion: 1,
    kind: "party",
    id: "00000000-0000-4000-8000-000000000050",
    revision: 0,
    name: "構築",
    ...versions,
    slots: [individual.id, null, null, null, null, null],
  });
  return createBattleEditor(
    prepareBattle(
      party,
      [individual],
      versions,
      () => ({ status: "legal", reasons: [] }),
      {
        id: "00000000-0000-4000-8000-000000000100",
        startedAt: "2026-12-06T00:00:00.000Z",
        nextPokemonId: () => "00000000-0000-4000-8000-000000000101",
      },
    ),
  );
}

// A controlled transaction adapter tests callbacks, commit ordering, failure
// and close races. This is a unit harness, not a real IndexedDB integration.
function harness(rows = new Map<string, unknown>()) {
  const requests: { result: unknown; onsuccess: (() => void) | undefined }[] =
    [];
  const transactions: {
    aborted: boolean;
    complete: () => void;
    written: unknown[];
  }[] = [];
  let closed = 0;
  const db = {
    failPut: false,
    onversionchange: null as (() => void) | null,
    close() {
      closed++;
    },
    transaction(_name: string, _mode: string) {
      const written: unknown[] = [];
      const tx = {
        aborted: false,
        oncomplete: () => {},
        onabort: () => {},
        onerror: () => {},
        error: null as Error | null,
        abort() {
          tx.aborted = true;
          tx.onabort();
        },
        complete() {
          if (tx.aborted) return;
          for (const row of written)
            rows.set((row as { id: string }).id, structuredClone(row));
          tx.oncomplete();
        },
        written,
        objectStore() {
          return {
            getAll() {
              const request = {
                result: structuredClone([...rows.values()]),
                onsuccess: undefined as (() => void) | undefined,
              };
              requests.push(request);
              return request;
            },
            get(id: string) {
              const request = {
                result: structuredClone(rows.get(id)),
                onsuccess: undefined as (() => void) | undefined,
              };
              requests.push(request);
              return request;
            },
            put(row: unknown) {
              if (db.failPut) throw new Error("Quota exceeded");
              written.push(structuredClone(row));
            },
          };
        },
      };
      transactions.push(tx);
      return tx;
    },
  };
  const store = new BattleLocal(db as unknown as IDBDatabase);
  return { store, db, requests, transactions, rows, closed: () => closed };
}

async function settle<T>(
  f: ReturnType<typeof harness>,
  promise: Promise<T>,
): Promise<T> {
  f.requests.at(-1)?.onsuccess?.();
  f.transactions.at(-1)?.complete();
  return promise;
}

describe("M05 端末の対戦編集保存", () => {
  it("復旧は元記録と履歴を保持し、別IDへのコピーと同期停止を一括保存する", async () => {
    const f = harness();
    const initial = editor();
    const edited = editBattle(initial, activateBattle(initial.battle));
    edited.virtual = structuredClone(edited.battle.latest);
    const id = edited.battle.id;
    const destination = crypto.randomUUID();
    await settle(f, f.store.save(id, null, edited));
    const recovering = f.store.recover(id, 0, destination);
    f.requests.at(-1)?.onsuccess?.();
    f.requests.at(-1)?.onsuccess?.();
    expect(f.rows.has(destination)).toBe(false);
    f.transactions.at(-1)?.complete();
    const source = await recovering;
    expect(source).toEqual({
      id,
      sequence: 1,
      editor: edited,
      recoveredAs: destination,
    });
    const copy = await settle(f, f.store.load(destination));
    expect(copy?.editor.battle).toEqual({
      ...edited.battle,
      id: destination,
      revision: 0,
    });
    expect(copy?.editor.undo).toEqual(
      edited.undo.map((battle) => ({
        ...battle,
        id: destination,
        revision: 0,
      })),
    );
    expect(copy?.editor.virtual).toEqual(edited.virtual);
    await expect(settle(f, f.store.save(id, 1, edited))).rejects.toThrow(
      "read-only",
    );
    const retry = f.store.recover(id, 1, destination);
    f.requests.at(-1)?.onsuccess?.();
    f.requests.at(-1)?.onsuccess?.();
    f.transactions.at(-1)?.complete();
    expect(await retry).toEqual(source);
    expect(f.rows.size).toBe(2);
    expect((await settle(f, f.store.list())).map((row) => row.id)).toEqual([
      id,
      destination,
    ]);
  });

  it("復旧を再試行しても復旧先の後続編集・終了結果を上書きしない", async () => {
    const f = harness();
    const initial = editor();
    const id = initial.battle.id;
    const destination = crypto.randomUUID();
    await settle(f, f.store.save(id, null, initial));
    const recover = async (sequence: number) => {
      const pending = f.store.recover(id, sequence, destination);
      f.requests.at(-1)?.onsuccess?.();
      f.requests.at(-1)?.onsuccess?.();
      f.transactions.at(-1)?.complete();
      return pending;
    };
    const source = await recover(0);
    const copy = await settle(f, f.store.load(destination));
    if (!copy) throw new Error("Recovery missing");
    const active = editBattle(copy.editor, activateBattle(copy.editor.battle));
    const edited = await settle(f, f.store.save(destination, 0, active));
    expect(await recover(source.sequence)).toEqual(source);
    expect(await settle(f, f.store.load(destination))).toEqual(edited);
    const finished = editBattle(
      active,
      finishBattle(active.battle, {
        outcome: "win",
        reason: "復旧先で終了",
        tags: ["復旧"],
        memo: "後続編集を保持",
        finishedAt: "2026-12-06T00:01:00.000Z",
      }),
    );
    const terminal = await settle(f, f.store.save(destination, 1, finished));
    expect(await recover(source.sequence)).toEqual(source);
    expect(await settle(f, f.store.load(destination))).toEqual(terminal);
    expect(terminal.editor).toMatchObject({
      undo: [],
      redo: [],
      virtual: null,
    });
  });

  it("復旧先が消失・破損した再試行は元記録から自動再作成しない", async () => {
    for (const value of [undefined, { id: "broken" }]) {
      const f = harness();
      const initial = editor();
      const id = initial.battle.id;
      const destination = crypto.randomUUID();
      const source = {
        id,
        sequence: 1,
        editor: initial,
        recoveredAs: destination,
      };
      f.rows.set(id, source);
      if (value !== undefined) f.rows.set(destination, value);
      const before = structuredClone([...f.rows]);
      const pending = f.store.recover(id, 1, destination);
      const rejected = expect(pending).rejects.toThrow();
      f.requests.at(-1)?.onsuccess?.();
      f.requests.at(-1)?.onsuccess?.();
      f.transactions.at(-1)?.complete();
      await rejected;
      expect([...f.rows]).toEqual(before);
    }
  });

  it("復旧のstale・宛先衝突・書込失敗・切断で元記録を変更しない", async () => {
    for (const mode of ["stale", "collision", "quota", "close", "overflow"]) {
      const f = harness();
      const initial = editor();
      const id = initial.battle.id;
      const destination = crypto.randomUUID();
      const source = await settle(f, f.store.save(id, null, initial));
      if (mode === "collision")
        await settle(
          f,
          f.store.save(destination, null, {
            ...initial,
            battle: { ...initial.battle, id: destination },
          }),
        );
      if (mode === "overflow") {
        source.sequence = Number.MAX_SAFE_INTEGER;
        f.rows.set(id, source);
      }
      const before = structuredClone([...f.rows]);
      f.db.failPut = mode === "quota";
      const pending = f.store.recover(
        id,
        mode === "stale" ? 1 : source.sequence,
        destination,
      );
      const rejected = expect(pending).rejects.toThrow();
      f.requests.at(-1)?.onsuccess?.();
      if (mode === "close") f.store.close();
      f.requests.at(-1)?.onsuccess?.();
      f.transactions.at(-1)?.complete();
      await rejected;
      expect([...f.rows]).toEqual(before);
    }
  });

  it("通常保存による版の前進・巻戻しを拒否し、明示採用だけが版を更新する", async () => {
    const f = harness();
    const initial = editor();
    initial.battle.revision = 4;
    const id = initial.battle.id;
    await settle(f, f.store.save(id, null, initial));
    const original = structuredClone(f.rows.get(id));
    for (const revision of [0, 3, 5]) {
      const changed = structuredClone(initial);
      changed.battle.revision = revision;
      await expect(settle(f, f.store.save(id, 0, changed))).rejects.toThrow(
        "Local edit cannot acknowledge a revision",
      );
      expect(f.rows.get(id)).toEqual(original);
    }
    const adopted = adoptBattleEditor(initial, {
      ...initial.battle,
      revision: 5,
    });
    const saved = await settle(f, f.store.adopt(id, 0, adopted));
    expect(saved.sequence).toBe(1);
    expect(saved.editor.battle.revision).toBe(5);
    expect(saved.editor.battle.own).toEqual(initial.battle.own);
    const edited = editBattle(adopted, activateBattle(adopted.battle));
    const next = await settle(f, f.store.save(id, 1, edited));
    expect(next.editor.battle.revision).toBe(5);
    expect(next.editor.undo.length).toBeGreaterThan(0);
  });

  it("一時情報終了の確認だけを永続化し、sequenceと編集内容を変えない", async () => {
    const f = harness();
    const initial = editor();
    const id = initial.battle.id;
    await settle(f, f.store.save(id, null, initial));
    await expect(settle(f, f.store.markTemporaryFinished(id))).rejects.toThrow(
      "Finished battle required",
    );
    const terminal = createBattleEditor(
      finishBattle(initial.battle, {
        outcome: "win",
        reason: "",
        memo: "",
        tags: [],
        finishedAt: "2026-12-06T00:01:00.000Z",
      }),
    );
    const saved = await settle(f, f.store.save(id, 0, terminal));
    await settle(f, f.store.markTemporaryFinished(id));
    expect(await settle(f, f.store.load(id))).toEqual({
      ...saved,
      temporaryFinished: true,
    });
    expect(await settle(f, f.store.save(id, 1, terminal))).toMatchObject({
      sequence: 2,
      temporaryFinished: true,
    });
  });
  it("終了結果の明示採用だけをCAS保存し、通常編集・再開・コピー変更を拒否する", async () => {
    const f = harness();
    const initial = editor();
    const id = initial.battle.id;
    const terminal = createBattleEditor(
      finishBattle(initial.battle, {
        outcome: "loss",
        reason: "端末終了",
        tags: [],
        memo: "",
        finishedAt: "2026-12-06T00:01:00.000Z",
      }),
    );
    await settle(f, f.store.save(id, null, terminal));
    const server = structuredClone(terminal.battle);
    server.revision = 4;
    if (!server.result) throw new Error("Result required");
    server.result.outcome = "win";
    const adopted = adoptBattleEditor(terminal, server);
    await expect(settle(f, f.store.save(id, 0, adopted))).rejects.toThrow(
      "finished",
    );
    const row = await settle(f, f.store.adopt(id, 0, adopted));
    expect(row).toEqual({ id, sequence: 1, editor: adopted });
    expect(await settle(f, f.store.load(id))).toEqual(row);
    expect(row.editor).toMatchObject({ undo: [], redo: [], virtual: null });
    await expect(settle(f, f.store.adopt(id, 0, terminal))).rejects.toThrow(
      "conflict",
    );
    await expect(settle(f, f.store.adopt(id, 1, initial))).rejects.toThrow(
      "finished",
    );
    const incompatible = structuredClone(adopted);
    incompatible.battle.partyRevision++;
    await expect(settle(f, f.store.adopt(id, 1, incompatible))).rejects.toThrow(
      "immutable",
    );
    f.db.failPut = true;
    await expect(settle(f, f.store.adopt(id, 1, adopted))).rejects.toThrow(
      "Quota exceeded",
    );
    expect(f.rows.get(id)).toEqual(row);
  });

  it("採用時に保存済み履歴から導出したeditor以外を拒否する", async () => {
    const f = harness();
    const initial = editor();
    const id = initial.battle.id;
    await settle(f, f.store.save(id, null, initial));
    const server = { ...activateBattle(initial.battle), revision: 3 };
    const adopted = adoptBattleEditor(initial, server);
    const forged = { ...adopted, undo: [] };
    await expect(settle(f, f.store.adopt(id, 0, forged))).rejects.toThrow(
      "Adoption editor mismatch",
    );
    expect(f.transactions.at(-1)?.written).toEqual([]);
    expect(await settle(f, f.store.adopt(id, 0, adopted))).toMatchObject({
      sequence: 1,
      editor: adopted,
    });
  });

  it("対戦を開かなくても所有者別の耐久的編集を列挙し、破損・切断時は公開しない", async () => {
    const f = harness();
    const initial = editor();
    await settle(f, f.store.save(initial.battle.id, null, initial));
    const rows = await settle(f, f.store.list());
    expect(rows).toHaveLength(1);
    expect(rows[0]?.editor).toEqual(initial);
    if (rows[0]) rows[0].editor.battle.status = "active";
    expect(
      (await settle(f, f.store.load(initial.battle.id)))?.editor.battle.status,
    ).toBe("preparing");
    f.rows.set("corrupt", { id: "invalid" });
    await expect(settle(f, f.store.list())).rejects.toThrow();
    f.rows.delete("corrupt");
    const listing = f.store.list();
    f.store.close();
    f.requests.at(-1)?.onsuccess?.();
    await expect(listing).rejects.toThrow();
    await expect(f.store.list()).rejects.toThrow("closed");
  });
  it("保存はtransaction完了まで成功と扱わず、actual/virtual/historyを一括復元する", async () => {
    const f = harness();
    const initial = editor();
    const id = initial.battle.id;
    expect(await settle(f, f.store.load(id))).toBeNull();
    let resolved = false;
    const promise = f.store.save(id, null, initial).then((value) => {
      resolved = true;
      return value;
    });
    // Caller mutations while IDB waits must not alter what will be saved.
    initial.battle.status = "active";
    f.requests.at(-1)?.onsuccess?.();
    await Promise.resolve();
    expect(resolved).toBe(false);
    expect(f.rows.size).toBe(0);
    f.transactions.at(-1)?.complete();
    const saved = await promise;
    expect(saved.sequence).toBe(0);
    expect(saved.editor.battle.status).toBe("preparing");
    const updated = editBattle(
      saved.editor,
      activateBattle(saved.editor.battle),
    );
    updated.virtual = structuredClone(updated.battle.latest);
    const next = await settle(f, f.store.save(id, 0, updated));
    expect(next.sequence).toBe(1);
    const reloaded = harness(f.rows);
    expect(await settle(reloaded, reloaded.store.load(id))).toEqual(next);
    saved.editor.battle.status = "active";
    expect(next.editor.undo[0]?.status).toBe("preparing");
  });

  it("別タブの変更を古いsequenceで上書きせず、不正な開始時コピーも拒否する", async () => {
    const f = harness();
    const initial = editor();
    const id = initial.battle.id;
    await settle(f, f.store.save(id, null, initial));
    await expect(settle(f, f.store.save(id, null, initial))).rejects.toThrow(
      "conflict",
    );
    await expect(settle(f, f.store.save(id, 1, initial))).rejects.toThrow(
      "conflict",
    );
    const changed = structuredClone(initial);
    changed.battle.partyRevision++;
    await expect(settle(f, f.store.save(id, 0, changed))).rejects.toThrow(
      "immutable",
    );
    expect(f.transactions.at(-1)?.written).toEqual([]);
    expect(await settle(f, f.store.load(id))).toMatchObject({
      sequence: 0,
      editor: initial,
    });
  });

  it("終了結果を履歴なしで保存し、終了済み対戦を再編集しない", async () => {
    const f = harness();
    const initial = editor();
    const id = initial.battle.id;
    await settle(f, f.store.save(id, null, initial));
    const finished = editBattle(
      initial,
      finishBattle(initial.battle, {
        outcome: "win",
        reason: "手動終了",
        tags: ["練習"],
        memo: "記録",
        finishedAt: "2026-12-06T00:01:00.000Z",
      }),
    );
    await settle(f, f.store.save(id, 0, finished));
    expect(await settle(f, f.store.load(id))).toMatchObject({
      editor: {
        undo: [],
        redo: [],
        virtual: null,
        battle: { status: "finished", latest: null },
      },
    });
    await expect(settle(f, f.store.save(id, 1, initial))).rejects.toThrow(
      "finished",
    );
    expect(f.transactions.at(-1)?.written).toEqual([]);
  });

  it("closeは進行中transactionを中断し、遅延callbackと再利用を拒否する", async () => {
    const f = harness();
    const initial = editor();
    const pending = f.store.save(initial.battle.id, null, initial);
    const rejected = expect(pending).rejects.toThrow("aborted");
    f.store.close();
    f.store.close();
    f.requests[0]?.onsuccess?.();
    f.transactions[0]?.complete();
    await rejected;
    expect(f.rows.size).toBe(0);
    expect(f.transactions[0]?.written).toEqual([]);
    expect(f.closed()).toBe(1);
    await expect(f.store.load(initial.battle.id)).rejects.toThrow("closed");
    const other = harness();
    other.db.onversionchange?.();
    expect(other.closed()).toBe(1);
  });

  it("破損行・異なる対戦ID・不正sequenceを修復したふりで上書きしない", async () => {
    const initial = editor();
    const id = initial.battle.id;
    for (const row of [
      null,
      [],
      { id, sequence: -1, editor: initial },
      { id, sequence: 0, editor: initial, extra: true },
      { id, sequence: 0, editor: { ...initial, observations: [] } },
      {
        id,
        sequence: 0,
        editor: {
          ...initial,
          battle: {
            ...initial.battle,
            id: "00000000-0000-4000-8000-000000000999",
          },
        },
      },
    ]) {
      const f = harness(new Map([[id, row]]));
      await expect(settle(f, f.store.load(id))).rejects.toThrow();
      await expect(settle(f, f.store.save(id, 0, initial))).rejects.toThrow();
      expect(f.transactions.at(-1)?.written).toEqual([]);
    }
    const f = harness();
    expect(() => f.store.save(id, -1, initial)).toThrow();
    expect(() => f.store.save("bad", null, initial)).toThrow();
    expect(() => f.store.load("bad")).toThrow();
    const overflow = harness(
      new Map([
        [id, { id, sequence: Number.MAX_SAFE_INTEGER, editor: initial }],
      ]),
    );
    await expect(
      settle(
        overflow,
        overflow.store.save(id, Number.MAX_SAFE_INTEGER, initial),
      ),
    ).rejects.toThrow("overflow");
  });

  it("所有者別DBを開き、blocked後に遅れて開いた接続は閉じる", async () => {
    const names: string[] = [];
    let created = "";
    let closed = 0;
    const request = {
      result: {
        createObjectStore(name: string) {
          created = name;
        },
        close() {
          closed++;
        },
      },
      onupgradeneeded: () => {},
      onblocked: () => {},
      onsuccess: () => {},
      onerror: () => {},
      error: new Error("IDB unavailable"),
    };
    const indexedDB = {
      open(name: string) {
        names.push(name);
        return request;
      },
    } as unknown as IDBFactory;
    const a = openBattleLocal("a", indexedDB);
    request.onupgradeneeded();
    expect(created).toBe("editors");
    request.onsuccess();
    (await a).close();
    const b = openBattleLocal("b", indexedDB);
    request.onblocked();
    await expect(b).rejects.toThrow("blocked");
    request.onsuccess();
    expect(closed).toBe(2);
    expect(names).toEqual([
      "poke-ciel-battle-editor-v1:a",
      "poke-ciel-battle-editor-v1:b",
    ]);
    const failed = openBattleLocal("a", indexedDB);
    request.onerror();
    await expect(failed).rejects.toThrow("unavailable");
    for (const owner of ["", "x".repeat(257), null])
      expect(() => openBattleLocal(owner as string, indexedDB)).toThrow();
  });

  it("IDB書込失敗・transaction失敗を保存成功にせず、元の保存行を保持する", async () => {
    const initial = editor();
    const id = initial.battle.id;
    const f = harness();
    const original = await settle(f, f.store.save(id, null, initial));
    f.db.failPut = true;
    const next = editBattle(initial, activateBattle(initial.battle));
    await expect(settle(f, f.store.save(id, 0, next))).rejects.toThrow(
      "Quota exceeded",
    );
    expect(f.rows.get(id)).toEqual(original);
    f.db.failPut = false;
    const pending = f.store.save(id, 0, next);
    const rejection = expect(pending).rejects.toThrow("IDB failed");
    f.requests.at(-1)?.onsuccess?.();
    const tx = f.transactions.at(-1);
    if (!tx) throw new Error("Missing transaction");
    Object.assign(tx, { error: new Error("IDB failed") });
    (tx as unknown as { onerror: () => void }).onerror();
    await rejection;
    expect(f.rows.get(id)).toEqual(original);
  });

  it("transaction完了通知の直前に閉じた接続から保存内容を返さない", async () => {
    const f = harness();
    const initial = editor();
    const pending = f.store.load(initial.battle.id);
    const rejection = expect(pending).rejects.toThrow("closed");
    f.requests.at(-1)?.onsuccess?.();
    const tx = f.transactions.at(-1);
    if (!tx) throw new Error("Missing transaction");
    Object.assign(tx, {
      abort: () => {
        throw new Error("Already committed");
      },
    });
    f.store.close();
    tx.complete();
    await rejection;
  });
});
