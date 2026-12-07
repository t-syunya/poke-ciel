import {
  type Build,
  buildSchema,
  type CalculationResult,
  type Context,
  calculationResultSchema,
  inferenceResultSchema,
  type Observation,
  type WorkerRequest,
  workerRequestSchema,
} from "../../domain/src/index.ts";
import { groupEquivalentCandidates } from "./equivalence.ts";
import { damageLikelihood, type Rounding } from "./hp.ts";

export type Candidate = {
  build: Build;
  /** null is unlisted, not zero probability. Marginal usage is approximate. */
  usage: number | null;
  stage: "common" | "rare" | "unlisted";
};
export type Evidence = {
  candidateId: string;
  observationId: string | null;
  eventId: string;
  likelihood: number | null;
  applied: boolean;
  reason: string;
};
export type SpeedConstraint = {
  eventId: string;
  candidateSpeed: (build: Build) => number | null;
  opponentSpeed: number | null;
  order: "before" | "after";
  samePriority: boolean;
  trickRoom: boolean | null;
  verified: boolean;
};
export type SearchOptions = {
  now: number;
  /** Must come from the live temporary envelope, not a pasted observation. */
  expiresAt: number;
  rounding: Rounding;
  roundingVerified: boolean;
  maxVisits?: number;
  chunkSize?: number;
  signal?: AbortSignal;
  yieldTask?: () => Promise<void>;
  progress?: (explored: number, unexplored: number) => void;
  speed?: readonly SpeedConstraint[];
  /** False when a bounded generator has not finished supplying its pool. */
  poolComplete?: boolean;
};
type InferRequest = Extract<WorkerRequest, { kind: "infer" }>;
type Calculator = (context: Context) => CalculationResult;

function matchingVersions(a: object, b: object) {
  return Object.entries(a).every(
    ([key, value]) => value === (b as Record<string, unknown>)[key],
  );
}

/** The caller supplies an explicitly bounded legal pool. Completion refers to
 * this pool only, never to all legal builds or all four-move combinations.
 */
