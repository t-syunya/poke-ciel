import { describe, expect, it } from "vitest";
import {
  type BattleMetaReference,
  canReadReference,
  planMetaRetention,
  referenceExpiry,
} from "../packages/meta/src/retention";

const DAY = 86_400_000;
const ref: BattleMetaReference = {
  battleId: "battle-a",
  objectId: "shared",
  lastManualEditAt: 0,
  finishedAt: DAY,
};

describe("M06 private reference retention policy", () => {
  it("rejects inconsistent battle lifetimes instead of pruning a partial inventory", () => {
    const second = { ...ref, objectId: "second" };
    const options = {
      now: 8 * DAY,
      current: null,
      previous: null,
      objects: ["shared", "second", "orphan"],
      references: [ref, second],
    };
    expect(planMetaRetention(options).expiredReferences).toEqual([ref, second]);
    for (const changed of [
      { ...second, lastManualEditAt: 1 },
      { ...second, finishedAt: 2 * DAY },
      { ...second, finishedAt: null },
    ]) {
      const inventory = { ...options, references: [ref, changed] };
      const before = structuredClone(inventory);
      expect(() => planMetaRetention(inventory)).toThrow(
        "conflicting battle reference dates",
      );
      expect(inventory).toEqual(before);
      expect(() =>
        planMetaRetention({ ...inventory, references: [changed, ref] }),
      ).toThrow("conflicting battle reference dates");
    }
  });

  it("rejects future finish times before reading or planning cleanup", () => {
    expect(canReadReference(ref, DAY - 1)).toBe(false);
    expect(canReadReference(ref, DAY)).toBe(true);
    const options = {
      now: DAY - 1,
      current: null,
      previous: null,
      objects: ["shared", "orphan"],
      references: [ref],
    };
    expect(() => planMetaRetention(options)).toThrow("future finish");
    expect(options.references).toEqual([ref]);
    expect(options.objects).toEqual(["shared", "orphan"]);
  });

  it("refuses reads at the seven-day UTC boundary before cleanup", () => {
    expect(referenceExpiry(ref)).toBe(8 * DAY);
    expect(canReadReference(ref, 8 * DAY - 1)).toBe(true);
    expect(canReadReference(ref, 8 * DAY)).toBe(false);
    expect(canReadReference(ref, 8 * DAY + 1)).toBe(false);
  });

  it("applies abandonment after thirty days and cannot extend it by late finish", () => {
    const abandoned = { ...ref, finishedAt: null };
    expect(referenceExpiry(abandoned)).toBe(37 * DAY);
    expect(canReadReference(abandoned, 30 * DAY)).toBe(true);
    expect(canReadReference(abandoned, 37 * DAY - 1)).toBe(true);
    expect(canReadReference(abandoned, 37 * DAY)).toBe(false);
    expect(() => referenceExpiry({ ...ref, finishedAt: 40 * DAY })).toThrow(
      "finish order",
    );
  });

  it("protects shared objects only for live references and latest plus previous", () => {
    const live = { ...ref, battleId: "battle-b", finishedAt: 2 * DAY };
    const options = {
      now: 8 * DAY,
      current: "latest",
      previous: "previous",
      objects: ["orphan", "latest", "shared", "previous", "orphan"],
      references: [ref, live],
    };
    expect(planMetaRetention(options)).toEqual({
      expiredReferences: [ref],
      unreferencedObjects: ["orphan"],
    });
    expect(canReadReference(ref, options.now)).toBe(false);
    expect(canReadReference(live, options.now)).toBe(true);
    expect(planMetaRetention({ ...options, now: 9 * DAY })).toEqual({
      expiredReferences: [ref, live],
      unreferencedObjects: ["orphan", "shared"],
    });
    expect(options.references).toEqual([ref, live]);
  });

  it("does not revive expired references on restore even if object is latest", () => {
    const restored = structuredClone(ref);
    expect(canReadReference(restored, 20 * DAY)).toBe(false);
    expect(
      planMetaRetention({
        now: 20 * DAY,
        current: ref.objectId,
        previous: null,
        objects: [ref.objectId],
        references: [restored],
      }),
    ).toEqual({ expiredReferences: [ref], unreferencedObjects: [] });
  });

  it("rejects invalid dates and ambiguous inventories before producing candidates", () => {
    for (const value of [-1, NaN, Infinity, 0.5, Number.MAX_SAFE_INTEGER]) {
      expect(() =>
        referenceExpiry({ ...ref, lastManualEditAt: value }),
      ).toThrow();
    }
    expect(() =>
      referenceExpiry({ ...ref, lastManualEditAt: 2 * DAY }),
    ).toThrow();
    expect(() => canReadReference(ref, NaN)).toThrow();
    const options = {
      now: DAY,
      current: null,
      previous: null,
      objects: ["shared"],
      references: [ref, ref],
    };
    expect(() => planMetaRetention(options)).toThrow("duplicate");
    expect(() =>
      planMetaRetention({
        ...options,
        references: [{ ...ref, lastManualEditAt: DAY + 1 }],
      }),
    ).toThrow("future");
  });
});
