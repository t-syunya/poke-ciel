import type { TemporaryBattles } from "../../database/src/temporary.mjs";
import {
  type DurableMetaStorage,
  type MetaDatabase,
  metaDigest,
  parseMetaSnapshot,
} from "./durable";
import { speciesId } from "./index";
import { canReadReference, referenceExpiry } from "./retention";

type RefRow = {
  battle_id: string;
  species_id: string;
  object_hash: string;
  revision: number;
  last_manual_edit_at: number;
  finished_at: number | null;
};
type Dates = { lastManualEditAt: number; finishedAt: number | null };
function reference(row: RefRow) {
  return {
    battleId: row.battle_id,
    objectId: row.object_hash,
    lastManualEditAt: row.last_manual_edit_at,
    finishedAt: row.finished_at,
  };
}
function revision(value: number) {
  if (!Number.isSafeInteger(value) || value < 0)
    throw new TypeError("invalid revision");
}

// Owner identity must come from the authenticated host. Backup metadata and
// object existence grant no authority. Reads/restore never change timestamps.
export class DurableBattleMeta {
  constructor(
    private db: MetaDatabase,
    private store: DurableMetaStorage,
    private authority: TemporaryBattles,
  ) {}
  // SQL inventory survives process restarts. Return every distinct lifecycle:
  // conflicting species rows must fail CAS rather than pick an arbitrary row.
  async inventory() {
    const { results } = await this.db
      .prepare(
        `SELECT DISTINCT battle_id,revision,last_manual_edit_at,finished_at
         FROM battle_meta_refs ORDER BY battle_id,revision`,
      )
      .all<
        Pick<
          RefRow,
          "battle_id" | "revision" | "last_manual_edit_at" | "finished_at"
        >
      >();
    return results.map((row) => ({
      battleId: row.battle_id,
      revision: row.revision,
      lastManualEditAt: row.last_manual_edit_at,
      finishedAt: row.finished_at,
    }));
  }
  async removeRetired(
    ref: Awaited<ReturnType<DurableBattleMeta["inventory"]>>[number],
  ) {
    await this.db
      .prepare(
        `DELETE FROM battle_meta_refs WHERE battle_id=? AND revision=?
       AND last_manual_edit_at=? AND finished_at IS ?`,
      )
      .bind(ref.battleId, ref.revision, ref.lastManualEditAt, ref.finishedAt)
      .run();
  }
  private async live(owner: string, battle: string, rev: number, dates: Dates) {
    const row = await this.authority.read(owner, battle);
    return (
      row !== null &&
      row.revision === rev &&
      row.lastAcceptedEditAt === dates.lastManualEditAt &&
      row.finishedAt === dates.finishedAt
    );
  }
  async retain(
    owner: string,
    battle: string,
    rev: number,
    version: string,
    species: string,
  ) {
    revision(rev);
    speciesId(species);
    const row = await this.authority.read(owner, battle);
    if (!row || row.revision !== rev) return null;
    const dates = {
      lastManualEditAt: row.lastAcceptedEditAt,
      finishedAt: row.finishedAt,
    };
    const ref = { battleId: battle, objectId: version, ...dates };
    if (!canReadReference(ref, this.authority.now())) return null;
    const bytes = await this.store.read(version);
    if (!bytes) return null;
    const entry = parseMetaSnapshot(bytes, version).find(
      (item) => item.speciesId === species,
    );
    if (!entry || entry.fetchedAt > this.authority.now()) return null;
    const subset = JSON.stringify([entry]);
    const id = await metaDigest(subset);
    return this.store.reserved(id, async (token) => {
      await this.store.createSpecies(id, subset, species);
      // Bucket I/O can outlive the selected revision or the original expiry.
      // Do not persist a reference already known to be invalid after that wait.
      // Restore still rechecks authority after insertion for concurrent edits.
      if (
        !(await this.live(owner, battle, rev, dates)) ||
        !canReadReference(ref, this.authority.now())
      )
        return null;
      // All species must agree on the same authoritative lifecycle. The object
      // must still be ready at insertion, atomically with the reference check.
      const statement = this.db
        .prepare(
          `INSERT INTO battle_meta_refs(battle_id,species_id,object_hash,revision,last_manual_edit_at,finished_at,expires_at)
       SELECT ?,?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM meta_objects WHERE hash=? AND state='ready')
       AND NOT EXISTS(SELECT 1 FROM battle_meta_refs WHERE battle_id=? AND
         (revision<>? OR last_manual_edit_at<>? OR finished_at IS NOT ?))
       ON CONFLICT(battle_id,species_id) DO UPDATE SET object_hash=excluded.object_hash,
         expires_at=excluded.expires_at
       WHERE battle_meta_refs.revision=excluded.revision
         AND battle_meta_refs.last_manual_edit_at=excluded.last_manual_edit_at
         AND battle_meta_refs.finished_at IS excluded.finished_at`,
        )
        .bind(
          battle,
          species,
          id,
          rev,
          dates.lastManualEditAt,
          dates.finishedAt,
          referenceExpiry(ref),
          id,
          battle,
          rev,
          dates.lastManualEditAt,
          dates.finishedAt,
        );
      if (!(await this.store.complete(statement, token))) return null;
      const restored = await this.restore(owner, battle, rev, species);
      return restored === subset ? restored : null;
    });
  }
  async restore(owner: string, battle: string, rev: number, species: string) {
    revision(rev);
    speciesId(species);
    const ref = await this.db
      .prepare(
        "SELECT * FROM battle_meta_refs WHERE battle_id=? AND species_id=?",
      )
      .bind(battle, species)
      .first<RefRow>();
    if (!ref || ref.revision !== rev) return null;
    const dates = reference(ref);
    const matches = async () =>
      (await this.live(owner, battle, rev, dates)) &&
      canReadReference(dates, this.authority.now());
    if (!(await matches())) return null;
    const bytes = await this.store.read(ref.object_hash);
    if (!bytes || !(await matches())) return null;
    const data = parseMetaSnapshot(bytes, ref.object_hash);
    if (data.length !== 1 || data[0]?.speciesId !== species) return null;
    // A live battle does not authorize future statistics after clock rollback.
    // Preserve the original reference and wait for its acquisition timestamp.
    if (data[0].fetchedAt > this.authority.now()) return null;
    return bytes;
  }
  // Separate recovery never repeats the already committed M03 mutation.
  async reconcile(
    owner: string,
    battle: string,
    rev: number,
    expectedRevision: number,
    expected: Dates,
  ) {
    revision(rev);
    revision(expectedRevision);
    const row = await this.authority.read(owner, battle);
    if (!row || row.revision !== rev || rev < expectedRevision) return false;
    const replacement = {
      battleId: battle,
      objectId: "authority",
      lastManualEditAt: row.lastAcceptedEditAt,
      finishedAt: row.finishedAt,
    };
    const now = this.authority.now();
    // Already expired references cannot be resurrected, nor can an old backup
    // replace the original timestamps or extend an already finished battle.
    if (
      !canReadReference({ ...replacement, ...expected }, now) ||
      !canReadReference(replacement, now) ||
      replacement.lastManualEditAt < expected.lastManualEditAt ||
      (expected.finishedAt !== null &&
        (replacement.finishedAt !== expected.finishedAt ||
          replacement.lastManualEditAt !== expected.lastManualEditAt))
    )
      return false;
    const result = await this.db
      .prepare(
        `UPDATE battle_meta_refs SET revision=?,last_manual_edit_at=?,finished_at=?,expires_at=?
       WHERE battle_id=? AND revision=? AND last_manual_edit_at=? AND finished_at IS ?
       AND NOT EXISTS(SELECT 1 FROM battle_meta_refs WHERE battle_id=? AND
         (revision<>? OR last_manual_edit_at<>? OR finished_at IS NOT ?))`,
      )
      .bind(
        rev,
        replacement.lastManualEditAt,
        replacement.finishedAt,
        referenceExpiry(replacement),
        battle,
        expectedRevision,
        expected.lastManualEditAt,
        expected.finishedAt,
        battle,
        expectedRevision,
        expected.lastManualEditAt,
        expected.finishedAt,
      )
      .run();
    return (
      result.meta.changes > 0 &&
      (await this.live(owner, battle, rev, replacement))
    );
  }
}
