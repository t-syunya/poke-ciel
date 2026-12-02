import assert from "node:assert/strict";
import test from "node:test";
import { verify, verifyMain } from "./gate.mjs";

const sha = "a".repeat(40);
const good = {
  repository: "t-syunya/poke-ciel",
  headRepository: "t-syunya/poke-ciel",
  approved: true,
  label: "agent:autopilot",
  base: "main",
  draft: false,
  state: "OPEN",
  mergeable: "MERGEABLE",
  mergeStateStatus: "CLEAN",
  reviewDecision: "APPROVED",
  protected: true,
  strict: true,
  enforceAdmins: true,
  permission: "WRITE",
  allowSquashMerge: true,
  method: "squash",
  headSha: sha,
  checks: [
    {
      name: "check",
      sha,
      app: "github-actions",
      status: "completed",
      conclusion: "success",
    },
  ],
};
test("approved PokéCiel evidence passes; every missing field stops", () => {
  assert.equal(verify(good), true);
  for (const key of Object.keys(good)) {
    const changed = structuredClone(good);
    delete changed[key];
    assert.equal(verify(changed), false, key);
  }
});
for (const permission of ["WRITE", "MAINTAIN", "ADMIN"]) {
  test(`accepts ${permission} only with admin protection enforced`, () => {
    assert.equal(verify({ ...good, permission }), true);
    assert.equal(verify({ ...good, permission, enforceAdmins: false }), false);
  });
}
for (const [key, values] of Object.entries({
  repository: ["other/repo"],
  headRepository: ["fork/poke-ciel"],
  label: ["agent:auto"],
  base: ["develop"],
  approved: [false],
  draft: [true],
  mergeable: ["CONFLICTING", "UNKNOWN"],
  mergeStateStatus: ["BEHIND", "BLOCKED"],
  permission: ["READ", "TRIAGE", "UNKNOWN"],
  method: ["rebase", "merge"],
  protected: [false],
  strict: [false],
  reviewDecision: ["REVIEW_REQUIRED", "CHANGES_REQUESTED"],
  headSha: ["", "abc"],
})) {
  test(`stops invalid ${key}`, () => {
    for (const value of values)
      assert.equal(verify({ ...good, [key]: value }), false);
  });
}
test("missing, stale, pending, failed, skipped or spoofed checks stop", () => {
  assert.equal(verify({ ...good, checks: [] }), false);
  for (const checks of [
    null,
    {},
    [null],
    [undefined],
    [good.checks[0], null],
  ]) {
    assert.equal(verify({ ...good, checks }), false);
  }
  for (const change of [
    { sha: "b".repeat(40) },
    { name: "other" },
    { status: "in_progress" },
    { app: "other" },
    ...["failure", "cancelled", "skipped", "neutral", "timed_out"].map(
      (conclusion) => ({ conclusion }),
    ),
  ]) {
    assert.equal(
      verify({ ...good, checks: [{ ...good.checks[0], ...change }] }),
      false,
    );
  }
});
test("main requires successful push CI on the merged SHA; missing evidence stops", () => {
  const main = {
    repository: good.repository,
    mergeSha: sha,
    mainSha: sha,
    runSha: sha,
    event: "push",
    branch: "main",
    workflow: "Checks",
    check: "check",
    status: "completed",
    conclusion: "success",
  };
  assert.equal(verifyMain(main), true);
  for (const key of Object.keys(main)) {
    assert.equal(verifyMain({ ...main, [key]: "invalid" }), false, key);
  }
  for (const value of [undefined, null, {}]) {
    assert.equal(verify(value), false);
    assert.equal(verifyMain(value), false);
  }
});
