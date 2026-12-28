import { describe, expect, it } from "vitest";
import {
  captureParty,
  duplicateIndividual,
  duplicateParty,
  moveIndividual,
  reorderParty,
  resolveParty,
} from "../packages/domain/src/collection";
import { individualSchema, partySchema } from "../packages/domain/src/index";
import rawBuild from "./fixtures/domain/build-v1.json";

const individual = individualSchema.parse({
  schemaVersion: 1,
  revision: 0,
  id: rawBuild.id,
  kind: "individual",
  build: rawBuild,
  memo: "原本",
  boxId: null,
});
const versions = { rulesetId: "r", dataVersion: "v", engineVersion: "e" };
const party = partySchema.parse({
  schemaVersion: 1,
  revision: 0,
  id: "00000000-0000-4000-8000-000000000002",
  kind: "party",
  name: "構築",
  ...versions,
  slots: [individual.id, null, null, null, null, null],
});
const copyId = "00000000-0000-4000-8000-000000000003";
const copyPartyId = "00000000-0000-4000-8000-000000000004";

describe("個体とパーティの独立した編集", () => {
  it("個体を新しいIDで複製し、移動・メモ・技を変更しても原本を保持する", () => {
    const copy = duplicateIndividual(individual, copyId);
    copy.build.moves[0] = "changed" as (typeof copy.build.moves)[number];
    copy.memo = "複製";
    expect(copy.build.id).toBe(copy.id);
    expect(copy.revision).toBe(0);
    expect(individual.build.moves).toEqual(["synthetic"]);
    expect(individual.memo).toBe("原本");
    expect(moveIndividual(individual, copyPartyId).boxId).toBe(copyPartyId);
    expect(individual.boxId).toBeNull();
    expect(() => duplicateIndividual(individual, individual.id)).toThrow();
    expect(() => duplicateIndividual(individual, "bad")).toThrow();
    expect(() => moveIndividual(individual, "bad")).toThrow();
  });
  it("空枠を含む6枠の並替を行い、範囲外を拒否する", () => {
    expect(reorderParty(party, 0, 5).slots).toEqual([
      null,
      null,
      null,
      null,
      null,
      individual.id,
    ]);
    expect(reorderParty(party, 0, 0)).toEqual(party);
    expect(party.slots[0]).toBe(individual.id);
    for (const position of [-1, 6, 0.5, NaN]) {
      expect(() => reorderParty(party, position, 0)).toThrow();
      expect(() => reorderParty(party, 0, position)).toThrow();
    }
  });
  it("参照を維持する複製と個体ごと複製を分け、ID衝突を拒否する", () => {
    const reference = duplicateParty(
      party,
      [individual],
      copyPartyId,
      false,
      () => copyId,
    );
    expect(reference.party.slots).toEqual(party.slots);
    expect(reference.individuals).toEqual([]);
    const copied = duplicateParty(
      party,
      [individual],
      copyPartyId,
      true,
      () => copyId,
    );
    expect(copied.party.slots[0]).toBe(copyId);
    expect(copied.individuals[0]?.build.id).toBe(copyId);
    expect(() =>
      duplicateParty(party, [individual], party.id, true, () => copyId),
    ).toThrow();
    expect(() =>
      duplicateParty(party, [individual], individual.id, true, () => copyId),
    ).toThrow();
    expect(() =>
      duplicateParty(party, [individual], copyPartyId, true, () => copyPartyId),
    ).toThrow();
    expect(() => resolveParty(party, [])).toThrow();
    expect(() => resolveParty(party, [individual, individual])).toThrow();
  });
  it("ルール・全版を照合して開始時の深いコピーを作り、合法性不明では開始しない", () => {
    const result = captureParty(
      party,
      [individual],
      versions,
      (rule, builds) => {
        expect(rule).toBe(versions.rulesetId);
        expect(builds).toEqual([individual.build]);
        // Even the legality consumer cannot change the saved snapshot.
        if (builds[0]) builds[0].level = 1;
        return { status: "legal", reasons: [] };
      },
    );
    expect(result.status).toBe("ready");
    if (result.status !== "ready") throw new Error("snapshot missing");
    const source = structuredClone(individual);
    source.build.level = 100;
    expect(result.snapshot.slots[0]?.level).toBe(50);
    result.snapshot.slots[0]?.moves.push(
      "changed" as (typeof individual.build.moves)[number],
    );
    expect(individual.build.moves).toEqual(["synthetic"]);
    for (const status of ["illegal", "unsupported", "unrestricted"]) {
      expect(
        captureParty(party, [individual], versions, () => ({
          status,
          reasons: ["拒否"],
        })),
      ).toEqual({
        status: "rejected",
        legality: { status, reasons: ["拒否"] },
      });
    }
    for (const key of ["rulesetId", "dataVersion", "engineVersion"]) {
      expect(() =>
        captureParty(
          party,
          [individual],
          { ...versions, [key]: "unknown" },
          () => ({ status: "legal", reasons: [] }),
        ),
      ).toThrow();
    }
  });
});
