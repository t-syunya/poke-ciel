import { battleSchema } from "./battle.ts";
import { unpackInference } from "./inference-cache.ts";

export type Schema<T> = { parse(input: unknown): T };
export type Infer<S> = S extends Schema<infer T> ? T : never;
const fail = (): never => {
  throw new TypeError("Invalid domain input");
};
const schema = <T>(parse: (input: unknown) => T): Schema<T> => ({ parse });
const string = schema((x) =>
  typeof x === "string" && x.length > 0 ? x : fail(),
);
const boolean = schema((x) => (typeof x === "boolean" ? x : fail()));
const number = schema((x) =>
  typeof x === "number" && Number.isFinite(x) ? x : fail(),
);
const integer = schema((x) => {
  const n = number.parse(x);
  return Number.isSafeInteger(n) && n >= 0 ? n : fail();
});
export const probabilitySchema = schema((x) => {
  const n = number.parse(x);
  return n >= 0 && n <= 1 ? n : fail();
});
export const uuidSchema = schema((x) => {
  const s = string.parse(x);
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
    s,
  )
    ? (s as string & { readonly __domainId: "uuid" })
    : fail();
});
export const showdownIdSchema = schema((x) => {
  const s = string.parse(x);
  return /^[a-z0-9]+$/.test(s)
    ? (s as string & { readonly __domainId: "showdown" })
    : fail();
});
export const utcSchema = schema((x) => {
  const s = string.parse(x);
  const ms = Date.parse(s);
  return Number.isFinite(ms) && new Date(ms).toISOString() === s ? s : fail();
});
const literal = <const T extends string | number | null>(value: T) =>
  schema((x) => (x === value ? value : fail()));
const array = <T>(s: Schema<T>) =>
  schema((x): T[] =>
    Array.isArray(x) ? Array.from(x, (v) => s.parse(v)) : fail(),
  );
const nullable = <T>(s: Schema<T>) =>
  schema((x) => (x === null ? null : s.parse(x)));
const object = <S extends Record<string, Schema<unknown>>>(shape: S) => {
  // A schema's shape is fixed. Reuse its entries across Worker round trips.
  const entries = Object.entries(shape);
  return schema((x): { [K in keyof S]: Infer<S[K]> } => {
    if (!x || typeof x !== "object" || Array.isArray(x)) return fail();
    const record = x as Record<string, unknown>;
    if (Object.keys(record).some((k) => !Object.hasOwn(shape, k)))
      return fail();
    const result: Record<string, unknown> = {};
    for (const [k, s] of entries) {
      if (!Object.hasOwn(record, k)) return fail();
      result[k] = s.parse(record[k]);
    }
    return result as { [K in keyof S]: Infer<S[K]> };
  });
};
const union = <T extends readonly Schema<unknown>[]>(...schemas: T) =>
  schema((x): Infer<T[number]> => {
    for (const s of schemas) {
      try {
        return s.parse(x) as Infer<T[number]>;
      } catch {
        /* try next variant */
      }
    }
    return fail();
  });
const enumValue = <const T extends readonly string[]>(...values: T) =>
  schema((x): T[number] =>
    typeof x === "string" && values.includes(x) ? x : fail(),
  );
const nonempty = <T>(s: Schema<T>) =>
  schema((x) => {
    const values = array(s).parse(x);
    return values.length ? values : fail();
  });
