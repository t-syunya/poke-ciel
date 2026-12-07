import {
  type Build,
  type CollectionResource,
  collectionResourceSchema,
  type Individual,
  individualSchema,
  type Party,
  partySchema,
  uuidSchema,
  versionsSchema,
} from "./index.ts";

/** All returned values are detached drafts. Editing them cannot mutate a
 * registered individual or a previously captured battle-start snapshot. */
export function duplicateIndividual(input: unknown, newId: string): Individual {
  const source = individualSchema.parse(input);
  const id = uuidSchema.parse(newId);
  if (id.toLowerCase() === source.id.toLowerCase())
    throw new TypeError("A duplicate needs a new identity");
  return individualSchema.parse({
    ...source,
    id,
    revision: 0,
    build: { ...source.build, id, revision: 0 },
  });
}

export function moveIndividual(input: unknown, boxId: string | null) {
  return individualSchema.parse({ ...individualSchema.parse(input), boxId });
}

export function reorderParty(input: unknown, from: number, to: number): Party {
  const party = partySchema.parse(input);
  if (![from, to].every((n) => Number.isInteger(n) && n >= 0 && n < 6))
    throw new RangeError("Invalid party slot");
  const [slot] = party.slots.splice(from, 1);
  party.slots.splice(to, 0, slot ?? null);
  return party;
}

export function resolveParty(input: unknown, resources: readonly unknown[]) {
  const party = partySchema.parse(input);
  const individuals = new Map<string, Individual>();
  for (const raw of resources) {
    const value = collectionResourceSchema.parse(raw);
    if (value.kind === "individual") {
      if (individuals.has(value.id)) throw new TypeError("Duplicate identity");
      individuals.set(value.id, value);
    }
  }
  const slots = party.slots.map((id) => {
    if (id === null) return null;
    const value = individuals.get(id);
    if (!value) throw new TypeError("Missing individual");
    return value;
  });
  return { party, slots };
}

export function duplicateParty(
  input: unknown,
  resources: readonly unknown[],
  newId: string,
  copyIndividuals: boolean,
  nextIndividualId: () => string,
): { party: Party; individuals: Individual[] } {
  const resolved = resolveParty(input, resources);
  const id = uuidSchema.parse(newId);
  if (id.toLowerCase() === resolved.party.id.toLowerCase())
    throw new TypeError("A duplicate needs a new identity");
  const used = new Set(
    resources.map((raw) =>
      collectionResourceSchema.parse(raw).id.toLowerCase(),
    ),
  );
  if (used.has(id.toLowerCase())) throw new TypeError("Identity collision");
  used.add(id.toLowerCase());
  const copies = new Map<string, Individual>();
  const slots = resolved.slots.map((individual) => {
    if (individual === null) return null;
    if (!copyIndividuals) return individual.id;
    let copy = copies.get(individual.id);
    if (!copy) {
      copy = duplicateIndividual(individual, nextIndividualId());
      if (used.has(copy.id.toLowerCase()))
        throw new TypeError("Identity collision");
      used.add(copy.id.toLowerCase());
      copies.set(individual.id, copy);
    }
    return copy.id;
  });
  return {
    party: partySchema.parse({ ...resolved.party, id, revision: 0, slots }),
    individuals: [...copies.values()],
  };
}

type Legality = { status: string; reasons: string[] };
/** The caller supplies M01's checkTeam pinned to the same data version.
 * Unknown/illegal results never produce a start snapshot. Empty editing slots
 * are retained, while the ruleset decides the required number of members. */
export function captureParty(
  input: unknown,
  resources: readonly CollectionResource[],
  inputVersions: unknown,
  checkTeam: (rulesetId: string, builds: Build[]) => Legality,
) {
  const { party, slots } = resolveParty(input, resources);
  const versions = versionsSchema.parse(inputVersions);
  if (
    party.rulesetId !== versions.rulesetId ||
    party.dataVersion !== versions.dataVersion ||
    party.engineVersion !== versions.engineVersion
  )
    throw new TypeError("Party version mismatch");
  const builds = slots.flatMap((value) => (value ? [value.build] : []));
  const legality = checkTeam(party.rulesetId, structuredClone(builds));
  if (legality.status !== "legal")
    return { status: "rejected" as const, legality };
  return {
    status: "ready" as const,
    snapshot: structuredClone({
      partyId: party.id,
      partyRevision: party.revision,
      versions,
      slots: slots.map((value) => value?.build ?? null),
    }),
  };
}
