import assert from "node:assert/strict";
import { test } from "node:test";
import { cutoverRestoredDatabase } from "../../packages/database/src/cutover.mjs";

function fixture(environment = "development") {
  const calls = [];
  const tombstone = { id: "r", owner_id: "u", revision: 2, deleted_at: 10 };
  const database = (name) => ({
    prepare(query) {
      return query;
    },
    async batch(queries) {
      if (queries.length === 2)
        return [
          {
            success: true,
            results: [{ user_id: "u", status: "approved", role: "admin" }],
          },
          {
            success: true,
            results: [{ id: "u", providerId: "google", accountId: "oauth-u" }],
          },
        ];
      calls.push(name);
      return [{ success: true, results: [{ ...tombstone }] }];
    },
  });
  const fence = Object.fromEntries(
    ["stop", "drain", "assertStopped", "switch", "resume", "release"].map(
      (name) => [
        name,
        async () => {
          calls.push(name);
          return true;
        },
      ],
    ),
  );
  const request = {
    environment,
    currentDb: database("authority"),
    restoredDb: database("restored"),
    async acquire(input) {
      assert.equal(Object.isFrozen(input), true);
      assert.equal(input.currentDb, request.currentDb);
      calls.push("acquire");
      return fence;
    },
  };
  return { calls, fence, request };
}

test("cutover stops and drains both DBs before final tombstone reads and switch", async () => {
  for (const environment of ["development", "staging", "production"]) {
    const { request, calls } = fixture(environment);
    assert.deepEqual(await cutoverRestoredDatabase(request), {
      environment,
      switched: true,
    });
    assert.deepEqual(calls, [
      "acquire",
      "stop",
      "drain",
      "assertStopped",
      "restored",
      "authority",
      "assertStopped",
      "switch",
      "resume",
      "release",
    ]);
  }
});

test("missing or stale tombstones leave maintenance in place without switch", async () => {
  for (const rows of [
    [],
    [{ id: "r", owner_id: "u", revision: 1, deleted_at: null }],
  ]) {
    const { request, calls } = fixture();
    request.restoredDb.batch = async () => [{ success: true, results: rows }];
    await assert.rejects(cutoverRestoredDatabase(request), /restore_tombstone/);
    assert.equal(calls.includes("switch"), false);
    assert.equal(calls.includes("resume"), false);
    assert.equal(calls.at(-1), "release");
  }
});

test("every uncertain host phase fails closed; switch failure never resumes", async () => {
  for (const phase of ["stop", "drain", "assertStopped", "switch", "resume"]) {
    for (const outcome of [
      undefined,
      false,
      "true",
      new Error("host failure"),
    ]) {
      const { request, fence, calls } = fixture();
      fence[phase] = async () => {
        calls.push(phase);
        if (outcome instanceof Error) throw outcome;
        return outcome;
      };
      await assert.rejects(cutoverRestoredDatabase(request));
      assert.equal(calls.at(-1), "release");
      if (phase !== "resume") assert.equal(calls.includes("resume"), false);
      if (!["switch", "resume"].includes(phase))
        assert.equal(calls.includes("switch"), false);
      // All failed paths release local serialization for explicit recovery.
      await cutoverRestoredDatabase(fixture().request);
    }
  }
});

test("fence loss during tombstone reads blocks switch", async () => {
  const { request, fence, calls } = fixture();
  let checks = 0;
  fence.assertStopped = async () => ++checks === 1;
  await assert.rejects(cutoverRestoredDatabase(request), /cutover_fence_lost/);
  assert.equal(checks, 2);
  assert.equal(calls.includes("authority"), true);
  assert.equal(calls.includes("switch"), false);
  assert.equal(calls.includes("resume"), false);
});

test("unacknowledged D1 reads leave maintenance in place without switching", async () => {
  for (const binding of ["currentDb", "restoredDb"]) {
    for (const success of [undefined, null, false, 1, "true"]) {
      const { request, calls } = fixture();
      request[binding].batch = async () => [{ success, results: [] }];
      await assert.rejects(
        cutoverRestoredDatabase(request),
        /restore_(target|authority)_read_failed/,
      );
      assert.equal(calls.includes("stop"), true);
      assert.equal(calls.includes("drain"), true);
      assert.equal(calls.includes("switch"), false);
      assert.equal(calls.includes("resume"), false);
      assert.equal(calls.at(-1), "release");
    }
  }
});