export const versionsSchema = object({
  rulesetId: string,
  dataVersion: string,
  engineVersion: string,
});
export const inferenceVersionsSchema = object({
  rulesetId: string,
  dataVersion: string,
  engineVersion: string,
  inferenceVersion: string,
  metaVersion: nullable(string),
});
const header = { schemaVersion: literal(1), revision: integer };
const statsSchema = object({
  hp: integer,
  atk: integer,
  def: integer,
  spa: integer,
  spd: integer,
  spe: integer,
});
const pointSchema = schema((x) => {
  const n = integer.parse(x);
  return n <= 32 ? n : fail();
});
const statPointsSchema = object({
  hp: pointSchema,
  atk: pointSchema,
  def: pointSchema,
  spa: pointSchema,
  spd: pointSchema,
  spe: pointSchema,
});
export const buildSchema = object({
  ...header,
  id: uuidSchema,
  speciesId: showdownIdSchema,
  level: schema((x) => {
    const n = integer.parse(x);
    return n >= 1 && n <= 100 ? n : fail();
  }),
  stats: statsSchema,
  natureId: nullable(showdownIdSchema),
  statPoints: nullable(statPointsSchema),
  abilityId: nullable(showdownIdSchema),
  itemId: nullable(showdownIdSchema),
  moves: array(showdownIdSchema),
});
// null means no item; the tagged variant means unobserved.
export const observedItemSchema = union(
  nullable(showdownIdSchema),
  object({ kind: literal("unknown") }),
);
export const revealedInfoSchema = object({
  ...header,
  pokemonId: uuidSchema,
  moves: array(showdownIdSchema),
  abilityId: nullable(showdownIdSchema),
  itemId: observedItemSchema,
});
// null means unobserved and must not constrain integer HP candidates.
const hpBase = { full: nullable(boolean), fainted: nullable(boolean) };
export const hpSchema = union(
  object({ kind: literal("exact"), value: integer, ...hpBase }),
  object({
    kind: literal("rounded-percent"),
    value: schema((x) => {
      const n = integer.parse(x);
      return n <= 100 ? n : fail();
    }),
    ...hpBase,
  }),
  object({ kind: literal("lower-bound"), value: integer, ...hpBase }),
  schema((x) => {
    const hp = object({
      kind: literal("approximate"),
      min: integer,
      max: integer,
      ...hpBase,
    }).parse(x);
    return hp.min <= hp.max ? hp : fail();
  }),
);
const rankSchema = nullable(
  schema((x) => {
    const n = number.parse(x);
    return Number.isInteger(n) && n >= -6 && n <= 6 ? n : fail();
  }),
);
const ranksSchema = object({
  atk: rankSchema,
  def: rankSchema,
  spa: rankSchema,
  spd: rankSchema,
  spe: rankSchema,
  accuracy: rankSchema,
  evasion: rankSchema,
});
const screensSchema = object({
  reflect: nullable(boolean),
  lightScreen: nullable(boolean),
  auroraVeil: nullable(boolean),
});
export const pokemonStateSchema = object({
  currentHp: nullable(hpSchema),
  ranks: ranksSchema,
  status: nullable(
    enumValue("healthy", "brn", "par", "slp", "psn", "tox", "frz"),
  ),
  abilityId: nullable(showdownIdSchema),
  itemId: observedItemSchema,
});
export const contextSchema = object({
  versions: versionsSchema,
  attacker: buildSchema,
  defender: buildSchema,
  attackerState: pokemonStateSchema,
  defenderState: pokemonStateSchema,
  moveId: showdownIdSchema,
  weather: nullable(showdownIdSchema),
  terrain: nullable(showdownIdSchema),
  attackerScreens: screensSchema,
  defenderScreens: screensSchema,
  critical: union(boolean, literal("unknown")),
});
const observationFields = {
  ...header,
  id: uuidSchema,
  battleId: uuidSchema,
  targetPokemonId: uuidSchema,
  eventId: uuidSchema,
};
const observationTail = {
  context: contextSchema,
  reliability: enumValue("verified", "unverified"),
  enabled: boolean,
  expiresAt: utcSchema,
};
const damageObservationSchema = object({
  ...observationFields,
  type: literal("damage"),
  payload: object({ before: hpSchema, after: hpSchema }),
  ...observationTail,
});
const speedObservationSchema = object({
  ...observationFields,
  type: literal("speed"),
  payload: literal(null),
  ...observationTail,
});
/** Action order shares its observation event and retention deadline. Old records
 * stay unchanged when this optional evidence is absent. */
