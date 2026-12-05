import { versionsSchema } from "../../domain/src/index";
import type { bindPinnedEngine as bindV1Engine } from "../versions/v1/battle-engine/src/pinned-engine";
import type { DamageMaster } from "./damage";
import type { bindPinnedEngine } from "./pinned-engine";

type Versions = ReturnType<typeof versionsSchema.parse>;
type Factory = (
  master: DamageMaster,
  inputVersions: unknown,
) => ReturnType<typeof bindPinnedEngine> | ReturnType<typeof bindV1Engine>;
type Registration = {
  versions: Versions;
  sha256: string;
  masterJson: string;
  create: Factory;
};

/** Internal, host-owned registry. Factories are statically imported code, never URLs.
 * The decoder must apply M01 master validation; a digest alone is not validation.
 * Each full version tuple has exactly one immutable master digest and factory.
 */
export function createEngineRegistry(
  registrations: readonly Registration[],
  decodeValidatedMaster: (json: string) => DamageMaster,
) {
  const key = (versions: Versions) =>
    JSON.stringify([
      versions.engineVersion,
      versions.dataVersion,
      versions.rulesetId,
    ]);
  const entries = new Map<string, Registration>();
  for (const registration of registrations) {
    const versions = versionsSchema.parse(registration.versions);
    if (!/^[a-f0-9]{64}$/.test(registration.sha256))
      throw new RangeError("Invalid master SHA-256");
    if (
      typeof registration.masterJson !== "string" ||
      typeof registration.create !== "function"
    )
      throw new TypeError("Invalid local engine registration");
    const id = key(versions);
    if (entries.has(id)) throw new RangeError("Duplicate engine version tuple");
    entries.set(id, { ...registration, versions });
  }
  return Object.freeze({
    async select(input: unknown): Promise<ReturnType<Factory>> {
      const versions = versionsSchema.parse(input);
      const entry = entries.get(key(versions));
      if (!entry) throw new RangeError("Exact engine version unavailable");
      const bytes = new TextEncoder().encode(entry.masterJson);
      const digest = await crypto.subtle.digest("SHA-256", bytes);
      const hex = Array.from(new Uint8Array(digest), (byte) =>
        byte.toString(16).padStart(2, "0"),
      ).join("");
      if (hex !== entry.sha256) throw new RangeError("Master hash mismatch");
      const master = decodeValidatedMaster(entry.masterJson);
      if (master.dataVersion !== versions.dataVersion)
        throw new RangeError("Master version mismatch");
      if (!master.rulesets.some((rule) => rule.id === versions.rulesetId))
        throw new RangeError("Ruleset unavailable in pinned master");
      const engine = entry.create(structuredClone(master), { ...versions });
      // A misregistered factory must not silently substitute another version.
      // Keep the requested tuple independent of the factory's mutable argument.
      if (key(versionsSchema.parse(engine.versions)) !== key(versions))
        throw new RangeError("Factory engine version mismatch");
      return engine;
    },
  });
}
