import { calculateDamage as calculateV1Damage } from "../versions/v1/battle-engine/src/damage";
import { calculateDamage } from "./calculation";
import { installCalculationWorker as install } from "./worker-bootstrap";
import { workerEngineFactory } from "./worker-engine";

// Embedded host registry; production entries bundle only their exact engine.
export function installCalculationWorker(scope: Parameters<typeof install>[0]) {
  install(
    scope,
    new Map([
      ["m02-v1", workerEngineFactory(calculateV1Damage)],
      ["m02-v2", workerEngineFactory(calculateDamage)],
    ]),
  );
}
