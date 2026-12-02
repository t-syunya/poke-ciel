import type {
  Build,
  CalculationResult,
  ShowdownId,
  UUID,
} from "../packages/domain/src/index";
import { buildSchema } from "../packages/domain/src/index";

// These functions are compiled, never executed. They guard shared consumer types.
export function idsAreSeparate(id: UUID, species: ShowdownId): void {
  // @ts-expect-error Showdown IDs cannot identify a battle individual.
  const pokemonId: UUID = species;
  // @ts-expect-error UUIDs cannot identify a master species.
  const speciesId: ShowdownId = id;
  void pokemonId;
  void speciesId;
}
export function resultNarrows(result: CalculationResult): void {
  if (result.status === "unsupported") {
    // @ts-expect-error Unsupported results must not carry numeric distributions.
    void result.distribution;
  } else {
    void result.distribution.outcomes;
  }
}
export function parseAtBoundary(input: unknown): Build {
  return buildSchema.parse(input);
}