export async function infer(
  input: InferRequest,
  pool: readonly Candidate[],
  calculate: Calculator,
  options: SearchOptions,
) {
  const request = workerRequestSchema.parse(input);
  if (request.kind !== "infer")
    throw new TypeError("Inference request required");
  const { revealedInfo, targetPokemonId, observations, speciesId } =
    request.payload;
  const { now, expiresAt, rounding, roundingVerified } = options;
  const maxVisits = options.maxVisits ?? pool.length;
  const chunkSize = options.chunkSize ?? 32;
  if (
    !Number.isSafeInteger(now) ||
    !Number.isSafeInteger(expiresAt) ||
    now < 0 ||
    expiresAt <= now ||
    !Number.isSafeInteger(maxVisits) ||
    maxVisits < 0 ||
    !Number.isSafeInteger(chunkSize) ||
    chunkSize < 1
  )
    throw new RangeError("Invalid search bounds or expired authority");
  const ids = new Set<string>();
  const candidates = pool.map((candidate) => {
    const build = buildSchema.parse(candidate.build);
    if (
      ids.has(build.id) ||
      build.speciesId !== speciesId ||
      build.stats.hp < 1 ||
      build.stats.hp > 10000 ||
      !["common", "rare", "unlisted"].includes(candidate.stage) ||
      (candidate.usage !== null &&
        (!Number.isFinite(candidate.usage) ||
          candidate.usage < 0 ||
          candidate.usage > 1))
    )
      throw new TypeError("Invalid candidate pool");
    ids.add(build.id);
    return { ...candidate, build };
  });
  const stages = { common: 0, rare: 1, unlisted: 2 };
  candidates.sort((a, b) => stages[a.stage] - stages[b.stage]);
  const observationIds = new Set<string>();
  const live = observations
    .filter((observation) => {
      if (observationIds.has(observation.id))
        throw new TypeError("Duplicate observation ID");
      observationIds.add(observation.id);
      return observation.enabled && Date.parse(observation.expiresAt) > now;
    })
    .sort((a, b) => a.id.localeCompare(b.id));
  if (new Set(live.map((o) => o.battleId)).size > 1)
    throw new TypeError("Mixed battle observations");
  const evidence: Evidence[] = [];
  const verifiedCalculations = new Map<string, string[]>();
  const survivors: { build: Build; logWeight: number; listed: boolean }[] = [];
  let explored = 0;
  let cutoffReason: string | null =
    options.poolComplete === false ? "generation-visit-limit" : null;
  for (const candidate of candidates) {
    if (options.signal?.aborted) {
      cutoffReason = "cancelled";
      break;
    }
    if (explored >= maxVisits) {
      cutoffReason = "visit-limit";
      break;
    }
    explored++;
    const build = candidate.build;
    const factsMatch =
      revealedInfo.moves.every((move) => build.moves.includes(move)) &&
      (revealedInfo.abilityId === null ||
        revealedInfo.abilityId === build.abilityId) &&
      (typeof revealedInfo.itemId === "object" && revealedInfo.itemId !== null
        ? true
        : revealedInfo.itemId === build.itemId);
    if (factsMatch) {
      let logWeight = Math.log(Math.max(candidate.usage ?? 0.001, 0.001));
      let possible = true;
      const events = new Set<string>();
      for (const observation of live) {
        const checked = evaluate(
          candidate.build,
          observation,
          request,
          calculate,
          rounding,
          roundingVerified,
          (signature) => {
            const signatures = verifiedCalculations.get(build.id) ?? [];
            signatures.push(signature);
            verifiedCalculations.set(build.id, signatures);
          },
        );
        // One representative per correlated event; ignored/unverified rows do
        // not consume the event, so a later verified row may still constrain.
        const duplicate = checked.applied && events.has(observation.eventId);
        evidence.push({
          candidateId: build.id,
          observationId: observation.id,
          eventId: observation.eventId,
          ...checked,
          ...(duplicate ? { applied: false, reason: "correlated-event" } : {}),
        });
        if (checked.applied && !duplicate) {
          events.add(observation.eventId);
          if (checked.likelihood === 0) possible = false;
          else logWeight += Math.log(checked.likelihood ?? 1);
        }
      }
      for (const speed of options.speed ?? []) {
        const ignored = (reason: string) =>
          evidence.push({
            candidateId: build.id,
            observationId: null,
            eventId: speed.eventId,
            likelihood: null,
            applied: false,
            reason,
          });
        const ignoredReason = !speed.verified
          ? "unverified-speed"
          : !speed.samePriority
            ? "different-priority"
            : speed.trickRoom === null
              ? "unknown-trick-room"
              : events.has(speed.eventId)
                ? "correlated-event"
                : null;
        if (ignoredReason) {
          ignored(ignoredReason);
          continue;
        }
        if (!["before", "after"].includes(speed.order))
          throw new TypeError("Invalid speed order");
        if (speed.opponentSpeed === null) {
          ignored("unknown-opponent-speed");
          continue;
        }
        if (
          !Number.isSafeInteger(speed.opponentSpeed) ||
          speed.opponentSpeed < 1
        )
          throw new TypeError("Invalid speed");
        const value = speed.candidateSpeed(build);
        if (value === null) {
          ignored("unknown-candidate-speed");
          continue;
        }
        if (!Number.isSafeInteger(value) || value < 1)
          throw new TypeError("Invalid speed");
        // A speed tie can produce either order. Priority changes and unknown
        // Trick Room cannot prove an inequality.
        const faster = (speed.order === "before") !== speed.trickRoom;
        const matches = faster
          ? value >= speed.opponentSpeed
          : value <= speed.opponentSpeed;
        const likelihood = !matches
          ? 0
          : value === speed.opponentSpeed
            ? 0.5
            : 1;
        if (!matches) possible = false;
        else logWeight += Math.log(likelihood);
        evidence.push({
          candidateId: build.id,
          observationId: null,
          eventId: speed.eventId,
          likelihood,
          applied: true,
          reason: "speed-order-including-ties",
        });
        events.add(speed.eventId);
      }
      if (possible)
        survivors.push({ build, logWeight, listed: candidate.usage !== null });
    }
    if (explored % chunkSize === 0) {
      options.progress?.(explored, candidates.length - explored);
      const yieldTask =
        options.yieldTask ??
        (() => new Promise<void>((resolve) => setTimeout(resolve, 0)));
      await yieldTask();
    }
  }
  const largest = survivors.reduce(
    (max, c) => Math.max(max, c.logWeight),
    Number.NEGATIVE_INFINITY,
  );
  const total = survivors.reduce(
    (sum, c) => sum + Math.exp(c.logWeight - largest),
    0,
  );
  const weighted = survivors
    .map((c) => ({
      build: c.build,
      listed: c.listed,
      weight: Math.exp(c.logWeight - largest) / total,
    }))
    .sort((a, b) => b.weight - a.weight);
  // Canonical schema objects, sorted IDs, revisions and full context are hashed;
  // editing a condition invalidates results even when observation IDs persist.
  const serialized = JSON.stringify(
    [...live].sort((a, b) => a.id.localeCompare(b.id)),
  );
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(serialized),
  );
  const observationHash = Array.from(new Uint8Array(digest), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
  const result = inferenceResultSchema.parse({
    schemaVersion: 1,
    revision: request.revision,
    targetPokemonId,
    candidates: weighted,
    evidence,
    weightMeaning: "approximate",
    contradictions:
      options.poolComplete !== false &&
      explored === candidates.length &&
      weighted.length === 0
        ? [
            "入力候補の範囲内で判明情報・有効な観測を同時に満たす候補がありません。候補拡張と観測条件を確認してください。",
          ]
        : [],
    observationIds: live.map((o) => o.id),
    observationHash,
    search: {
      explored,
      unexplored: candidates.length - explored,
      cutoffReason,
    },
    versions: request.versions,
    calculatedAt: new Date(now).toISOString(),
    expiresAt: new Date(
      live.reduce(
        (expiry, observation) =>
          Math.min(expiry, Date.parse(observation.expiresAt)),
        expiresAt,
      ),
    ).toISOString(),
  });
  const statRanges = Object.fromEntries(
    (["hp", "atk", "def", "spa", "spd", "spe"] as const).map((stat) => [
      stat,
      weighted.length
        ? weighted.reduce(
            (range, c) => ({
              min: Math.min(range.min, c.build.stats[stat]),
              max: Math.max(range.max, c.build.stats[stat]),
            }),
            { min: Number.POSITIVE_INFINITY, max: Number.NEGATIVE_INFINITY },
          )
        : null,
    ]),
  );
  const equivalenceGroups = groupEquivalentCandidates(
    result,
    verifiedCalculations,
  );
  return {
    result: inferenceResultSchema.parse({ ...result, equivalenceGroups }),
    equivalenceGroups,
    evidence,
    statRanges,
    scope: "supplied-pool" as const,
    rangesSimultaneous: false as const,
  };
}

