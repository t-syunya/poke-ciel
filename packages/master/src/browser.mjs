import { sha256 } from "../../storage/src/snapshots.mjs";
import { encode, validateGeneratedMaster } from "./catalog.mjs";

const limit = 8 * 1024 * 1024;
export async function verifyCatalog(input, version = null) {
  const value = structuredClone(input);
  if (
    !value ||
    Object.keys(value).sort().join() !==
      "dataVersion,master,schemaVersion,sha256" ||
    value.schemaVersion !== 1 ||
    typeof value.dataVersion !== "string" ||
    !/^[a-z0-9-]{1,64}$/.test(value.dataVersion) ||
    (version !== null && value.dataVersion !== version) ||
    typeof value.sha256 !== "string" ||
    !/^[a-f0-9]{64}$/.test(value.sha256)
  )
    throw new Error("Invalid catalog envelope");
  validateGeneratedMaster(value.master);
  const bytes = new TextEncoder().encode(encode(value.master));
  if (
    value.master.dataVersion !== value.dataVersion ||
    bytes.length > limit ||
    (await sha256(bytes)) !== value.sha256
  )
    throw new Error("Catalog version/hash mismatch");
  return value;
}

// An independent owner database avoids changing the long-term resource schema.
// The verified SyncSession supplies owner; no UI-selected identity is used.
export function openCatalog(owner, indexedDB = globalThis.indexedDB) {
  if (typeof owner !== "string" || !owner || owner.length > 256)
    throw new TypeError("owner required");
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(`poke-ciel-catalog-v1:${owner}`, 1);
    let blocked = false;
    request.onupgradeneeded = () => request.result.createObjectStore("catalog");
    request.onerror = () => reject(request.error);
    request.onblocked = () => {
      blocked = true;
      reject(new Error("catalog database blocked"));
    };
    request.onsuccess = () => {
      const db = request.result;
      if (blocked) {
        db.close();
        return;
      }
      let closed = false;
      const transactions = new Set();
      const close = () => {
        closed = true;
        for (const transaction of transactions) transaction.abort();
        db.close();
      };
      db.onversionchange = close;
      const transact = (mode, operation) =>
        new Promise((resolve, reject) => {
          if (closed) {
            reject(new Error("catalog database closed"));
            return;
          }
          const tx = db.transaction("catalog", mode);
          transactions.add(tx);
          let result;
          tx.oncomplete = () => {
            transactions.delete(tx);
            resolve(result);
          };
          tx.onabort = tx.onerror = () => {
            transactions.delete(tx);
            reject(tx.error ?? new Error("catalog transaction aborted"));
          };
          operation(
            tx.objectStore("catalog"),
            (value) => {
              result = value;
            },
            tx,
          );
        });
      resolve({
        close,
        async read(version = null) {
          const input = await transact("readonly", (store, done) => {
            const req = store.get(
              version === null ? "latest" : `version:${version}`,
            );
            req.onsuccess = () => done(req.result);
          });
          return input === undefined ? null : verifyCatalog(input, version);
        },
        async save(input, latest = false) {
          const value = await verifyCatalog(input);
          await transact("readwrite", (store, _done, tx) => {
            const req = store.get(`version:${value.dataVersion}`);
            req.onsuccess = () => {
              if (req.result && req.result.sha256 !== value.sha256) {
                tx.abort();
                return;
              }
              store.put(value, `version:${value.dataVersion}`);
              if (latest) store.put(value, "latest");
            };
          });
          return structuredClone(value);
        },
      });
    };
  });
}

// A bounded HTTP reader keeps damaged network responses out of IndexedDB.
export async function catalogResponse(response, version = null) {
  if (!response.ok || !response.body) throw new Error("catalog unavailable");
  const reader = response.body.getReader();
  const chunks = [];
  let length = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      length += value.byteLength;
      // Envelope adds a small, bounded amount to the 8 MiB master payload.
      if (length > limit + 1024) throw new Error("catalog response too large");
      chunks.push(value);
    }
  } finally {
    await reader.cancel();
  }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  return verifyCatalog(
    JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)),
    version,
  );
}
