import type { calculateMatchups } from "./batch";
import { calculateDamage } from "./calculation";
import type { DamageMaster } from "./damage";

/** Internal Worker batch runner. Yield a task between contexts so that message
 * events (including cancellation) can run. A microtask yield is insufficient.
 * The host supplies a verified, pinned master and owns the AbortController.
 */
export async function runMatchupBatch(
  master: DamageMaster,
  versions: Parameters<typeof calculateMatchups>[1],
  contexts: readonly unknown[],
  options: Parameters<typeof calculateMatchups>[3] = {},
  yieldTask: () => Promise<void> = () =>
    new Promise((resolve) => setTimeout(resolve, 0)),
): Promise<ReturnType<typeof calculateMatchups>> {
  if (!Array.isArray(contexts) || contexts.length > 144)
    throw new RangeError("At most 144 matchup contexts per batch");
  const pinnedMaster = structuredClone(master);
  const pinnedVersions = structuredClone(versions);
  const snapshots = structuredClone(contexts);
  const calculationOptions = { distribution: options.distribution };
  const results: ReturnType<typeof calculateMatchups>["results"] = [];
  const total = snapshots.length;
  options.onProgress?.(0, total);
  for (const [index, context] of snapshots.entries()) {
    if (!options.signal?.aborted) await yieldTask();
    if (options.signal?.aborted) return { status: "cancelled", results, total };
    results.push({
      index,
      result: calculateDamage(
        pinnedMaster,
        pinnedVersions,
        context,
        calculationOptions,
      ),
    });
    options.onProgress?.(results.length, total);
  }
  return { status: "completed", results, total };
}