export const actionOrderSchema = object({
  order: enumValue("before", "after"),
  samePriority: nullable(boolean),
  trickRoom: nullable(boolean),
  attackerTailwind: nullable(boolean),
  defenderTailwind: nullable(boolean),
});
export const observationSchema = schema(
  (
    input,
  ): (
    | Infer<typeof damageObservationSchema>
    | Infer<typeof speedObservationSchema>
  ) & {
    actionOrder?: Infer<typeof actionOrderSchema> | null;
    savedInference?: {
      source: string;
      revealedInfo: Infer<typeof revealedInfoSchema>;
      result: Infer<typeof inferenceResultSchema> | string;
    };
  } => {
    if (!input || typeof input !== "object" || Array.isArray(input))
      return fail();
    const { actionOrder, savedInference, ...damage } = input as Record<
      string,
      unknown
    >;
    const value = union(damageObservationSchema, speedObservationSchema).parse(
      damage,
    );
    // Independent speed evidence has no HP payload and needs an explicit order.
    if (value.type === "speed" && actionOrder == null) return fail();
    const observation = Object.hasOwn(input, "actionOrder")
      ? {
          ...value,
          actionOrder: nullable(actionOrderSchema).parse(actionOrder),
        }
      : value;
    if (!Object.hasOwn(input, "savedInference")) return observation;
    const saved = object({
      source: string,
      revealedInfo: revealedInfoSchema,
      result: union(string, inferenceResultSchema),
    }).parse(savedInference);
    const result = savedInferenceResult(saved);
    if (
      saved.source !== JSON.stringify(observation) ||
      saved.revealedInfo.pokemonId !== value.targetPokemonId ||
      result.targetPokemonId !== value.targetPokemonId ||
      result.observationIds.length !== 1 ||
      result.observationIds[0] !== value.id ||
      result.expiresAt !== value.expiresAt ||
      Date.parse(result.calculatedAt) >= Date.parse(result.expiresAt) ||
      Object.entries(value.context.versions).some(
        ([key, version]) =>
          result.versions[key as keyof typeof result.versions] !== version,
      )
    )
      return fail();
    return { ...observation, savedInference: saved };
  },
);
const outcomeSchema = object({
  damage: integer,
  probability: probabilitySchema,
});
export const distributionSchema = schema((x) => {
  const d = object({
    condition: enumValue("unconditional", "on-hit", "on-critical-hit"),
    outcomes: nonempty(outcomeSchema),
  }).parse(x);
  return Math.abs(d.outcomes.reduce((sum, v) => sum + v.probability, 0) - 1) <=
    1e-9
    ? d
    : fail();
});
export const calculationResultSchema = union(
  object({
    status: literal("success"),
    versions: versionsSchema,
    verified: boolean,
    distribution: distributionSchema,
  }),
  object({
    status: literal("partial"),
    versions: versionsSchema,
    verified: boolean,
    distribution: distributionSchema,
    assumptions: nonempty(string),
    warnings: nonempty(string),
  }),
  object({
    status: literal("unsupported"),
    versions: versionsSchema,
    reason: string,
  }),
);
export const generationScopeSchema = object({
  kind: union(literal("finite-profiles"), literal("saved-build")),
  visited: integer,
  candidates: integer,
  complete: boolean,
});
const baseSearchSchema = object({
  explored: integer,
  unexplored: integer,
  cutoffReason: nullable(string),
});
export const searchSchema = schema(
  (
    input,
  ): Infer<typeof baseSearchSchema> & {
    generation?: Infer<typeof generationScopeSchema>;
  } => {
    if (!input || typeof input !== "object" || Array.isArray(input))
      return fail();
    const { generation, ...base } = input as Record<string, unknown>;
    const result = baseSearchSchema.parse(base);
    return Object.hasOwn(input, "generation")
      ? { ...result, generation: generationScopeSchema.parse(generation) }
      : result;
  },
);
const baseInferenceResultSchema = object({
  ...header,
  targetPokemonId: uuidSchema,
  candidates: array(
    object({ build: buildSchema, weight: probabilitySchema, listed: boolean }),
  ),
  weightMeaning: literal("approximate"),
  contradictions: array(string),
  observationIds: array(uuidSchema),
  observationHash: string,
  search: searchSchema,
  versions: inferenceVersionsSchema,
  calculatedAt: utcSchema,
  expiresAt: utcSchema,
});
/** Optional diagnostics preserve legacy v1 records. */
export const inferenceEvidenceSchema = object({
  candidateId: string,
  observationId: nullable(uuidSchema),
  eventId: string,
  likelihood: nullable(probabilitySchema),
  applied: boolean,
  reason: string,
});
const equivalenceGroupSchema = object({
  candidateIds: array(string),
  weight: probabilitySchema,
  scope: literal("evaluated-contexts"),
});
export const inferenceResultSchema = schema(
  (
    input,
  ): Infer<typeof baseInferenceResultSchema> & {
    evidence?: Infer<typeof inferenceEvidenceSchema>[];
    equivalenceGroups?: Infer<typeof equivalenceGroupSchema>[];
  } => {
    if (!input || typeof input !== "object" || Array.isArray(input))
      return fail();
    const { evidence, equivalenceGroups, ...base } = input as Record<
      string,
      unknown
    >;
    const result = baseInferenceResultSchema.parse(base);
    const diagnostics: {
      evidence?: Infer<typeof inferenceEvidenceSchema>[];
      equivalenceGroups?: Infer<typeof equivalenceGroupSchema>[];
    } = {};
    if (Object.hasOwn(input, "evidence"))
      diagnostics.evidence = array(inferenceEvidenceSchema).parse(evidence);
    if (Object.hasOwn(input, "equivalenceGroups")) {
      const groups = array(equivalenceGroupSchema).parse(equivalenceGroups);
      const weights = new Map<string, number>(
        result.candidates.map((c) => [c.build.id, c.weight]),
      );
      const seen = new Set<string>();
      if (weights.size !== result.candidates.length) return fail();
      for (const group of groups) {
        if (!group.candidateIds.length) return fail();
        let sum = 0;
        for (const id of group.candidateIds) {
          const weight = weights.get(id);
          if (weight === undefined || seen.has(id)) return fail();
          seen.add(id);
          sum += weight;
        }
        if (Math.abs(sum - group.weight) > 1e-12) return fail();
      }
      if (seen.size !== weights.size) return fail();
      diagnostics.equivalenceGroups = groups;
    }
    return { ...result, ...diagnostics };
  },
);
const workerHeader = {
  protocolVersion: literal(1),
  requestId: uuidSchema,
  revision: integer,
  versions: inferenceVersionsSchema,
};
const workerRequestVariants = union(
  object({
    ...workerHeader,
    kind: literal("calculate"),
    payload: contextSchema,
  }),
  object({
    ...workerHeader,
    kind: literal("infer"),
    payload: object({
      targetPokemonId: uuidSchema,
      speciesId: showdownIdSchema,
      revealedInfo: revealedInfoSchema,
      observations: array(observationSchema),
    }),
  }),
  object({
    ...workerHeader,
    kind: literal("cancel"),
    payload: object({ targetRequestId: uuidSchema }),
  }),
);
export const workerRequestSchema = schema((input) => {
  const request = workerRequestVariants.parse(input);
  if (request.kind === "calculate") {
    const versions = request.payload.versions;
    if (
      !Object.keys(versions).every(
        (key) =>
          versions[key as keyof typeof versions] ===
          request.versions[key as keyof typeof versions],
      )
    )
      return fail();
  }
  if (request.kind === "infer") {
    const { targetPokemonId, revealedInfo, observations } = request.payload;
    if (
      revealedInfo.pokemonId !== targetPokemonId ||
      observations.some((o) => o.targetPokemonId !== targetPokemonId)
    )
      return fail();
  }
  return request;
});
const workerResponseVariants = union(
  object({
    ...workerHeader,
    kind: literal("result"),
    payload: union(calculationResultSchema, inferenceResultSchema),
  }),
  object({ ...workerHeader, kind: literal("progress"), payload: searchSchema }),
  object({
    ...workerHeader,
    kind: literal("error"),
    payload: object({ code: string, retryable: boolean }),
  }),
  object({
    ...workerHeader,
    kind: literal("cancelled"),
    payload: object({ targetRequestId: uuidSchema }),
  }),
);
export const workerResponseSchema = schema((input) => {
  const response = workerResponseVariants.parse(input);
  if (response.kind === "result") {
    const versions = response.payload.versions;
    if (
      !Object.keys(versions).every(
        (key) =>
          versions[key as keyof typeof versions] ===
          response.versions[key as keyof typeof versions],
      )
    )
      return fail();
  }
  return response;
});
// Long-lived collection resources wrap calculation builds rather than adding
// management fields to the immutable calculation contract.
const resourceHeader = { ...header, id: uuidSchema };
const resourceName = schema((x) => {
  const s = string.parse(x);
  return s.trim().length > 0 && s.length <= 100 ? s : fail();
});
export const individualSchema = schema((input) => {
  const value = object({
    ...resourceHeader,
    kind: literal("individual"),
    build: buildSchema,
    memo: schema((x) =>
      typeof x === "string" && x.length <= 2000 ? x : fail(),
    ),
    boxId: nullable(uuidSchema),
  }).parse(input);
  return value.build.id === value.id &&
    value.build.revision === value.revision &&
    value.build.moves.length <= 4 &&
    new Set(value.build.moves).size === value.build.moves.length
    ? value
    : fail();
});
export const boxSchema = object({
  ...resourceHeader,
  kind: literal("box"),
  name: resourceName,
});
export const partySchema = object({
  ...resourceHeader,
  kind: literal("party"),
  name: resourceName,
  rulesetId: string,
  dataVersion: string,
  engineVersion: string,
  slots: schema((x) => {
    const slots = array(nullable(uuidSchema)).parse(x);
    return slots.length === 6 ? slots : fail();
  }),
});
export const collectionResourceSchema = union(
  individualSchema,
  boxSchema,
  partySchema,
);
// Resolve at parse time: battle operations also reuse collection contracts.
const battleResourceSchema: typeof battleSchema = {
  parse: (input) => battleSchema.parse(input),
};
export const managedResourceSchema = union(
  collectionResourceSchema,
  battleResourceSchema,
);
export const longTermResourceSchema = union(
  buildSchema,
  collectionResourceSchema,
  battleResourceSchema,
);
export type Individual = Infer<typeof individualSchema>;
export type Box = Infer<typeof boxSchema>;
export type Party = Infer<typeof partySchema>;
export type CollectionResource = Infer<typeof collectionResourceSchema>;

