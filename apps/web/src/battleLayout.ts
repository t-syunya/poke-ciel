export type BattleLayout = { own: number; opponent: number };
const key = "poke-ciel:battle-columns:v1";

export function parseBattleLayout(value: unknown): BattleLayout {
  if (!value || typeof value !== "object")
    throw new TypeError("Invalid layout");
  const { own, opponent } = value as BattleLayout;
  if (
    !Number.isInteger(own) ||
    !Number.isInteger(opponent) ||
    own < 15 ||
    own > 35 ||
    opponent < 15 ||
    opponent > 35 ||
    own + opponent > 60
  )
    throw new TypeError("Invalid layout");
  return { own, opponent };
}

// Device preferences contain no battle data and never enter resource payloads.
export function readBattleLayout(
  storage: Pick<Storage, "getItem">,
): BattleLayout {
  try {
    return parseBattleLayout(JSON.parse(storage.getItem(key) ?? "null"));
  } catch {
    return { own: 25, opponent: 25 };
  }
}

export function saveBattleLayout(
  storage: Pick<Storage, "setItem">,
  value: BattleLayout,
) {
  storage.setItem(key, JSON.stringify(parseBattleLayout(value)));
}
