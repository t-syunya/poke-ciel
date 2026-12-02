import { randomUUID } from "node:crypto";
import { link, mkdir, open, readFile, rename, unlink } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { encode } from "./catalog.mjs";

// Local adapter for offline generation/reproduction. Production R2 bindings and
// scheduling are deliberately separate from this implementation.
export function fileStorage(root) {
  const directory = resolve(root);
  const path = (key, allowVersion = false) => {
    if (
      !/^masters\/[a-z0-9-]+\/[a-f0-9]{64}\.json$/.test(key) &&
      !(allowVersion && /^versions\/[a-z0-9-]+\.sha256$/.test(key))
    )
      throw new Error("Invalid master key");
    return resolve(directory, key);
  };
  const latest = async () => {
    try {
      const value = JSON.parse(
        await readFile(resolve(directory, "latest.json"), "utf8"),
      );
      path(value.key);
      if (
        !/^[a-f0-9]{64}$/.test(value.sha256) ||
        typeof value.dataVersion !== "string"
      )
        throw new Error("Invalid latest pointer");
      return value;
    } catch (error) {
      if (error.code === "ENOENT") return null;
      throw error;
    }
  };
  return {
    latest,
    get: async (key) => readFile(path(key, true)),
    async putIfAbsent(key, bytes) {
      const target = path(key, true);
      await mkdir(dirname(target), { recursive: true });
      const temporary = `${target}.${randomUUID()}.tmp`;
      const handle = await open(temporary, "wx");
      try {
        try {
          await handle.writeFile(bytes);
          await handle.sync();
        } finally {
          await handle.close();
        }
        // Hard linking publishes the complete file atomically without replacing
        // an existing immutable object, including a concurrent writer's object.
        try {
          await link(temporary, target);
        } catch (error) {
          if (error.code !== "EEXIST") throw error;
        }
      } finally {
        await unlink(temporary);
      }
    },
    async compareAndSwapLatest(previous, next) {
      path(next.key);
      await mkdir(directory, { recursive: true });
      const lockPath = resolve(directory, ".latest.lock");
      let lock;
      try {
        lock = await open(lockPath, "wx");
      } catch (error) {
        if (error.code === "EEXIST") return false;
        throw error;
      }
      let pending;
      try {
        if (encode(await latest()) !== encode(previous)) return false;
        const temporary = resolve(directory, `.latest-${randomUUID()}.json`);
        const handle = await open(temporary, "wx");
        pending = temporary;
        try {
          await handle.writeFile(encode(next));
          await handle.sync();
        } finally {
          await handle.close();
        }
        await rename(temporary, resolve(directory, "latest.json"));
        pending = undefined;
        return true;
      } finally {
        if (pending)
          await unlink(pending).catch((error) => process.emitWarning(error));
        // Cleanup must not change the outcome of the atomic pointer switch.
        // Attempt both steps even if closing the lock fails.
        for (const release of [() => lock.close(), () => unlink(lockPath)]) {
          try {
            await release();
          } catch (error) {
            process.emitWarning(error, { type: "MasterLockReleaseWarning" });
          }
        }
      }
    },
  };
}