export const mutationSchema = object({
  schemaVersion: literal(1),
  resourceId: uuidSchema,
  baseRevision: integer,
  mutationId: uuidSchema,
  leaseToken: uuidSchema,
  payload: union(
    buildSchema,
    revealedInfoSchema,
    collectionResourceSchema,
    battleResourceSchema,
  ),
});
export const errorSchema = object({
  code: string,
  requestId: uuidSchema,
  retryable: boolean,
});
export type UUID = Infer<typeof uuidSchema>;
export type ShowdownId = Infer<typeof showdownIdSchema>;
export type RevealedInfo = Infer<typeof revealedInfoSchema>;
export type Context = Infer<typeof contextSchema>;
export type Build = Infer<typeof buildSchema>;
export type Observation = Infer<typeof observationSchema>;
export type CalculationResult = Infer<typeof calculationResultSchema>;
export type InferenceResult = Infer<typeof inferenceResultSchema>;
export function savedInferenceResult(saved: {
  result: unknown;
}): InferenceResult {
  return inferenceResultSchema.parse(
    typeof saved.result === "string"
      ? unpackInference(saved.result)
      : saved.result,
  );
}
export type WorkerRequest = Infer<typeof workerRequestSchema>;
export type WorkerResponse = Infer<typeof workerResponseSchema>;
export type Mutation = Infer<typeof mutationSchema>;
export type Versions = Infer<typeof inferenceVersionsSchema>;
export const RETENTION_MS = 604800000;
export const ABANDONMENT_MS = 2592000000;
// Lifecycle metadata is assigned by the server. Parsing a client envelope is
// validation, never proof that its owner, revision or timestamps are current.
const temporaryEnvelopeShape = {
  schemaVersion: literal(1),
  battleId: uuidSchema,
  ownerId: string,
  revision: integer,
  lastAcceptedEditAt: integer,
  finishedAt: nullable(integer),
  deletedAt: nullable(integer),
};
export const temporaryEnvelopeSchema = schema((input) => {
  const value = object({
    ...temporaryEnvelopeShape,
    payload: nullable(
      union(revealedInfoSchema, observationSchema, inferenceResultSchema),
    ),
  }).parse(input);
  const abandonedAt = value.lastAcceptedEditAt + ABANDONMENT_MS;
  const finish = value.finishedAt ?? abandonedAt;
  const expiry = finish + RETENTION_MS;
  if (
    !Number.isSafeInteger(abandonedAt + RETENTION_MS) ||
    !Number.isSafeInteger(expiry) ||
    finish < value.lastAcceptedEditAt ||
    finish > abandonedAt ||
    (value.deletedAt === null
      ? value.payload === null
      : value.payload !== null || value.deletedAt < value.lastAcceptedEditAt)
  )
    return fail();
  if (value.payload !== null) {
    if (
      "battleId" in value.payload &&
      value.payload.battleId !== value.battleId
    )
      return fail();
    // Nested observations/results cannot claim a lifetime beyond the envelope.
    if (
      "expiresAt" in value.payload &&
      Date.parse(value.payload.expiresAt) > expiry
    )
      return fail();
  }
  return value;
});
export type TemporaryEnvelope = Infer<typeof temporaryEnvelopeSchema>;

