import {
  adoptBattleEditor,
  assertBattleTransition,
  type BattleEditor,
  parseBattleEditor,
} from "../../../packages/domain/src/battle-editor";
import { uuidSchema } from "../../../packages/domain/src/index";

export type LocalBattle = {
  id: string;
  sequence: number;
  editor: BattleEditor;
  recoveredAs?: string;
  temporaryFinished?: true;
};

function parseSaved(input: unknown, id: string): LocalBattle {
  if (!input || typeof input !== "object" || Array.isArray(input))
    throw new TypeError("Invalid saved battle");
  const row = input as Record<string, unknown>;
  if (
    !["editor,id,sequence", "editor,id,recoveredAs,sequence"].includes(
      Object.keys(row)
        .filter((key) => key !== "temporaryFinished")
        .sort()
        .join(","),
    ) ||
    row.id !== id ||
    typeof row.sequence !== "number" ||
    !Number.isSafeInteger(row.sequence) ||
    row.sequence < 0
  )
    throw new TypeError("Invalid saved battle");
  const editor = parseBattleEditor(row.editor);
  if (
    row.temporaryFinished !== undefined &&
    (row.temporaryFinished !== true || editor.battle.status !== "finished")
  )
    throw new TypeError("Invalid temporary finish acknowledgement");
  if (editor.battle.id !== id) throw new TypeError("Battle identity mismatch");
  if (row.recoveredAs !== undefined) {
    const recoveredAs = uuidSchema.parse(row.recoveredAs);
    if (recoveredAs === id) throw new TypeError("Invalid recovery identity");
    return {
      id,
      sequence: row.sequence,
      editor,
      recoveredAs,
      ...(row.temporaryFinished ? { temporaryFinished: true as const } : {}),
    };
  }
  return {
    id,
    sequence: row.sequence,
    editor,
    ...(row.temporaryFinished ? { temporaryFinished: true as const } : {}),
  };
}

/** This database holds only local editing state; it does not acknowledge cloud
 * synchronization. The caller must pass the authenticated owner and close the
 * connection when that session is hidden. No data is copied between owners. */
export function openBattleLocal(
  owner: string,
  indexedDB: IDBFactory = globalThis.indexedDB,
): Promise<BattleLocal> {
  if (typeof owner !== "string" || !owner || owner.length > 256)
    throw new TypeError("Owner required");
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(`poke-ciel-battle-editor-v1:${owner}`, 1);
    let blocked = false;
    request.onupgradeneeded = () => {
      request.result.createObjectStore("editors", { keyPath: "id" });
    };
    request.onerror = () => reject(request.error);
    request.onblocked = () => {
      blocked = true;
      reject(new Error("Battle database blocked"));
    };
    request.onsuccess = () => {
      if (blocked) request.result.close();
      else resolve(new BattleLocal(request.result));
    };
  });
}

export class BattleLocal {
  private closed = false;
  private transactions = new Set<IDBTransaction>();
  constructor(private readonly db: IDBDatabase) {
    db.onversionchange = () => this.close();
  }

  load(id: string): Promise<LocalBattle | null> {
    return this.transaction(id, "readonly", (saved) => saved);
  }

  markTemporaryFinished(id: string): Promise<void> {
    return this.transaction(id, "readwrite", (saved, store) => {
      if (!saved || saved.editor.battle.status !== "finished")
        throw new Error("Finished battle required");
      store.put({ ...saved, temporaryFinished: true });
    });
  }

  /** Durable actual states also serve as unsent intents after a crash between
   * the editor commit and outbox enqueue. No separate schema or data copy. */
  list(): Promise<LocalBattle[]> {
    if (this.closed) return Promise.reject(new Error("Battle database closed"));
    return new Promise((resolve, reject) => {
      const tx = this.db.transaction("editors", "readonly");
      this.transactions.add(tx);
      let rows: LocalBattle[] = [];
      let failure: unknown;
      tx.oncomplete = () => {
        this.transactions.delete(tx);
        if (this.closed) reject(new Error("Battle database closed"));
        else resolve(rows);
      };
      tx.onerror = tx.onabort = () => {
        this.transactions.delete(tx);
        reject(failure ?? tx.error ?? new Error("Battle transaction aborted"));
      };
      const request = tx.objectStore("editors").getAll();
      request.onsuccess = () => {
        if (this.closed) return;
        try {
          rows = request.result.map((raw: unknown) => {
            const id = uuidSchema.parse((raw as { id?: unknown } | null)?.id);
            return parseSaved(raw, id);
          });
        } catch (error) {
          failure = error;
          tx.abort();
        }
      };
    });
  }

  /** CAS prevents one tab's stale Undo/Redo from replacing another tab's edit.
   * The whole editor (actual, virtual and history) is committed atomically. */
  save(
    id: string,
    expectedSequence: number | null,
    input: unknown,
  ): Promise<LocalBattle> {
    return this.write(id, expectedSequence, input, false);
  }

  /** Reviewed adoption derives history inside the durable CAS transaction. */
  adopt(
    id: string,
    expectedSequence: number,
    input: unknown,
  ): Promise<LocalBattle> {
    return this.write(id, expectedSequence, input, true);
  }

