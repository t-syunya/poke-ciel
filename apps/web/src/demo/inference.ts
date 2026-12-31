import {
  observationSchema,
  temporaryEnvelopeSchema,
  type WorkerResponse,
} from "../../../../packages/domain/src/index";
import { startInferenceWorker } from "../../../../packages/inference/src/browser";
import { createSyntheticInference } from "../../../../tests/fixtures/inference";
import { runObservationInference } from "../observationInferenceModel";
import type { DemoBattleStore } from "./battles";
import { mapDemoSpeciesId } from "./catalog";

type Start = Parameters<typeof runObservationInference>[2];

export function runDemoInference(
  store: Pick<DemoBattleStore, "loadCatalog">,
  receive: (response: WorkerResponse) => void,
  failed: () => void,
  now: () => number = Date.now,
  start: Start = startInferenceWorker,
) {
  const generatedAt = now();
  const synthetic = createSyntheticInference({
    now: generatedAt,
  });
  const observation = observationSchema.parse({
    ...synthetic.observation,
    context: {
      ...synthetic.observation.context,
      attacker: {
        ...synthetic.observation.context.attacker,
        speciesId: mapDemoSpeciesId(
          synthetic.observation.context.attacker.speciesId,
        ),
      },
      defender: {
        ...synthetic.observation.context.defender,
        speciesId: mapDemoSpeciesId(
          synthetic.observation.context.defender.speciesId,
        ),
      },
    },
  });
  const { revealedInfo } = synthetic;
  const envelope = temporaryEnvelopeSchema.parse({
    schemaVersion: 1,
    battleId: observation.battleId,
    ownerId: "demo",
    revision: observation.revision,
    lastAcceptedEditAt: generatedAt,
    finishedAt: null,
    deletedAt: null,
    payload: observation,
  });
  return runObservationInference(
    envelope,
    (version) => store.loadCatalog(version),
    start,
    receive,
    failed,
    now,
    undefined,
    undefined,
    undefined,
    undefined,
    revealedInfo,
  );
}
