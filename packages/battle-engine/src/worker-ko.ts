import {
  type CalculationResult,
  type Context,
  type WorkerRequest,
  type WorkerResponse,
  workerResponseSchema,
} from "../../domain/src/index";
import type { DamageMaster } from "./damage";
import { calculateKOChance } from "./ko";
import { calculateStats } from "./stats";

type KO = ReturnType<typeof calculateKOChance> & { hits: number };
type Summary = { remainingHp: number; ko: KO[] };
type WorkerResult = CalculationResult & { workerKO?: Summary };

/** Private Worker metadata; the persisted domain result remains unchanged. */
export function withWorkerKO(
  master: DamageMaster,
  context: Context,
  result: CalculationResult,
): WorkerResult {
  if (result.status === "unsupported") return result;
  const stats = calculateStats(
    master,
    context.versions.rulesetId,
    context.defender,
  );
  const hp = context.defenderState.currentHp;
  if (stats.status !== "success" || (hp !== null && hp.kind !== "exact"))
    return result;
  const remainingHp = hp?.value ?? stats.stats.hp;
  if (remainingHp > stats.stats.hp) return result;
  return {
    ...result,
    workerKO: {
      remainingHp,
      ko: [1, 2, 3, 4].map((hits) => ({
        hits,
        ...calculateKOChance(result.distribution, remainingHp, hits),
      })),
    },
  };
}

export function readWorkerKO(
  result: CalculationResult,
  remainingHp: number,
): KO[] {
  const summary = (result as WorkerResult).workerKO;
  return summary?.remainingHp === remainingHp ? summary.ko : [];
}

/** Preserve only validated private metadata across domain protocol parsing. */
export function parseCalculationResponse(input: unknown) {
  const rawInput = input as { kind?: string; payload?: WorkerResult } | null;
  const summaryInput =
    rawInput?.kind === "result" ? rawInput.payload?.workerKO : undefined;
  let clean = input;
  if (summaryInput !== undefined && rawInput?.payload) {
    const { workerKO: _summary, ...payload } = rawInput.payload;
    clean = { ...rawInput, payload };
  }
  const response = workerResponseSchema.parse(clean);
  if (
    response.kind !== "result" ||
    !input ||
    typeof input !== "object" ||
    !("payload" in input)
  )
    return response;
  const raw = input.payload as WorkerResult;
  const summary = raw?.workerKO;
  if (summary !== undefined) {
    if (
      !Number.isSafeInteger(summary.remainingHp) ||
      summary.remainingHp < 0 ||
      !Array.isArray(summary.ko) ||
      summary.ko.length !== 4 ||
      summary.ko.some(
        (row, i) =>
          row.hits !== i + 1 ||
          !Number.isFinite(row.probability) ||
          row.probability < 0 ||
          row.probability > 1 ||
          !["on-hit", "on-critical-hit", "unconditional"].includes(
            row.condition,
          ) ||
          !Array.isArray(row.assumptions) ||
          row.assumptions.some((line) => typeof line !== "string"),
      )
    )
      throw new TypeError("Invalid Worker KO summary");
    Object.assign(response.payload, { workerKO: structuredClone(summary) });
  }
  return response;
}

export function acceptsCalculationResponse(
  current: WorkerRequest,
  response: WorkerResponse,
) {
  return (
    current.requestId === response.requestId &&
    current.revision === response.revision &&
    Object.entries(current.versions).every(
      ([key, value]) =>
        response.versions[key as keyof typeof response.versions] === value,
    )
  );
}
