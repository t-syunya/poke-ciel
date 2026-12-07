import type { TemporaryBattles } from "../../database/src/temporary.mjs";
import {
  createBattleMetaMutator,
  createBattleMetaReader,
  createBattleMetaReconciler,
  createBattleMetaRetainer,
} from "./battle";
import { readLocalMeta, updateLocalMeta, validateLocalMetaJob } from "./local";
import type { BattleMetaReference } from "./retention";
import { battleMetaStatus } from "./update";

// Explicit offline composition root. Nothing imports this into the deployment
// Worker. A host drives scheduled() and supplies trusted battle events; reads
// never trigger acquisition or extend reference lifetimes.
export function createLocalMetaRuntime(
  options: Omit<Parameters<typeof updateLocalMeta>[0], "now"> & {
    clock: () => number;
    battles?: TemporaryBattles;
    // Trusted offline host lookup, never a request parameter or backup field.
    battleOwner?: (battleId: string) => Promise<string | null>;
  },
) {
  const { clock, battles, battleOwner, ...job } = options;
  if (battleOwner && !battles)
    throw new TypeError("battle repair requires authority");
  const requireEnabled = () => {
    if (!job.enabled) throw new Error("local meta disabled");
  };
  return {
    async battleMeta(
      authority: TemporaryBattles,
      ownerId: string,
      battleId: string,
      revision: number,
      species: string,
      retain: boolean,
    ) {
      requireEnabled();
      let reference: BattleMetaReference | null;
      const current = await readLocalMeta(job.store, species, clock(), true);
      if (retain) {
        if (!current.data || !current.version)
          throw new Error("meta unavailable");
        reference = await createBattleMetaRetainer(authority, job.store, true)(
          ownerId,
          battleId,
          revision,
          current.version,
          species,
        );
      } else {
        reference = await job.store.findSpeciesReference(battleId, species);
      }
      if (!reference) return null;
      const bytes = await createBattleMetaReader(authority, job.store, true)(
        ownerId,
        revision,
        reference,
      );
      if (!bytes) return null;
      const data = JSON.parse(bytes)[0];
      return {
        status: battleMetaStatus(data, current, clock()),
        version: reference.objectId,
        data,
      };
    },
    async propagateBattle(
      authority: TemporaryBattles,
      ownerId: string,
      battleId: string,
      revision: number,
      expected: Pick<BattleMetaReference, "lastManualEditAt" | "finishedAt">,
    ) {
      requireEnabled();
      return createBattleMetaReconciler(authority, job.store, job.enabled)(
        ownerId,
        battleId,
        revision,
        expected,
      );
    },
    async reconcileBattle(
      ownerId: string,
      battleId: string,
      revision: number,
      expected: Pick<BattleMetaReference, "lastManualEditAt" | "finishedAt">,
    ) {
      requireEnabled();
      if (!battles) throw new Error("battle authority unavailable");
      return createBattleMetaReconciler(battles, job.store, job.enabled)(
        ownerId,
        battleId,
        revision,
        expected,
      );
    },
    async changeBattle(
      ownerId: string,
      battleId: string,
      revision: number,
      event: "edit" | "finish",
      payload: unknown = {},
    ) {
      requireEnabled();
      if (!battles) throw new Error("battle authority unavailable");
      return createBattleMetaMutator(battles, job.store, job.enabled)(
        ownerId,
        battleId,
        revision,
        event,
        payload,
      );
    },
    async retainBattle(
      ownerId: string,
      battleId: string,
      revision: number,
      objectId: string,
      species: string,
    ) {
      requireEnabled();
      if (!battles) throw new Error("battle authority unavailable");
      return createBattleMetaRetainer(battles, job.store, job.enabled)(
        ownerId,
        battleId,
        revision,
        objectId,
        species,
      );
    },
    async restoreBattle(
      ownerId: string,
      revision: number,
      reference: BattleMetaReference,
    ) {
      requireEnabled();
      if (!battles) throw new Error("battle authority unavailable");
      return createBattleMetaReader(battles, job.store, job.enabled)(
        ownerId,
        revision,
        reference,
      );
    },
    async scheduled(event: { cron: string }) {
      // Validate before storage, cleanup, acquisition or reading the clock.
      if (event.cron !== "0 0 * * *")
        throw new Error("unknown local meta schedule");
      const attempt = { ...job, ids: [...job.ids], now: clock(), clock };
      validateLocalMetaJob(attempt);
      // Scan durable references on every invocation, including not-due runs.
      // Authority failures stop acquisition, but never independent repairs or
      // expiry cleanup. The durable inventory remains available for retry.
      const failures: unknown[] = [];
      try {
        if (job.enabled && battles && battleOwner) {
          for (const ref of await job.store.battleReferences()) {
            try {
              const owner = await battleOwner(ref.battleId);
              if (owner === null) continue;
              const row = await battles.read(owner, ref.battleId);
              if (row === null) {
                if (await battles.readRetirement(owner, ref.battleId))
                  await job.store.removeRetiredReference(ref);
                continue;
              }
              await createBattleMetaReconciler(battles, job.store, true)(
                owner,
                ref.battleId,
                row.revision,
                ref,
              );
            } catch (error) {
              failures.push(error);
            }
          }
        }
      } catch (error) {
        failures.push(error);
      }
      if (failures.length) {
        try {
          await job.store.cleanup(attempt.now);
        } catch (error) {
          failures.push(error);
        }
        if (failures.length === 1) throw failures[0];
        throw new AggregateError(failures, "meta schedule failed");
      }
      return updateLocalMeta(attempt);
    },
    read(id: string) {
      return readLocalMeta(job.store, id, clock(), job.enabled);
    },
    async retain(reference: BattleMetaReference, id: string) {
      requireEnabled();
      return job.store.retainSpecies(reference, id, clock());
    },
    async battleEvent(
      battleId: string,
      expected: Pick<BattleMetaReference, "lastManualEditAt" | "finishedAt">,
      event: "edit" | "finish",
    ) {
      requireEnabled();
      return job.store.acceptBattleEvent(battleId, expected, event, clock());
    },
    async restore(reference: BattleMetaReference) {
      requireEnabled();
      return job.store.restore(reference, clock());
    },
  };
}
