import { validateGeneratedMaster } from "../../master/src/catalog.mjs";
import { sha256 } from "./snapshots.mjs";

export const CATALOG_MAX_BYTES = 8 * 1024 * 1024;
const versionPattern = /^[a-z0-9-]{1,64}$/;
const hashPattern = /^[a-f0-9]{64}$/;
const decoder = new TextDecoder("utf-8", { fatal: true });

export class CatalogError extends Error {
  constructor(status) {
    super("Catalog unavailable");
    this.status = status;
  }
}

async function read(bucket, key, missingStatus = 503) {
  const object = await bucket.get(key);
  if (!object) throw new CatalogError(missingStatus);
  if (!Number.isSafeInteger(object.size) || object.size > CATALOG_MAX_BYTES)
    throw new CatalogError(503);
  // Bound the stream as well as metadata; never trust a declared object size.
  const reader = object.body.getReader();
  const chunks = [];
  let length = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > CATALOG_MAX_BYTES) throw new CatalogError(503);
      chunks.push(value);
    }
  } finally {
    await reader.cancel();
  }
  if (length !== object.size) throw new CatalogError(503);
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  return bytes;
}

// Read only. Keys derive solely from validated version/hash, never from callers.
export async function readCatalog(bucket, dataVersion = null) {
  if (
    dataVersion !== null &&
    (typeof dataVersion !== "string" || !versionPattern.test(dataVersion))
  )
    throw new CatalogError(400);
  if (!bucket) throw new CatalogError(503);
  try {
    let pointer;
    if (dataVersion === null) {
      pointer = JSON.parse(
        decoder.decode(await read(bucket, "catalog/latest.json")),
      );
      if (
        !pointer ||
        Object.keys(pointer).sort().join() !== "dataVersion,key,sha256" ||
        typeof pointer.dataVersion !== "string" ||
        !versionPattern.test(pointer.dataVersion) ||
        typeof pointer.sha256 !== "string" ||
        !hashPattern.test(pointer.sha256) ||
        pointer.key !== `masters/${pointer.dataVersion}/${pointer.sha256}.json`
      )
        throw new CatalogError(503);
      dataVersion = pointer.dataVersion;
    }
    const digest = decoder.decode(
      await read(
        bucket,
        `catalog/versions/${dataVersion}.sha256`,
        pointer ? 503 : 404,
      ),
    );
    if (!hashPattern.test(digest) || (pointer && pointer.sha256 !== digest))
      throw new CatalogError(503);
    const bytes = await read(
      bucket,
      `catalog/masters/${dataVersion}/${digest}.json`,
    );
    if ((await sha256(bytes)) !== digest) throw new CatalogError(503);
    const master = validateGeneratedMaster(JSON.parse(decoder.decode(bytes)));
    if (master.dataVersion !== dataVersion) throw new CatalogError(503);
    return { schemaVersion: 1, dataVersion, sha256: digest, master };
  } catch (error) {
    if (error instanceof CatalogError) throw error;
    throw new CatalogError(503);
  }
}
