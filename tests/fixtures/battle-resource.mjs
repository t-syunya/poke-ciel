import { prepareBattle } from "../../packages/domain/src/battle.ts";

export function battleResource() {
  const versions = {
    rulesetId: "test",
    dataVersion: "test",
    engineVersion: "m02-v2",
  };
  return prepareBattle(
    {
      schemaVersion: 1,
      revision: 0,
      kind: "party",
      id: crypto.randomUUID(),
      name: "同期試験",
      ...versions,
      slots: Array(6).fill(null),
    },
    [],
    versions,
    () => ({ status: "legal", reasons: [] }),
    {
      id: crypto.randomUUID(),
      startedAt: "2026-12-06T00:00:00.000Z",
      nextPokemonId: () => crypto.randomUUID(),
    },
  );
}
