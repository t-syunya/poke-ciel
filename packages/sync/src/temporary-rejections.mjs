// Payload-free replay policy is separate from the versioned envelope database.
// Older builds can still open that database without a version downgrade error.
export class TemporaryRejections {
  constructor(owner, indexedDB = globalThis.indexedDB) {
    this.owner = owner;
    this.indexedDB = indexedDB;
    this.opening = null;
    this.closed = false;
    this.transactions = new Set();
  }
  async database() {
    if (this.closed) throw new Error("temporary replay policy closed");
    if (!this.opening) {
      this.opening = new Promise((resolve, reject) => {
        const request = this.indexedDB.open(
          `poke-ciel-temporary-rejections-v1:${this.owner}`,
          1,
        );
        let blocked = false;
        request.onupgradeneeded = () =>
          request.result.createObjectStore("rejections", {
            keyPath: "entryHash",
          });
        request.onblocked = () => {
          blocked = true;
          reject(new Error("temporary replay policy blocked"));
        };
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const db = request.result;
          if (blocked || this.closed) {
            db.close();
            reject(new Error("temporary replay policy closed"));
            return;
          }
          db.onversionchange = () => {
            this.close();
            db.close();
          };
          resolve(db);
        };
      });
      // A transient open failure must not poison a future explicit retry.
      this.opening.catch(() => {
        this.opening = null;
      });
    }
    return this.opening;
  }
  async transaction(mode, operation) {
    const db = await this.database();
    if (this.closed) throw new Error("temporary replay policy closed");
    return new Promise((resolve, reject) => {
      const tx = db.transaction("rejections", mode);
      this.transactions.add(tx);
      let request;
      tx.oncomplete = () => {
        this.transactions.delete(tx);
        resolve(request?.result);
      };
      tx.onabort = tx.onerror = () => {
        this.transactions.delete(tx);
        reject(tx.error ?? new Error("temporary replay policy aborted"));
      };
      try {
        request = operation(tx.objectStore("rejections"));
      } catch (error) {
        tx.abort();
        reject(error);
      }
    });
  }
  get(entryHash) {
    return this.transaction("readonly", (store) => store.get(entryHash));
  }
  put(record) {
    return this.transaction("readwrite", (store) => store.put(record));
  }
  async claimCreate(battleId, entryHash, automatic) {
    let claimed = false;
    await this.transaction("readwrite", (store) => {
      const read = store.get(entryHash);
      read.onsuccess = () => {
        const record = read.result;
        if (record?.battleId !== battleId || record.entryHash !== entryHash)
          return;
        if (
          record.status !== "ready" &&
          (automatic || ![400, 404, 409, 410, 422].includes(record.status))
        )
          return;
        store.put({ battleId, entryHash, status: "unknown" });
        claimed = true;
      };
      return read;
    });
    return claimed;
  }
  close() {
    this.closed = true;
    // IDBDatabase.close() alone lets pending writes commit after logout.
    for (const tx of this.transactions) {
      try {
        tx.abort();
      } catch {
        // A transaction may already have committed before its event arrives.
      }
    }
    this.transactions.clear();
    // Also covers an open completing after logout; never attach it again.
    this.opening?.then(
      (db) => db.close(),
      () => {},
    );
  }
}
