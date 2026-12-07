import type { TemporaryBattles } from "../../database/src/temporary.mjs";
import {
  type DurableMetaStorage,
  type MetaDatabase,
  metaDigest,
} from "./durable";
import { DurableBattleMeta } from "./durable-battle";
import type { Statistics } from "./index";
import type { BattleMetaReference } from "./retention";
import { battleMetaStatus, dailyUpdate, readMeta } from "./update";

// Offline composition only. The host supplies synthetic acquisition, isolated
// stores and trusted owner lookup. No production binding or fetch fallback.
export function createDurableMetaRuntime(options: {
  enabled: boolean;
  db: MetaDatabase;
  store: DurableMetaStorage;
  battles: TemporaryBattles;
  battleOwner: (battleId: string) => Promise<string | null>;
  clock: () => number;
  acquire: (now: number) => Promise<Statistics[]>;
  quality: (data: Statistics[]) => Promise<boolean>;
}) {
  const { enabled, db, store, battles, battleOwner, clock, acquire, quality } =
    options;
  const references = (authority: TemporaryBattles) =>
    new DurableBattleMeta(db, store, authority);
  const requireEnabled = () => {
    if (!enabled) throw new Error("local meta disabled");
  };
  return {
    read(id: string) {
      return readMeta(store, id, clock(), enabled);
    },
    async scheduled(event: { cron: string }) {
      if (event.cron !== "0 0 * * *")
        throw new Error("unknown local meta schedule");
      const now = clock();
      if (!Number.isSafeInteger(now) || now < 0)
        throw new TypeError("invalid timestamp");
      if (!enabled) return { status: "disabled" as const };
      const failures: unknown[] = [];
      let result: Awaited<ReturnType<typeof dailyUpdate>> | undefined;
      try {
        const refs = references(battles);
        // Repair even on not-due invocations, before cleanup can remove rows.
        // Failures abort acquisition and remain retryable from SQL.
        for (const ref of await refs.inventory()) {
          try {
            const owner = await battleOwner(ref.battleId);
            if (owner === null) continue;
            const row = await battles.read(owner, ref.battleId);
            if (!row) {
              const retired = await battles.readRetirement(owner, ref.battleId);
              if (retired && retired.revision >= ref.revision)
                await refs.removeRetired(ref);
              continue;
            }
            await refs.reconcile(
              owner,
              ref.battleId,
              row.revision,
              ref.revision,
              ref,
            );
          } catch (error) {
            // Continue independent repairs, but do not acquire a new version.
            failures.push(error);
          }
        }
        if (failures.length === 0) {
          result = await dailyUpdate({
            enabled,
            now,
            store,
            acquire: () => acquire(now),
            quality,
          });
        }
      } catch (error) {
        failures.push(error);
      }
      // Authority outages must not indefinitely retain expired references.
      // Cleanup preserves live refs, heads and unconfirmed writers using
      // SQL deadlines independently of reconciliation.
      try {
        await store.cleanup(clock());
      } catch (error) {
        failures.push(error);
      }
      if (failures.length === 1) throw failures[0];
      if (failures.length > 1)
        throw new AggregateError(failures, "meta schedule failed");
      if (!result) throw new Error("meta schedule returned no result");
      return result;
    },
    async propagateBattle(
      authority: TemporaryBattles,
      owner: string,
      battle: string,
      revision: number,
      expected: Pick<BattleMetaReference, "lastManualEditAt" | "finishedAt">,
    ) {
      requireEnabled();
      const refs = references(authority);
      const prior = (await refs.inventory()).find(
        (ref) =>
          ref.battleId === battle &&
          ref.lastManualEditAt === expected.lastManualEditAt &&
          ref.finishedAt === expected.finishedAt,
      );
      return prior
        ? refs.reconcile(owner, battle, revision, prior.revision, expected)
        : false;
    },
    async battleMeta(
      authority: TemporaryBattles,
      owner: string,
      battle: string,
      revision: number,
      species: string,
      retain: boolean,
    ) {
      requireEnabled();
      const refs = references(authority);
      let bytes: string | null;
      const current = await readMeta(store, species, clock(), true);
      if (retain) {
        if (!current.data || !current.version)
          throw new Error("meta unavailable");
        bytes = await refs.retain(
          owner,
          battle,
          revision,
          current.version,
          species,
        );
      } else bytes = await refs.restore(owner, battle, revision, species);
      if (!bytes) return null;
      const version = await metaDigest(bytes);
      if ((await refs.restore(owner, battle, revision, species)) !== bytes)
        return null;
      const data: Statistics = JSON.parse(bytes)[0];
      return {
        status: battleMetaStatus(data, current, clock()),
        version,
        data,
      };
    },
  };
}