export function assertTemporaryEnvelopeLive(
  input: unknown,
  ownerId: string,
  now: number,
): TemporaryEnvelope {
  const value = temporaryEnvelopeSchema.parse(input);
  const finish = value.finishedAt ?? value.lastAcceptedEditAt + ABANDONMENT_MS;
  if (
    !Number.isSafeInteger(now) ||
    now < 0 ||
    value.ownerId !== string.parse(ownerId) ||
    value.deletedAt !== null ||
    value.lastAcceptedEditAt > now ||
    (value.finishedAt !== null && value.finishedAt > now) ||
    now >= finish + RETENTION_MS ||
    (value.payload !== null &&
      "expiresAt" in value.payload &&
      now >= Date.parse(value.payload.expiresAt))
  )
    return fail();
  return value;
}
export function expiresAt(finishedAt: unknown): string {
  return new Date(
    Date.parse(utcSchema.parse(finishedAt)) + RETENTION_MS,
  ).toISOString();
}
export function assertLive(expiry: unknown, now: number): void {
  if (!Number.isFinite(now) || now >= Date.parse(utcSchema.parse(expiry)))
    fail();
}
export function acceptsResponse(
  current: Pick<WorkerRequest, "requestId" | "revision" | "versions">,
  input: unknown,
): boolean {
  const response = workerResponseSchema.parse(input);
  return (
    current.requestId === response.requestId &&
    current.revision === response.revision &&
    Object.keys(current.versions).every(
      (key) =>
        current.versions[key as keyof Versions] ===
        response.versions[key as keyof Versions],
    )
  );
}
export function canExclude(result: CalculationResult): boolean {
  return result.status === "success" && result.verified;
}
const legacyBuildSchema = object({
  schemaVersion: literal(0),
  id: uuidSchema,
  speciesId: showdownIdSchema,
  level: integer,
  stats: statsSchema,
  moves: array(showdownIdSchema),
});
export function migrateBuild(input: unknown): Build {
  const legacy = legacyBuildSchema.parse(input);
  return buildSchema.parse({
    ...legacy,
    schemaVersion: 1,
    revision: 0,
    natureId: null,
    statPoints: null,
    abilityId: null,
    itemId: null,
  });
}

// A legacy payload has no revision. Only the explicit mutation envelope can
// supply it. Preserve the wire request for idempotency; migration is a separate
// projection used after validation, never a rewrite under an existing key.
const legacyBuildMutationSchema = schema((input) => {
  const wire = object({
    schemaVersion: literal(1),
    resourceId: uuidSchema,
    baseRevision: integer,
    mutationId: uuidSchema,
    leaseToken: uuidSchema,
    payload: legacyBuildSchema,
  }).parse(input);
  const payload = migrateBuild(wire.payload);
  if (
    payload.id !== wire.resourceId ||
    wire.baseRevision === Number.MAX_SAFE_INTEGER
  )
    return fail();
  return wire;
});
export const compatibleMutationSchema = union(
  mutationSchema,
  legacyBuildMutationSchema,
);
