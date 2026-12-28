import assert from "node:assert/strict";
import { test } from "node:test";
import { DAY, expiresAt, r2StandardCost, restoreSnapshot } from "./model.mjs";

const finishedAt = Date.UTC(2026, 10, 1);
function fixture() {
  return {
    version: 1,
    battles: [{ id: "synthetic", finishedAt, revealed: "long-lived" }],
    temporary: [
      {
        battleId: "synthetic",
        expiresAt: expiresAt(finishedAt),
        objectKey: "synthetic-meta",
      },
    ],
    objects: { "synthetic-meta": { source: "synthetic" } },
  };
}

test("restore preserves live references and does not mutate the backup", () => {
  const input = fixture();
  const restored = restoreSnapshot(input, finishedAt + 7 * DAY - 1);
  assert.deepEqual(restored, input);
  restored.objects["synthetic-meta"].source = "changed";
  assert.equal(input.objects["synthetic-meta"].source, "synthetic");
});

test("exact expiry and late restore purge temporary data but retain revealed facts", () => {
  for (const now of [finishedAt + 7 * DAY, finishedAt + 30 * DAY]) {
    const restored = restoreSnapshot(fixture(), now);
    assert.deepEqual(restored.temporary, []);
    assert.deepEqual(restored.objects, {});
    assert.equal(restored.battles[0].revealed, "long-lived");
    assert.deepEqual(restoreSnapshot(restored, now), restored);
  }
});

test("同じスナップショットで期限到達した一時情報だけを除外し、共有参照と長期データを保持する", () => {
  const liveFinishedAt = finishedAt + DAY;
  const sharedKey = "shared-meta";
  const input = {
    version: 1,
    battles: [
      { id: "expired", finishedAt, revealed: "long-lived" },
      { id: "expired-shared", finishedAt, revealed: "long-lived" },
      { id: "live", finishedAt: liveFinishedAt, revealed: "live" },
    ],
    temporary: [
      {
        battleId: "expired",
        expiresAt: expiresAt(finishedAt),
        objectKey: "expired-only",
      },
      {
        battleId: "expired-shared",
        expiresAt: expiresAt(finishedAt),
        objectKey: sharedKey,
      },
      {
        battleId: "live",
        expiresAt: expiresAt(liveFinishedAt),
        objectKey: sharedKey,
      },
    ],
    objects: {
      "expired-only": { source: "expired-only" },
      [sharedKey]: { source: "shared" },
    },
  };

  const restored = restoreSnapshot(input, expiresAt(finishedAt));
  assert.deepEqual(restored.battles, input.battles);
  assert.deepEqual(restored.temporary, [input.temporary[2]]);
  assert.deepEqual(restored.objects, { [sharedKey]: input.objects[sharedKey] });
});

test("期限切れの参照欠損は無視し、生存参照の欠損は失敗する", () => {
  const expired = fixture();
  expired.objects = {};
  const original = structuredClone(expired);
  const restored = restoreSnapshot(expired, expiresAt(finishedAt));
  assert.deepEqual(restored.battles, expired.battles);
  assert.deepEqual(restored.temporary, []);
  assert.deepEqual(restored.objects, {});
  assert.deepEqual(expired, original);

  const live = fixture();
  live.battles[0].finishedAt = finishedAt + DAY;
  live.temporary[0].expiresAt = expiresAt(finishedAt + DAY);
  live.objects = {};
  assert.throws(
    () => restoreSnapshot(live, expiresAt(finishedAt)),
    /missing R2 object/,
  );
});

test("restore fails closed on corrupt version, expiry, orphan and missing object", () => {
  const version = fixture();
  version.version = 2;
  const expiry = fixture();
  expiry.temporary[0].expiresAt += 1;
  const orphan = fixture();
  orphan.temporary[0].battleId = "absent";
  const missing = fixture();
  missing.objects = {};
  const duplicate = fixture();
  duplicate.battles.push(duplicate.battles[0]);
  for (const input of [version, expiry, orphan, missing, duplicate]) {
    assert.throws(() => restoreSnapshot(input, finishedAt));
  }
  for (const invalid of [-1, NaN, Infinity, 0.5, Number.MAX_SAFE_INTEGER]) {
    assert.throws(() => expiresAt(invalid));
  }
});

test("R2 free boundaries, billing rounding, official storage example and invalid usage", () => {
  assert.equal(r2StandardCost(10, 1_000_000, 10_000_000), 0);
  assert.equal(r2StandardCost(10.1, 1_000_001, 10_000_001), 4.875);
  assert.equal(r2StandardCost(1000, 1000, 1_000_000), 14.85);
  for (const invalid of [-1, NaN, Infinity]) {
    assert.throws(() => r2StandardCost(invalid, 0, 0));
    assert.throws(() => r2StandardCost(0, invalid, 0));
    assert.throws(() => r2StandardCost(0, 0, invalid));
  }
});
