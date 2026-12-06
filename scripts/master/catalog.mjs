// Offline generation and publication. Runtime readers share the pure M01 checks.
import { createHash } from "node:crypto";
import { encode, normalizeMaster } from "../../packages/master/src/catalog.mjs";

export {
  checkTeam,
  encode,
  normalizeSearch,
  search,
} from "../../packages/master/src/catalog.mjs";
export const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const requireValue = (condition, message) => {
  if (!condition) throw new Error(message);
};
export function generate(bytes, pin) {
  requireValue(hash(bytes) === pin.sha256, "Input hash mismatch");
  return normalizeMaster(JSON.parse(bytes.toString()), pin);
}

export async function updateMaster({ acquire, pin, storage, regress }) {
  const previous = await storage.latest();
  try {
    const master = generate(await acquire(), pin);
    requireValue((await regress(master)) === true, "Regression rejected");
    const bytes = encode(master),
      digest = hash(bytes);
    const key = `masters/${master.dataVersion}/${digest}.json`;
    await storage.putIfAbsent(key, bytes);
    requireValue(
      hash(await storage.get(key)) === digest,
      "Stored hash mismatch",
    );
    const versionKey = `versions/${master.dataVersion}.sha256`;
    await storage.putIfAbsent(versionKey, digest);
    requireValue(
      (await storage.get(versionKey)).toString() === digest,
      "Data version content conflict",
    );
    const pointer = { key, sha256: digest, dataVersion: master.dataVersion };
    requireValue(
      await storage.compareAndSwapLatest(previous, pointer),
      "Concurrent update",
    );
    return { status: "updated", pointer };
  } catch (error) {
    const pointer = await storage.latest();
    return {
      status: pointer ? "retained" : "unavailable",
      pointer,
      reason: error.message,
    };
  }
}

export async function readMaster(storage, pointer) {
  requireValue(pointer, "Master unavailable");
  const bytes = await storage.get(pointer.key);
  requireValue(hash(bytes) === pointer.sha256, "Read hash mismatch");
  const master = JSON.parse(bytes);
  requireValue(
    master.dataVersion === pointer.dataVersion && master.schemaVersion === 1,
    "Read version mismatch",
  );
  return master;
}
