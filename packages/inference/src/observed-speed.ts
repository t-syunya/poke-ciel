import {
  calculateSpeed,
  type SpeedField,
} from "../../battle-engine/src/speed.ts";
import type { StatMaster } from "../../battle-engine/src/stats.ts";
import type { WorkerRequest } from "../../domain/src/index.ts";
import type { SpeedConstraint } from "./search.ts";

/** Reuse the observation-time state, never the current battle state. The M02
 * engine remains unverified; user reliability cannot promote its calculation. */
export function observedSpeedConstraints(
  master: StatMaster,
  request: Extract<WorkerRequest, { kind: "infer" }>,
  now: number,
): SpeedConstraint[] {
  return [...request.payload.observations]
    .sort((a, b) => a.id.localeCompare(b.id))
    .flatMap((observation) => {
      const order = observation.actionOrder;
      if (
        !order ||
        !observation.enabled ||
        Date.parse(observation.expiresAt) <= now
      )
        return [];
      const context = observation.context;
      if (
        Object.entries(context.versions).some(
          ([key, value]) =>
            request.versions[key as keyof typeof request.versions] !== value,
        )
      )
        return [];
      const attacker = context.attacker.id === observation.targetPokemonId;
      const defender = context.defender.id === observation.targetPokemonId;
      if (attacker === defender) return [];
      const targetState = attacker
        ? context.attackerState
        : context.defenderState;
      const otherState = attacker
        ? context.defenderState
        : context.attackerState;
      const otherBuild = attacker ? context.defender : context.attacker;
      const weather = context.weather;
      const fieldWeather: SpeedField["weather"] =
        weather === "none"
          ? "none"
          : weather === "sun"
            ? "sun"
            : weather === "rain"
              ? "rain"
              : weather === "sandstorm"
                ? "sandstorm"
                : weather === "snow"
                  ? "snow"
                  : null;
      const other = calculateSpeed(
        master,
        request.versions.rulesetId,
        otherBuild,
        otherState,
        {
          weather: fieldWeather,
          tailwind: attacker ? order.defenderTailwind : order.attackerTailwind,
        },
      );
      return [
        {
          eventId: observation.eventId,
          order: order.order,
          samePriority: order.samePriority === true,
          trickRoom: order.trickRoom,
          // M02 returns verified:false even when arithmetic is supported.
          verified: false,
          opponentSpeed: other.status === "success" ? other.speed : null,
          candidateSpeed(build) {
            if (other.status !== "success") return null;
            const value = calculateSpeed(
              master,
              request.versions.rulesetId,
              build,
              targetState,
              {
                weather: fieldWeather,
                tailwind: attacker
                  ? order.attackerTailwind
                  : order.defenderTailwind,
              },
            );
            return value.status === "success" ? value.speed : null;
          },
        },
      ];
    });
}
