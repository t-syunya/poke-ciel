import {
  type StatMaster,
  validatePokemon,
} from "../../../packages/battle-engine/src/stats";
import { captureParty } from "../../../packages/domain/src/collection";
import {
  collectionResourceSchema,
  individualSchema,
} from "../../../packages/domain/src/index";
import { checkTeam } from "../../../packages/master/src/catalog.mjs";
import type { SyncSession } from "../../../packages/sync/src/session.mjs";

/** Uses the authenticated session's verified, pinned catalog and resource reads.
 * This operation creates no battle and writes no registered individual. */
export async function reviewCollection(
  session: Pick<SyncSession, "loadCatalog" | "loadCollection">,
  input: unknown,
  selection: { dataVersion: string; rulesetId: string },
) {
  const resource = collectionResourceSchema.parse(input);
  if (resource.kind === "box") throw new TypeError("No build to review");
  const version =
    resource.kind === "party" ? resource.dataVersion : selection.dataVersion;
  if (!version) throw new TypeError("Choose an exact data version");
  const catalog = await session.loadCatalog(version);
  if (catalog.dataVersion !== version)
    throw new TypeError("Catalog version mismatch");
  if (resource.kind === "individual")
    return {
      status: "reviewed" as const,
      stale: catalog.status === "stale",
      legality: validatePokemon(
        catalog.master as StatMaster,
        selection.rulesetId,
        resource.build,
      ),
    };
  // The currently bundled calculation engine is m02-v2. Never label an unknown
  // engine version ready merely because the team itself is legal.
  if (resource.engineVersion !== "m02-v2")
    throw new TypeError("Engine unavailable");
  const ids = [...new Set(resource.slots.filter((id) => id !== null))];
  const individuals = await Promise.all(
    ids.map(async (id) => {
      const loaded = await session.loadCollection(id);
      const individual = individualSchema.parse(loaded.payload);
      if (
        individual.id !== id ||
        loaded.resourceId !== id ||
        loaded.revision !== individual.revision
      )
        throw new TypeError("Invalid individual reference");
      return individual;
    }),
  );
  return {
    ...captureParty(
      resource,
      individuals,
      {
        rulesetId: resource.rulesetId,
        dataVersion: version,
        engineVersion: resource.engineVersion,
      },
      (rule, builds) => checkTeam(catalog.master, rule, builds),
    ),
    stale: catalog.status === "stale",
  };
}
