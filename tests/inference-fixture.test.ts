import { describe, expect, it } from "vitest";
import {
  buildSchema,
  observationSchema,
  revealedInfoSchema,
} from "../packages/domain/src/index";
import { integerHp } from "../packages/inference/src/hp";
import { applyMetaPrior } from "../packages/inference/src/meta-prior";
import { createSyntheticInference } from "./fixtures/inference";

const candidate = buildSchema.parse({
  schemaVersion: 1,
  revision: 0,
  id: "00000000-0000-4000-8000-000000000001",
  speciesId: "alpha",
  level: 50,
  stats: { hp: 155, atk: 100, def: 100, spa: 100, spd: 100, spe: 100 },
  natureId: "hardy",
  statPoints: { hp: 0, atk: 0, def: 0, spa: 0, spd: 0, spe: 0 },
  abilityId: "pressure",
  itemId: null,
  moves: ["tackle"],
});

describe("createSyntheticInference", () => {
  it("generates schema-valid data with known facts separate from unobserved state", () => {
    const result = createSyntheticInference();
    const observation = observationSchema.parse(result.observation);
    const revealedInfo = revealedInfoSchema.parse(result.revealedInfo);

    expect(observation).toEqual(result.observation);
    expect(revealedInfo).toEqual(result.revealedInfo);
    expect(observation.context.versions.dataVersion).toBe("m04-synthetic");
    expect(observation.context.moveId).toBe("tackle");
    expect(observation.type).toBe("damage");
    expect(observation.payload).toEqual({
      before: { kind: "exact", value: 100, full: null, fainted: null },
      after: { kind: "exact", value: 50, full: null, fainted: null },
    });
    expect(revealedInfo.moves).toEqual(["tackle"]);
    expect(revealedInfo.abilityId).toBe("pressure");
    expect(revealedInfo.itemId).toEqual({ kind: "unknown" });
    expect(observation.context.attacker.abilityId).toBe("pressure");
    expect(observation.context.attackerState.abilityId).toBe("pressure");
    expect(observation.context.defender.abilityId).toBe("pressure");
    expect(observation.context.defenderState.abilityId).toBe("pressure");
    expect(observation.context.attackerState.currentHp).toBeNull();
    if (observation.type !== "damage")
      throw new TypeError("Synthetic observation must be a damage observation");
    for (const build of [
      observation.context.attacker,
      observation.context.defender,
    ]) {
      expect(
        integerHp(build.stats.hp, observation.payload.before, "half-up"),
      ).toContain(100);
      expect(
        integerHp(build.stats.hp, observation.payload.after, "half-up"),
      ).toContain(50);
    }
    expect(result.statistics).toBeNull();
  });

  it("keeps every candidate unlisted when statistics are null", () => {
    const { statistics } = createSyntheticInference();
    const prior = applyMetaPrior(
      [{ build: candidate, usage: 0.75, stage: "common" }],
      candidate.speciesId,
      "a".repeat(64),
      statistics,
    );

    expect(prior.metaVersion).toBeNull();
    expect(prior.pool).toEqual([
      { build: candidate, usage: null, stage: "unlisted" },
    ]);
  });

  it("rejects a dataVersion that does not match the fixed catalog", () => {
    expect(() =>
      createSyntheticInference({ dataVersion: "other-version" }),
    ).toThrow(TypeError);
  });

  it("returns independent nested values without mutating the input candidate", () => {
    const input = structuredClone(candidate);
    const expectedInput = structuredClone(candidate);
    const first = createSyntheticInference({ candidate: input });
    const second = createSyntheticInference({ candidate: input });
    const secondSnapshot = structuredClone(second);

    expect(first.observation).not.toBe(second.observation);
    expect(first.revealedInfo).not.toBe(second.revealedInfo);
    expect(first.observation.context.attacker).not.toBe(
      second.observation.context.attacker,
    );
    expect(first.revealedInfo.abilityId).toBe(candidate.abilityId);
    expect(first.observation.context.attacker.abilityId).toBe(
      candidate.abilityId,
    );
    expect(input).toEqual(expectedInput);

    first.revealedInfo.moves.pop();
    first.observation.context.attacker.moves.pop();
    first.observation.context.defender.stats.hp = 1;
    first.observation.context.versions.dataVersion = "changed";

    expect(second).toEqual(secondSnapshot);
    expect(input).toEqual(expectedInput);
  });

  it("applies explicit observation options", () => {
    const battleId = "11111111-1111-4111-8111-111111111111";
    const expiresAt = "2031-01-01T00:00:00.000Z";
    const customCandidate = buildSchema.parse({
      ...candidate,
      id: "00000000-0000-4000-8000-000000000009",
      stats: { hp: 211, atk: 156, def: 121, spa: 90, spd: 101, spe: 130 },
    });
    const attackerAbilityId = buildSchema.parse({
      ...customCandidate,
      abilityId: "intimidate",
    }).abilityId;
    const result = createSyntheticInference({
      now: Date.parse("2030-12-31T00:00:00.000Z"),
      battleId,
      candidate: customCandidate,
      attackerAbilityId,
      verified: true,
      expiresAt,
    });

    expect(result.observation.battleId).toBe(battleId);
    expect(result.observation.targetPokemonId).toBe(customCandidate.id);
    expect(result.revealedInfo.pokemonId).toBe(customCandidate.id);
    expect(result.observation.context.attacker.abilityId).toBe(
      attackerAbilityId,
    );
    expect(result.observation.context.attackerState.abilityId).toBe(
      attackerAbilityId,
    );
    expect(result.revealedInfo.abilityId).toBe(attackerAbilityId);
    expect(result.observation.reliability).toBe("verified");
    expect(result.observation.expiresAt).toBe(expiresAt);

    const target = [
      result.observation.context.attacker,
      result.observation.context.defender,
    ].find((build) => build.id === result.observation.targetPokemonId);
    expect(target).toMatchObject({
      id: customCandidate.id,
      speciesId: customCandidate.speciesId,
      stats: customCandidate.stats,
      natureId: customCandidate.natureId,
      statPoints: customCandidate.statPoints,
      itemId: customCandidate.itemId,
      moves: customCandidate.moves,
    });
  });

  it("keeps an explicitly unknown ability unobserved everywhere", () => {
    const result = createSyntheticInference({ attackerAbilityId: null });

    expect(result.observation.context.attacker.abilityId).toBeNull();
    expect(result.observation.context.attackerState.abilityId).toBeNull();
    expect(result.revealedInfo.abilityId).toBeNull();
    expect(result.observation.context.defenderState.abilityId).toBe("pressure");
  });
});
