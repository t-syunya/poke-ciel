import { calculateDamage } from "../versions/v1/battle-engine/src/damage";
import { installCalculationWorker } from "./worker-bootstrap";
import { workerEngineFactory } from "./worker-engine";

// Dedicated module Worker with exactly one trusted implementation.
installCalculationWorker(
  globalThis as unknown as Parameters<typeof installCalculationWorker>[0],
  new Map([["m02-v1", workerEngineFactory(calculateDamage)]]),
);
