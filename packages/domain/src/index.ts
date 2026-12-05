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
export const observationSchema = object({
  ...header,
  id: uuidSchema,
  battleId: uuidSchema,
  targetPokemonId: uuidSchema,
  eventId: uuidSchema,
  type: literal("damage"),
  payload: object({ before: hpSchema, after: hpSchema }),
  context: contextSchema,
  reliability: enumValue("verified", "unverified"),
  enabled: boolean,
  expiresAt: utcSchema,
});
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
export const searchSchema = object({
  explored: integer,
  unexplored: integer,
  cutoffReason: nullable(string),
});
export const inferenceResultSchema = object({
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
export const mutationSchema = object({
  schemaVersion: literal(1),
  resourceId: uuidSchema,
  baseRevision: integer,
  mutationId: uuidSchema,
  leaseToken: uuidSchema,
  payload: union(buildSchema, revealedInfoSchema),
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
export type WorkerRequest = Infer<typeof workerRequestSchema>;
export type WorkerResponse = Infer<typeof workerResponseSchema>;
export type Mutation = Infer<typeof mutationSchema>;
export type Versions = Infer<typeof inferenceVersionsSchema>;
export const RETENTION_MS = 604800000;
export const ABANDONMENT_MS = 2592000000;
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
export function migrateBuild(input: unknown): Build {
  const legacy = object({
    schemaVersion: literal(0),
    id: uuidSchema,
    speciesId: showdownIdSchema,
    level: integer,
    stats: statsSchema,
    moves: array(showdownIdSchema),
  }).parse(input);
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
