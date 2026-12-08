import { pokemonStateSchema } from "../../domain/src/index.ts";
import { calculateStats, type StatMaster } from "./stats.ts";

export type SpeedField = {
  weather: "none" | "sun" | "rain" | "sandstorm" | "snow" | null;
  tailwind: boolean | null;
};

/** Effective speed only: move priority and Trick Room ordering are separate. */
export function calculateSpeed(
  master: StatMaster,
  rulesetId: string,
  build: unknown,
  inputState: unknown,
  field: SpeedField,
):
  | {
      status: "success";
      speed: number;
      verified: false;
      modifiers: { source: string; numerator: number; denominator: number }[];
    }
  | { status: "unsupported"; reasons: string[] } {
  const unsupported = (reason: string) => ({
    status: "unsupported" as const,
    reasons: [reason],
  });
  const stats = calculateStats(master, rulesetId, build);
  if (stats.status !== "success") return stats;
  let state: ReturnType<typeof pokemonStateSchema.parse>;
  try {
    state = pokemonStateSchema.parse(inputState);
  } catch {
    return unsupported("Invalid Pokemon state");
  }
  if (
    !field ||
    !["none", "sun", "rain", "sandstorm", "snow"].includes(
      field.weather ?? "",
    ) ||
    typeof field.tailwind !== "boolean" ||
    state.ranks.spe === null ||
    state.status === null ||
    state.abilityId === null ||
    (typeof state.itemId === "object" && state.itemId !== null)
  )
    return unsupported("Unknown speed state or field");

  const weatherAbilities: Record<string, string> = {
    swiftswim: "rain",
    chlorophyll: "sun",
    sandrush: "sandstorm",
    slushrush: "snow",
  };
  // Explicit support list prevents an unimplemented ability becoming neutral.
  const neutralAbilities = [
    "pressure",
    "static",
    "overgrow",
    "blaze",
    "torrent",
  ];
  if (
    !neutralAbilities.includes(state.abilityId) &&
    !Object.hasOwn(weatherAbilities, state.abilityId) &&
    state.abilityId !== "quickfeet"
  )
    return unsupported("Unsupported speed ability");
  const item = state.itemId;
  if (item !== null && item !== "choicescarf" && item !== "ironball")
    return unsupported("Unsupported speed item");

  const rank = state.ranks.spe;
  const modifiers = [
    {
      source: "rank",
      numerator: rank >= 0 ? 2 + rank : 2,
      denominator: rank >= 0 ? 2 : 2 - rank,
    },
  ];
  let speed = Math.floor(
    stats.stats.spe * (rank >= 0 ? (2 + rank) / 2 : 2 / (2 - rank)),
  );
  const apply = (source: string, numerator: number, denominator = 1) => {
    modifiers.push({ source, numerator, denominator });
    // Speed modifiers use round-half-down, after combining fixed-point factors.
    modifier = Math.floor((modifier * numerator) / denominator);
  };
  let modifier = 4096;
  if (weatherAbilities[state.abilityId] === field.weather)
    apply(state.abilityId, 2);
  if (state.abilityId === "quickfeet" && state.status !== "healthy")
    apply("quickfeet", 3, 2);
  if (item === "choicescarf") apply(item, 3, 2);
  if (item === "ironball") apply(item, 1, 2);
  if (field.tailwind) apply("tailwind", 2);
  speed = Math.floor((speed * modifier + 2047) / 4096);
  if (state.status === "par" && state.abilityId !== "quickfeet") {
    modifiers.push({ source: "paralysis", numerator: 1, denominator: 2 });
    speed = Math.floor(speed / 2);
  }
  return {
    status: "success",
    speed: Math.max(1, Math.min(10000, speed)),
    verified: false,
    modifiers,
  };
}