  /** Preserve the original as a read-only local record and its entire editor
   * as another identity in one transaction. Repeating after a sync-store
   * failure reuses the same copy, including any later edits to that copy. */
  recover(id: string, expectedSequence: number, recoveredAs: string) {
    uuidSchema.parse(recoveredAs);
    if (recoveredAs === id) throw new TypeError("Invalid recovery identity");
    return this.transaction(id, "readwrite", (saved, store, fail) => {
      if (!saved || saved.sequence !== expectedSequence)
        throw new Error("Local battle conflict");
      if (saved.recoveredAs && saved.recoveredAs !== recoveredAs)
        throw new Error("Recovery identity changed");
      const next: LocalBattle = saved.recoveredAs
        ? saved
        : { ...saved, sequence: saved.sequence + 1, recoveredAs };
      if (!Number.isSafeInteger(next.sequence))
        throw new TypeError("Local sequence overflow");
      const request = store.get(recoveredAs);
      request.onsuccess = () => {
        if (this.closed) return;
        try {
          if (saved.recoveredAs) {
            parseSaved(request.result, recoveredAs);
          } else {
            if (request.result !== undefined)
              throw new Error("Recovery destination exists");
            const rekey = (battle: BattleEditor["battle"]) => ({
              ...battle,
              id: recoveredAs,
              revision: 0,
            });
            const editor = parseBattleEditor({
              ...saved.editor,
              battle: rekey(saved.editor.battle),
              undo: saved.editor.undo.map(rekey),
              redo: saved.editor.redo.map(rekey),
            });
            store.put({ id: recoveredAs, sequence: 0, editor });
            store.put(next);
          }
        } catch (error) {
          fail(error);
        }
      };
      return next;
    });
  }

  private write(
    id: string,
    expectedSequence: number | null,
    input: unknown,
    adoption: boolean,
  ): Promise<LocalBattle> {
    const editor = parseBattleEditor(input);
    if (editor.battle.id !== id)
      throw new TypeError("Battle identity mismatch");
    if (
      expectedSequence !== null &&
      (!Number.isSafeInteger(expectedSequence) || expectedSequence < 0)
    )
      throw new TypeError("Invalid local sequence");
    return this.transaction(id, "readwrite", (saved, store) => {
      if ((saved?.sequence ?? null) !== expectedSequence)
        throw new Error("Local battle conflict");
      if (saved?.recoveredAs) throw new Error("Recovered battle is read-only");
      if (adoption) {
        if (!saved) throw new Error("Saved battle required");
        const adopted = adoptBattleEditor(saved.editor, editor.battle);
        if (JSON.stringify(adopted) !== JSON.stringify(editor))
          throw new TypeError("Adoption editor mismatch");
      } else if (
        saved &&
        JSON.stringify(saved.editor.battle) !== JSON.stringify(editor.battle)
      )
        assertBattleTransition(saved.editor.battle, editor.battle);
      // A local edit cannot invent a server acknowledgement. Only reviewed
      // adoption may change the revision of an already saved editor.
      if (
        !adoption &&
        saved &&
        saved.editor.battle.revision !== editor.battle.revision
      )
        throw new TypeError("Local edit cannot acknowledge a revision");
      const sequence = expectedSequence === null ? 0 : expectedSequence + 1;
      if (!Number.isSafeInteger(sequence))
        throw new TypeError("Local sequence overflow");
      const row = {
        id,
        sequence,
        editor,
        ...(saved?.temporaryFinished
          ? { temporaryFinished: true as const }
          : {}),
      };
      store.put(row);
      return row;
    });
  }

  private transaction<T>(
    id: string,
    mode: IDBTransactionMode,
    operation: (
      saved: LocalBattle | null,
      store: IDBObjectStore,
      fail: (error: unknown) => void,
    ) => T,
  ): Promise<T> {
    uuidSchema.parse(id);
    if (this.closed) return Promise.reject(new Error("Battle database closed"));
    return new Promise((resolve, reject) => {
      const tx = this.db.transaction("editors", mode);
      this.transactions.add(tx);
      let result: T;
      let failure: unknown;
      tx.oncomplete = () => {
        this.transactions.delete(tx);
        if (this.closed) reject(new Error("Battle database closed"));
        else resolve(result);
      };
      tx.onerror = tx.onabort = () => {
        this.transactions.delete(tx);
        reject(failure ?? tx.error ?? new Error("Battle transaction aborted"));
      };
      const store = tx.objectStore("editors");
      const request = store.get(id);
      request.onsuccess = () => {
        // An already queued IDB callback can arrive after logout/close.
        if (this.closed) return;
        try {
          result = operation(
            request.result === undefined
              ? null
              : parseSaved(request.result, id),
            store,
            (error) => {
              failure = error;
              tx.abort();
            },
          );
        } catch (error) {
          failure = error;
          tx.abort();
        }
      };
    });
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    for (const tx of this.transactions) {
      try {
        tx.abort();
      } catch {
        /* A completed transaction cannot be aborted. */
      }
    }
    this.transactions.clear();
    this.db.close();
  }
}