function evaluate(
  build: Build,
  observation: Observation,
  request: InferRequest,
  calculate: Calculator,
  rounding: Rounding,
  roundingVerified: boolean,
  recordVerifiedCalculation: (signature: string) => void,
) {
  const ignored = (reason: string) => ({
    applied: false,
    likelihood: null,
    reason,
  });
  if (observation.type === "speed")
    return ignored("independent-speed-observation");
  if (observation.reliability !== "verified")
    return ignored("unverified-observation");
  if (!matchingVersions(observation.context.versions, request.versions))
    return ignored("version-mismatch");
  if (
    !roundingVerified &&
    [observation.payload.before, observation.payload.after].some(
      (hp) => hp.kind === "rounded-percent",
    )
  )
    return ignored("unverified-rounding");
  // Existing observations do not encode attacker/defender target role. The
  // build ID is the only safe discriminator; never infer it from species.
  const context = observation.context;
  const attacker = context.attacker.id === request.payload.targetPokemonId;
  const defender = context.defender.id === request.payload.targetPokemonId;
  if (attacker === defender) return ignored("unknown-target-role");
  const calculation = calculationResultSchema.parse(
    calculate({
      ...context,
      ...(attacker ? { attacker: build } : { defender: build }),
    }),
  );
  if (calculation.status === "unsupported")
    return ignored("unsupported-calculation");
  if (!calculation.verified || calculation.status === "partial")
    return ignored("unverified-calculation");
  if (!matchingVersions(calculation.versions, context.versions))
    return ignored("calculation-version-mismatch");
  recordVerifiedCalculation(JSON.stringify(calculation));
  return {
    applied: true,
    likelihood: damageLikelihood(
      defender ? build.stats.hp : context.defender.stats.hp,
      observation.payload.before,
      observation.payload.after,
      calculation.distribution.outcomes,
      rounding,
    ),
    reason: "damage-distribution",
  };
}

/** Calculation callers choose explicitly; partial exploration cannot establish
 * a guaranteed survival claim. These selectors never mutate revealed facts. */
export function selectCandidates(
  result: Awaited<ReturnType<typeof infer>>["result"],
  mode: "most-likely" | "likely" | "all" | "specified",
  specifiedId?: string,
) {
  switch (mode) {
    case "most-likely":
      return result.candidates.slice(0, 1);
    case "likely":
      return result.candidates.filter(
        (c) => c.weight >= (result.candidates[0]?.weight ?? 0) * 0.1,
      );
    case "all":
      return result.candidates;
    case "specified":
      return result.candidates.filter((c) => c.build.id === specifiedId);
    default:
      throw new RangeError("Unknown candidate mode");
  }
}
