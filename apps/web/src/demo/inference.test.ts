import { describe, expect, it, vi } from "vitest";
import { calculateDamage } from "../../../../packages/battle-engine/src/calculation";
import {
  type InferenceResult,
  inferenceVersionsSchema,
  type WorkerResponse,
} from "../../../../packages/domain/src/index";
import { observedSpeedConstraints } from "../../../../packages/inference/src/observed-speed";
import { supplyProductCandidates } from "../../../../packages/inference/src/product-supply";
import { createInferenceHandler } from "../../../../packages/inference/src/worker";
import { createSyntheticInference } from "../../../../tests/fixtures/inference";
import { createDemoBattleStore, type DemoBattleStore } from "./battles";
import { runDemoInference } from "./inference";

type Start = NonNullable<Parameters<typeof runDemoInference>[4]>;

function inlineStart(now: () => number): Start {
  return (snapshot, receive, _failed) => {
    const versions = inferenceVersionsSchema.parse(snapshot.versions);
    const master = snapshot.master;
    const pool = snapshot.pool;
    const generation = snapshot.generation;
    const expiresAt = snapshot.expiresAt;
    const handler = createInferenceHandler(
      generation
        ? (controls) =>
            supplyProductCandidates(
              { master, versions, pool, generation, meta: snapshot.meta },
              controls,
            )
        : pool,
      (context) =>
        calculateDamage(
          master,
          {
            rulesetId: versions.rulesetId,
            dataVersion: versions.dataVersion,
            engineVersion: versions.engineVersion,
          },
          context,
        ),
      (request) => ({
        now: now(),
        expiresAt,
        poolComplete: snapshot.poolComplete ?? true,
        rounding: "half-up",
        roundingVerified: false,
        speed: observedSpeedConstraints(master, request, now()),
      }),
      receive,
    );
    return {
      submit(request) {
        return handler(request);
      },
      cancel() {
        return false;
      },
      dispose() {},
    };
  };
}

async function runToResult(
  store: Pick<DemoBattleStore, "loadCatalog">,
  now: () => number = () => Date.now(),
) {
  const failed = vi.fn();
  let stop = () => {};
  try {
    const result = await new Promise<InferenceResult>((resolve, reject) => {
      try {
        stop = runDemoInference(
          store,
          (response) => {
            if (
              response.kind === "result" &&
              "targetPokemonId" in response.payload
            )
              resolve(response.payload);
            else if (response.kind === "error")
              reject(new Error(response.payload.code));
          },
          () => {
            failed();
            reject(new Error("Inference failed"));
          },
          now,
          inlineStart(now),
        );
      } catch (error) {
        reject(error);
      }
    });
    return { result, failed };
  } finally {
    stop();
  }
}

describe("runDemoInference", () => {
  it("sends the synthetic observation to the inference handler without fetching metadata", async () => {
    const store = await createDemoBattleStore();
    const fetch = vi
      .spyOn(globalThis, "fetch")
      .mockRejectedValue(new Error("Unexpected fetch"));
    try {
      const { result, failed } = await runToResult(store);
      const expected = createSyntheticInference();

      expect(failed).not.toHaveBeenCalled();
      expect(result.observationIds).toEqual([expected.observation.id]);
      expect(result.evidence).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            observationId: expected.observation.id,
            reason: "unverified-observation",
          }),
        ]),
      );
      expect(result.candidates.length).toBeGreaterThan(0);
      expect(result.versions.metaVersion).toBeNull();
      expect(fetch).not.toHaveBeenCalled();
    } finally {
      fetch.mockRestore();
      store.close();
    }
  });

  it("retains the saved build when the catalog ruleset has an unsupported item", async () => {
    const source = await createDemoBattleStore();
    try {
      const catalog = await source.loadCatalog("m04-synthetic");
      const unsupported = structuredClone(catalog);
      const ruleset = unsupported.master.rulesets[0];
      if (!ruleset) throw new Error("Missing synthetic ruleset");
      ruleset.unsupported.push("unsupported");
      const store: Pick<DemoBattleStore, "loadCatalog"> = {
        loadCatalog: vi.fn(async () => unsupported),
      };

      const { result, failed } = await runToResult(store);
      const expected = createSyntheticInference();

      expect(result.candidates).toHaveLength(1);
      expect(result.candidates[0]?.build).toEqual({
        ...expected.observation.context.attacker,
        speciesId: "garchomp",
      });
      expect(result.search.generation?.kind).toBe("saved-build");
      expect(result.search.cutoffReason).toBe("generation-visit-limit");
      expect(failed).not.toHaveBeenCalled();
    } finally {
      source.close();
    }
  });

  it("reports a closed store failure without receiving results or starting a Worker", async () => {
    const store = await createDemoBattleStore();
    store.close();
    const fetch = vi
      .spyOn(globalThis, "fetch")
      .mockRejectedValue(new Error("Unexpected fetch"));
    const receive = vi.fn();
    const failed = vi.fn();
    const start = vi.fn();
    const stop = runDemoInference(store, receive, failed, Date.now, start);
    try {
      await vi.waitFor(() => expect(failed).toHaveBeenCalledTimes(1));
      expect(receive).not.toHaveBeenCalled();
      expect(start).not.toHaveBeenCalled();
      expect(fetch).not.toHaveBeenCalled();
    } finally {
      stop();
      fetch.mockRestore();
    }
  });

  it("停止後に遅延した成功・失敗応答を通知しない", async () => {
    const store = await createDemoBattleStore();
    try {
      let callbacks:
        | {
            receive: (response: WorkerResponse) => void;
            failed: (code: "WORKER_CRASHED") => void;
          }
        | undefined;
      const dispose = vi.fn();
      const start: Start = (_snapshot, receive, failed) => {
        callbacks = { receive, failed };
        return {
          submit: () => true,
          cancel: () => false,
          dispose,
        };
      };
      const receive = vi.fn();
      const failed = vi.fn();
      const stop = runDemoInference(store, receive, failed, Date.now, start);
      await vi.waitFor(() => expect(callbacks).toBeDefined());

      stop();
      expect(dispose).toHaveBeenCalledTimes(1);
      callbacks?.receive({ kind: "result" } as unknown as WorkerResponse);
      callbacks?.failed("WORKER_CRASHED");

      expect(receive).not.toHaveBeenCalled();
      expect(failed).not.toHaveBeenCalled();
    } finally {
      store.close();
    }
  });
});
