import {
  ABANDONMENT_MS,
  assertTemporaryEnvelopeLive,
  inferenceResultSchema,
  type Observation,
  observationSchema,
  type RevealedInfo,
  revealedInfoSchema,
  type TemporaryEnvelope,
  temporaryEnvelopeSchema,
  uuidSchema,
} from "../../../packages/domain/src/index";
import type { TemporaryConflictComparison } from "../../../packages/sync/src/session.mjs";

// Parse payloads only: lifecycle authority is assigned by the server, never
// copied from a pasted envelope or synthesized from the device clock.
export function parseNewTemporaryPayload(
  battleId: string,
  kind: "observation" | "inference",
  text: string,
) {
  uuidSchema.parse(battleId);
  const input: unknown = JSON.parse(text);
  if (kind === "observation") {
    const value = observationSchema.parse(input);
    if (value.battleId !== battleId) throw new Error("battle changed");
    return value;
  }
  if (kind !== "inference") throw new Error("invalid payload kind");
  return inferenceResultSchema.parse(input);
}

export function parseObservationDraft(
  original: Observation,
  changes: {
    context: unknown;
    payload: unknown;
    enabled: unknown;
    reliability: unknown;
  },
) {
  return observationSchema.parse({ ...original, ...changes });
}

export function parseRevealedDraft(
  payload: RevealedInfo,
  moves: string,
  ability: string,
  itemStatus: string,
  item: string,
) {
  if (!["unknown", "none", "known"].includes(itemStatus))
    throw new Error("invalid item status");
  return revealedInfoSchema.parse({
    ...payload,
    moves: moves.split(/\s+/).filter(Boolean),
    abilityId: ability || null,
    itemId:
      itemStatus === "unknown"
        ? { kind: "unknown" }
        : itemStatus === "none"
          ? null
          : item,
  });
}

export function newRevealedInfo(pokemonId: string) {
  return revealedInfoSchema.parse({
    schemaVersion: 1,
    revision: 0,
    pokemonId,
    moves: [],
    abilityId: null,
    itemId: { kind: "unknown" },
  });
}

export type TemporaryViewState = {
  status: "hidden" | "loading" | "saving" | "ready" | "unavailable";
  envelope: TemporaryEnvelope | null;
  conflict?: TemporaryConflictComparison;
};

// This is a display capability, not an offline copy. Invalidation also revokes
// pending requests so late responses cannot reopen a hidden or replaced view.
export class TemporaryView {
  private generation = 0;
  private value: TemporaryEnvelope | null = null;
  private time = 0;
  private elapsed: number | null = null;
  private writing = false;
  private comparison: TemporaryConflictComparison | null = null;
  private battleStates = new Map<string, boolean>();

  constructor(
    private load: (battleId: string) => Promise<TemporaryEnvelope>,
    private notify: (state: TemporaryViewState) => void,
    private wall = Date.now,
    private monotonic = () => performance.now(),
    private revokeComparison = () => {},
    private reportBattleState = (_id: string, _active: boolean) => {},
  ) {}

  private reportBattle(value: TemporaryEnvelope, now: number) {
    const active =
      value.finishedAt === null &&
      now < value.lastAcceptedEditAt + ABANDONMENT_MS;
    if (this.battleStates.get(value.battleId) !== active) {
      this.battleStates.set(value.battleId, active);
      this.reportBattleState(value.battleId, active);
    }
  }

  private now() {
    const wall = this.wall();
    const elapsed = this.monotonic();
    if (
      !Number.isSafeInteger(wall) ||
      wall < 0 ||
      !Number.isFinite(elapsed) ||
      elapsed < 0 ||
      (this.elapsed !== null && elapsed < this.elapsed)
    )
      throw new Error("invalid clock");
    this.time = Math.max(
      wall,
      this.time + (this.elapsed === null ? 0 : elapsed - this.elapsed),
    );
    this.elapsed = elapsed;
    if (!Number.isSafeInteger(Math.ceil(this.time)))
      throw new Error("invalid clock");
    return Math.floor(this.time);
  }

  hide() {
    this.revokeComparison();
    this.generation++;
    this.value = null;
    this.comparison = null;
    this.notify({ status: "hidden", envelope: null });
  }

  async open(battleId: string) {
    if (this.writing) return;
    this.revokeComparison();
    const generation = ++this.generation;
    this.value = null;
    this.comparison = null;
    this.notify({ status: "loading", envelope: null });
    try {
      this.now();
      const loaded = await this.load(battleId);
      if (generation !== this.generation) return;
      const value = assertTemporaryEnvelopeLive(
        loaded,
        loaded.ownerId,
        this.now(),
      );
      if (value.battleId !== battleId) throw new Error("battle changed");
      this.value = value;
      this.reportBattle(value, this.now());
      // UI drafts must never mutate the authority used by verify/write/edit.
      this.notify({
        status: "ready",
        envelope: temporaryEnvelopeSchema.parse(value),
      });
    } catch {
      if (generation !== this.generation) return;
      this.value = null;
      this.notify({ status: "unavailable", envelope: null });
    }
  }