test("release failure is reported, preserves the initial failure, and frees local lock", async () => {
  for (const failedStop of [false, true]) {
    const { request, fence } = fixture();
    const stopError = new Error("stop failed");
    const releaseError = new Error("release failed");
    if (failedStop)
      fence.stop = async () => {
        throw stopError;
      };
    fence.release = async () => {
      throw releaseError;
    };
    await assert.rejects(cutoverRestoredDatabase(request), (error) => {
      if (failedStop) assert.deepEqual(error.errors, [stopError, releaseError]);
      else assert.equal(error, releaseError);
      return true;
    });
    await cutoverRestoredDatabase(fixture().request);
  }
});

test("parallel same-environment cutover is refused until release finishes", async () => {
  const { request, fence } = fixture();
  let finish;
  let releasing;
  const entered = new Promise((resolve) => {
    releasing = resolve;
  });
  fence.release = () => {
    releasing();
    return new Promise((resolve) => {
      finish = resolve;
    });
  };
  const first = cutoverRestoredDatabase(request);
  await entered;
  await assert.rejects(cutoverRestoredDatabase(request), /cutover_in_progress/);
  await cutoverRestoredDatabase(fixture("staging").request);
  finish(true);
  await first;
  fence.release = async () => true;
  await cutoverRestoredDatabase(request);
});

test("invalid requests and fences never stop or switch a database", async () => {
  const { request, calls } = fixture();
  for (const change of [
    { environment: "preview" },
    { currentDb: null },
    { restoredDb: request.currentDb },
    { acquire: undefined },
  ])
    await assert.rejects(
      cutoverRestoredDatabase({ ...request, ...change }),
      /invalid_cutover_request/,
    );
  assert.deepEqual(calls, []);
  for (const value of [null, {}, { ...fixture().fence, drain: undefined }])
    await assert.rejects(
      cutoverRestoredDatabase({ ...request, acquire: async () => value }),
      /invalid_cutover_fence/,
    );
  await assert.rejects(
    cutoverRestoredDatabase({
      ...request,
      acquire: async () => {
        throw new Error("unauthorized");
      },
    }),
    /unauthorized/,
  );
  await cutoverRestoredDatabase(request);
});

test("access revocations and role changes refuse switch and resume", async () => {
  for (const access of [
    [],
    [{ user_id: "u", status: "suspended", role: "admin" }],
    [{ user_id: "u", status: "approved", role: "member" }],
  ]) {
    const { request, calls } = fixture();
    const batch = request.currentDb.batch;
    request.currentDb.batch = async (queries) => {
      const results = await batch(queries);
      if (queries.length === 2) results[0].results = access;
      return results;
    };
    await assert.rejects(
      cutoverRestoredDatabase(request),
      /cutover_access_mismatch/,
    );
    assert.equal(calls.includes("switch"), false);
    assert.equal(calls.includes("resume"), false);
  }
});

test("missing, unsupported or mismatched OAuth identities refuse cutover", async () => {
  for (const account of [
    { id: "u", providerId: null, accountId: null },
    { id: "u", providerId: "credential", accountId: "oauth-u" },
    { id: "u", providerId: "google", accountId: "other-user" },
  ]) {
    const { request, calls } = fixture();
    const batch = request.restoredDb.batch;
    request.restoredDb.batch = async (queries) => {
      const results = await batch(queries);
      if (queries.length === 2) results[1].results = [account];
      return results;
    };
    await assert.rejects(
      cutoverRestoredDatabase(request),
      /cutover_authentication_unverified/,
    );
    assert.equal(calls.includes("switch"), false);
    assert.equal(calls.includes("resume"), false);
  }
});

test("uncertain identity reads refuse switch and resume", async () => {
  for (const binding of ["currentDb", "restoredDb"]) {
    const { request, calls } = fixture();
    const batch = request[binding].batch;
    request[binding].batch = async (queries) =>
      queries.length === 2 ? [{ success: false, results: [] }] : batch(queries);
    await assert.rejects(
      cutoverRestoredDatabase(request),
      /cutover_identity_read_failed/,
    );
    assert.equal(calls.includes("switch"), false);
    assert.equal(calls.includes("resume"), false);
  }
});
