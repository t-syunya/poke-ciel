import assert from "node:assert/strict";
import { test } from "node:test";
import {
  ABANDONED_MS,
  mayRestoreTemporary,
  sweepTemporary,
  TEMPORARY_MS,
  temporaryLifetime,
} from "../../packages/storage/src/retention.mjs";

const active = {
  id: "battle",
  ownerId: "owner",
  revision: 0,
  lastAcceptedEditAt: 1000,
  finishedAt: null,
  deletedAt: null,
};

test("UTC abandonment and seven-day expiry include exact boundaries without cron", () => {
  const end = 1000 + ABANDONED_MS;
  assert.equal(temporaryLifetime(active, end - 1).editable, true);
  for (const now of [end, end + 1]) {
    const state = temporaryLifetime(active, now);
    assert.equal(state.editable, false);
    assert.equal(state.abandoned, true);
    assert.equal(state.finishedAt, end);
  }
  const finished = { ...active, finishedAt: 2000 };
  for (const record of [active, finished]) {
    const expiry = temporaryLifetime(record, 0).expiresAt;
    assert.equal(temporaryLifetime(record, expiry - 1).expired, false);
    assert.equal(temporaryLifetime(record, expiry).expired, true);
    assert.equal(temporaryLifetime(record, expiry + 1).expired, true);
    // Read/retry/sweep time cannot move the deadline.
    assert.equal(temporaryLifetime(record, expiry + 1).expiresAt, expiry);
  }
});

test("invalid times and overflow fail closed", () => {
  for (const time of [NaN, Infinity, -1, 0.5, Number.MAX_SAFE_INTEGER])
    assert.throws(() =>
      temporaryLifetime({ ...active, lastAcceptedEditAt: time }, 1000),
    );
  assert.throws(() => temporaryLifetime(active, NaN));
  assert.throws(() => temporaryLifetime({ ...active, finishedAt: 999 }, 1000));
  assert.throws(() =>
    temporaryLifetime({ ...active, finishedAt: 1001 + ABANDONED_MS }, 1000),
  );
});

test("restore requires live authority and cannot extend expiry or resurrect tombstones", () => {
  const authority = { ...active, finishedAt: 2000 };
  const expiry = 2000 + TEMPORARY_MS;
  assert.equal(mayRestoreTemporary(authority, authority, expiry - 1), true);
  assert.equal(mayRestoreTemporary(authority, authority, expiry), false);
  assert.equal(mayRestoreTemporary(authority, null, 2000), false);
  assert.equal(
    mayRestoreTemporary(authority, { ...authority, deletedAt: 2000 }, 2000),
    false,
  );
  for (const change of [
    { ownerId: "other" },
    { id: "new" },
    { revision: 1 },
    { finishedAt: null },
    { finishedAt: 3000 },
    { lastAcceptedEditAt: 2000 },
    { deletedAt: 2000 },
    { deletedAt: undefined },
  ])
    assert.equal(
      mayRestoreTemporary({ ...authority, ...change }, authority, 2000),
      false,
    );
});

test("restore rejects absent snapshots and malformed matching identities", () => {
  for (const snapshot of [null, undefined, {}, { ...active, deletedAt: 0 }])
    assert.equal(mayRestoreTemporary(snapshot, active, 2000), false);
  for (const change of [
    { id: "" },
    { id: undefined },
    { id: 1 },
    { ownerId: "" },
    { ownerId: undefined },
    { ownerId: 1 },
    { revision: -1 },
    { revision: Number.MAX_SAFE_INTEGER + 1 },
  ]) {
    const malformed = { ...active, ...change };
    assert.equal(mayRestoreTemporary(malformed, malformed, 2000), false);
  }
  const maximumRevision = { ...active, revision: Number.MAX_SAFE_INTEGER };
  assert.equal(
    mayRestoreTemporary(maximumRevision, maximumRevision, 2000),
    false,
  );
});

test("restore reserves one safe revision increment without changing the source", () => {
  for (const revision of [0, Number.MAX_SAFE_INTEGER - 1]) {
    const record = { ...active, revision };
    const original = structuredClone(record);
    assert.equal(mayRestoreTemporary(record, record, 2000), true);
    assert.deepEqual(record, original);
  }
});

test("restore rejects future authoritative edits and finishes without rejecting abandonment forecasts", () => {
  for (const record of [active, { ...active, finishedAt: 2000 }]) {
    const acceptedAt = record.finishedAt ?? record.lastAcceptedEditAt;
    const original = structuredClone(record);
    assert.equal(mayRestoreTemporary(record, record, acceptedAt - 1), false);
    assert.equal(mayRestoreTemporary(record, record, acceptedAt), true);
    assert.equal(mayRestoreTemporary(record, record, acceptedAt + 1), true);
    const expiry = temporaryLifetime(record, acceptedAt).expiresAt;
    assert.equal(mayRestoreTemporary(record, record, expiry - 1), true);
    assert.equal(mayRestoreTemporary(record, record, expiry), false);
    assert.deepEqual(record, original);
  }
  const futureEdit = { ...active, lastAcceptedEditAt: 2001 };
  assert.equal(mayRestoreTemporary(futureEdit, futureEdit, 2000), false);
  // The computed abandonment deadline is expected to be in the future.
  assert.equal(mayRestoreTemporary(active, active, 1000), true);
});

test("sweep selects expired metadata, preserves live records and propagates adapter failure", async () => {
  const records = [
    { ...active, id: "expired", finishedAt: 2000 },
    { ...active, id: "live", finishedAt: 2001 },
  ];
  const calls = [];
  const store = {
    async *listMetadata() {
      yield* records;
    },
    async expire(record, lifetime, now) {
      calls.push({ record, lifetime, now });
      return true;
    },
  };
  assert.deepEqual(await sweepTemporary(store, 2000 + TEMPORARY_MS), {
    expired: 1,
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].record.id, "expired");
  store.expire = async () => {
    throw new Error("storage unavailable");
  };
  await assert.rejects(sweepTemporary(store, 2000 + TEMPORARY_MS));
});

test("sweep requires explicit CAS results and stops on malformed cleanup responses", async () => {
  for (const result of [
    undefined,
    null,
    0,
    1,
    "true",
    {},
    { success: false },
  ]) {
    const calls = [];
    const store = {
      async *listMetadata() {
        yield { ...active, id: "first", finishedAt: 2000 };
        yield { ...active, id: "second", finishedAt: 2000 };
      },
      async expire(record) {
        calls.push(record.id);
        return result;
      },
    };
    await assert.rejects(
      sweepTemporary(store, 2000 + TEMPORARY_MS),
      /invalid temporary cleanup result/,
    );
    assert.deepEqual(calls, ["first"]);
  }
  for (const result of [true, false]) {
    const store = {
      async *listMetadata() {
        yield { ...active, finishedAt: 2000 };
      },
      async expire() {
        return result;
      },
    };
    assert.deepEqual(await sweepTemporary(store, 2000 + TEMPORARY_MS), {
      expired: Number(result),
    });
  }
});