  async write(
    battleId: string,
    action: () => Promise<void>,
    requireLive = true,
    retainDraft = false,
  ) {
    if (this.writing) return;
    const generation = ++this.generation;
    let started = false;
    try {
      uuidSchema.parse(battleId);
      const now = this.now();
      if (requireLive) {
        if (!this.value || this.value.battleId !== battleId)
          throw new Error("no verified battle");
        assertTemporaryEnvelopeLive(this.value, this.value.ownerId, now);
        if (this.value.finishedAt !== null) throw new Error("already finished");
        if (now >= this.value.lastAcceptedEditAt + ABANDONMENT_MS)
          throw new Error("abandoned battle");
      }
      this.writing = true;
      started = true;
      if (!retainDraft) {
        this.value = null;
        this.comparison = null;
      }
      this.notify({
        status: "saving",
        envelope: this.value ? temporaryEnvelopeSchema.parse(this.value) : null,
      });
      await action();
    } catch {
      if (
        generation === this.generation &&
        retainDraft &&
        started &&
        this.value
      ) {
        this.check();
        if (this.value)
          this.notify({
            status: "ready",
            envelope: temporaryEnvelopeSchema.parse(this.value),
          });
      } else if (generation === this.generation) {
        this.revokeComparison();
        this.value = null;
        this.comparison = null;
        this.notify({ status: "unavailable", envelope: null });
      }
      return;
    } finally {
      this.writing = false;
    }
    if (generation !== this.generation) return;
    await this.open(battleId);
  }

  async compare(
    battleId: string,
    action: () => Promise<TemporaryConflictComparison | null>,
  ) {
    if (this.writing) return;
    this.revokeComparison();
    const generation = ++this.generation;
    this.value = null;
    this.comparison = null;
    this.writing = true;
    this.notify({ status: "loading", envelope: null });
    try {
      uuidSchema.parse(battleId);
      this.now();
      const comparison = structuredClone(await action());
      if (generation !== this.generation) return;
      if (comparison) {
        const now = this.now();
        const current = assertTemporaryEnvelopeLive(
          comparison.current,
          comparison.current.ownerId,
          now,
        );
        const baseline = assertTemporaryEnvelopeLive(
          comparison.baseline,
          current.ownerId,
          now,
        );
        if (current.battleId !== battleId || baseline.battleId !== battleId)
          throw new Error("battle changed");
        if (
          comparison.operation === "create" &&
          now >= baseline.lastAcceptedEditAt + ABANDONMENT_MS
        )
          throw new Error("temporary create expired");
        if (comparison.operation === "edit")
          assertTemporaryEnvelopeLive(
            { ...baseline, payload: comparison.payload },
            current.ownerId,
            now,
          );
        this.value = current;
        this.reportBattle(current, now);
        this.comparison = { ...comparison, current, baseline };
        this.notify({
          status: "ready",
          envelope: temporaryEnvelopeSchema.parse(current),
          conflict: structuredClone(this.comparison),
        });
      }
    } catch {
      if (generation === this.generation) {
        this.revokeComparison();
        this.notify({ status: "unavailable", envelope: null });
      }
      return;
    } finally {
      this.writing = false;
    }
    if (generation === this.generation && !this.comparison)
      await this.open(battleId);
  }

  async edit(
    battleId: string,
    payload: unknown,
    save: (
      payload: TemporaryEnvelope["payload"],
      expected: TemporaryEnvelope,
    ) => Promise<void>,
  ) {
    // Capture the verified envelope before the write starts. Parsing
    // also snapshots the input before save can yield to another UI event.
    const envelope = this.value;
    let value: TemporaryEnvelope;
    try {
      value = temporaryEnvelopeSchema.parse({ ...envelope, payload });
    } catch {
      // Invalid drafts must not revoke an otherwise live editor. Still check
      // its deadline: invalid input cannot extend the display capability.
      this.check();
      return;
    }
    await this.write(
      battleId,
      async () => {
        await save(value.payload, temporaryEnvelopeSchema.parse(envelope));
      },
      true,
      true,
    );
  }

  async verify() {
    if (this.writing || !this.value) return;
    const generation = this.generation;
    const previous = this.value;
    try {
      const loaded = await this.load(previous.battleId);
      if (generation !== this.generation) return;
      const value = assertTemporaryEnvelopeLive(
        loaded,
        previous.ownerId,
        this.now(),
      );
      this.check();
      // Keep the editor only while the exact authority it was based on holds.
      if (JSON.stringify(value) !== JSON.stringify(previous)) this.hide();
    } catch {
      if (generation === this.generation) this.hide();
    }
  }

  check() {
    if (!this.value) return;
    try {
      const now = this.now();
      this.reportBattle(this.value, now);
      assertTemporaryEnvelopeLive(this.value, this.value.ownerId, now);
      if (this.comparison) {
        if (
          this.comparison.operation === "create" &&
          this.now() >=
            this.comparison.baseline.lastAcceptedEditAt + ABANDONMENT_MS
        )
          throw new Error("temporary create expired");
        assertTemporaryEnvelopeLive(
          this.comparison.baseline,
          this.value.ownerId,
          this.now(),
        );
        if (this.comparison.operation === "edit")
          assertTemporaryEnvelopeLive(
            { ...this.comparison.baseline, payload: this.comparison.payload },
            this.value.ownerId,
            this.now(),
          );
      }
    } catch {
      this.hide();
    }
  }
}
