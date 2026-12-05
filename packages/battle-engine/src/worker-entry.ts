import { calculateDamage } from "./calculation";
import { installCalculationWorker } from "./worker-bootstrap";
import { workerEngineFactory } from "./worker-engine";

// Dedicated module Worker with exactly one trusted implementation.
installCalculationWorker(
  globalThis as unknown as Parameters<typeof installCalculationWorker>[0],
  new Map([["m02-v2", workerEngineFactory(calculateDamage)]]),
);
