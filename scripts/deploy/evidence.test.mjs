import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { verifyMain } from "../automation/gate.mjs";
import {
  createReleaseBundle,
  publishProductRelease,
  readReleaseBundle,
} from "./bundle.mjs";
import { collectMainEvidence } from "./evidence.mjs";
import { createProtectedDeploymentHost } from "./host.mjs";
import { publishVerifiedRelease } from "./publish.mjs";
import { publishTerraformRelease } from "./terraform.mjs";

const sha = "a".repeat(40);
function bundleInput(environment = "staging") {
  const prefix = `poke-ciel-${environment}-product`;
  const file = (path, text) => ({
    path,
    base64: Buffer.from(text).toString("base64"),
  });
  return {
    version: 1,
    sha,
    bindings: {
      environment,
      worker: prefix,
      database_id: "12345678-1234-4123-8123-123456789abc",
      data_bucket: `${prefix}-data`,
      backup: `${prefix}-backup`,
      origin: `https://${environment}.example.test`,
      discordClientId: "synthetic-discord",
      googleClientId: "synthetic-google",
    },
    modules: [file("worker.mjs", "export default {};")],
    assets: [
      file("index.html", "synthetic shell"),
      file("sw.js", "synthetic worker"),
      file("manifest.webmanifest", "{}"),
      file("assets/chunk.js", "synthetic chunk"),
    ],
  };
}

test("release bundle binds three environments to portable Worker and Assets bytes", () => {
  for (const environment of ["development", "staging", "production"]) {
    const input = bundleInput(environment);
    const bytes = createReleaseBundle(input);
    input.assets.reverse();
    assert.deepEqual(createReleaseBundle(input), bytes);
    const plan = readReleaseBundle(bytes, { environment, sha });
    assert.equal(plan.config.name, `poke-ciel-${environment}-product`);
    assert.equal(plan.config.main, "./modules/worker.mjs");
    assert.equal(plan.config.assets.directory, "./assets");
    assert.deepEqual(plan.config.assets.run_worker_first, ["/api", "/api/*"]);
    assert.equal(plan.config.d1_databases[0].migrations_dir, undefined);
    assert.equal(plan.assets.length, 4);
    assert.throws(() =>
      readReleaseBundle(bytes, { environment, sha: "b".repeat(40) }),
    );
    assert.throws(() => readReleaseBundle(bytes, { environment: "main", sha }));
  }
});

test("bundle refuses missing output, unsafe paths, duplicate files, secrets and unknown versions", () => {
  for (const edit of [
    (b) => {
      b.version = 2;
    },
    (b) => {
      b.sha = "main";
    },
    (b) => {
      b.bindings.AUTH_SECRET = "forbidden";
    },
    (b) => {
      b.bindings.worker = "shared";
    },
    (b) => {
      b.modules = [];
    },
    (b) => {
      b.assets.pop();
      b.assets.pop();
    },
    (b) => {
      b.modules[0].base64 = "";
    },
    (b) => {
      b.assets.push(b.assets[0]);
    },
    (b) => {
      b.assets[0].base64 = "invalid!";
    },
    (b) => {
      b.modules.push({ path: "worker.mjs/child", base64: "" });
    },
    (b) => {
      b.assets.push({ path: "INDEX.html", base64: "" });
    },
    (b) => {
      b.modules.push({ path: "WORKER.mjs/child", base64: "" });
    },
    ...[
      "../secret",
      "/absolute",
      ".env",
      "a//b",
      "a/./b",
      "a/../b",
      "a\\b",
      "a%2fb",
      "a/",
    ].map((path) => (b) => {
      b.assets[0].path = path;
    }),
  ]) {
    const input = bundleInput();
    edit(input);
    assert.throws(() => createReleaseBundle(input));
    assert.throws(() =>
      readReleaseBundle(Buffer.from(JSON.stringify(input)), {
        environment: "staging",
        sha,
      }),
    );
  }
  for (const bytes of [
    undefined,
    "json",
    Buffer.from([255]),
    Buffer.from("{}"),
  ])
    assert.throws(() =>
      readReleaseBundle(bytes, { environment: "staging", sha }),
    );
});
test("collector step names match mandatory commands in the repository workflow", () => {
  const workflow = readFileSync(
    new URL("../../.github/workflows/ci.yml", import.meta.url),
    "utf8",
  );
  assert.match(
    workflow,
    /- name: D1 integration\n\s+run: node --run test:d1\n/,
  );
  assert.match(
    workflow,
    /- name: Repository checks\n\s+run: make check-browser\n/,
  );
});
function fixture(edit = () => {}) {
  const run = {
    id: 12,
    workflow_id: 34,
    path: ".github/workflows/ci.yml",
    repository: { full_name: "t-syunya/poke-ciel" },
    head_repository: { full_name: "t-syunya/poke-ciel" },
    head_sha: sha,
    head_branch: "main",
    event: "push",
    status: "completed",
    conclusion: "success",
    run_attempt: 2,
  };
  const head = { ref: "refs/heads/main", object: { type: "commit", sha } };
  const replies = [
    head,
    { id: 34, path: run.path, name: "Checks", state: "active" },
    run,
    {
      total_count: 1,
      jobs: [
        {
          name: "check",
          run_id: 12,
          run_attempt: 2,
          head_sha: sha,
          status: "completed",
          conclusion: "success",
          steps: ["D1 integration", "Repository checks"].map((name) => ({
            name,
            status: "completed",
            conclusion: "success",
          })),
        },
      ],
    },
    structuredClone(run),
    structuredClone(head),
  ];
  edit(replies);
  const calls = [];
  return {
    calls,
    input: {
      runId: 12,
      expectedSha: sha,
      fetch: async (url, options) => {
        calls.push({ url, options });
        return { status: 200, json: async () => replies[calls.length - 1] };
      },
    },
  };
}

test("collects fixed workflow, exact attempt and main twice using only GET", async () => {
  const f = fixture();
  const result = await collectMainEvidence(f.input);
  assert.equal(verifyMain(result), true);
  assert.equal(result.runAttempt, 2);
  assert.equal(f.calls.length, 6);
  assert.ok(f.calls[3].url.endsWith("/12/attempts/2/jobs?per_page=100"));
  for (const { url, options } of f.calls) {
    assert.ok(
      url.startsWith("https://api.github.com/repos/t-syunya/poke-ciel/"),
    );
    assert.equal(options.method, "GET");
    assert.equal(options.redirect, "error");
  }
});

test("rejects substituted workflow/run, incomplete jobs and skipped steps", async () => {
  const mutations = [
    (r) => {
      r[1].id = 99;
    },
    (r) => {
      r[1].path = ".github/workflows/other.yml";
    },
    (r) => {
      r[1].state = "disabled_manually";
    },
    (r) => {
      r[2].head_repository.full_name = "other/repo";
    },
    (r) => {
      r[2].head_sha = "b".repeat(40);
    },
    (r) => {
      r[2].event = "pull_request";
    },
    (r) => {
      r[2].conclusion = "failure";
    },
    (r) => {
      r[2].run_attempt = 0;
    },
    (r) => {
      r[3].total_count = 101;
    },
    (r) => {
      r[3].jobs = [];
    },
    (r) => {
      r[3].jobs[0].run_attempt = 1;
    },
    (r) => {
      r[3].jobs[0].head_sha = "b".repeat(40);
    },
    (r) => {
      r[3].jobs[0].steps[0].conclusion = "skipped";
    },
    (r) => {
      r[3].jobs[0].steps.pop();
    },
  ];
  for (const edit of mutations)
    await assert.rejects(collectMainEvidence(fixture(edit).input), /untrusted/);
});

test("rejects main changes and reruns during collection", async () => {
  for (const edit of [
    (r) => {
      r[0].object.sha = "b".repeat(40);
    },
    (r) => {
      r[5].object.sha = "b".repeat(40);
    },
    (r) => {
      r[4].run_attempt = 3;
    },
    (r) => {
      r[4].status = "in_progress";
    },
  ])
    await assert.rejects(collectMainEvidence(fixture(edit).input));
});

test("invalid input never reads; HTTP errors and network failures propagate", async () => {
  for (const input of [
    { runId: 0 },
    { runId: 1.5 },
    { runId: Number.MAX_SAFE_INTEGER + 1 },
    { expectedSha: "main" },
    { fetch: undefined },
  ]) {
    const f = fixture();
    await assert.rejects(
      collectMainEvidence({ ...f.input, ...input }),
      /invalid/,
    );
    assert.equal(f.calls.length, 0);
  }
  for (const status of [302, 401, 403, 404, 429, 500])
    await assert.rejects(
      collectMainEvidence({
        ...fixture().input,
        fetch: async () => ({ status }),
      }),
      /evidence_read_failed/,
    );
  await assert.rejects(
    collectMainEvidence({
      ...fixture().input,
      fetch: async () => {
        throw new Error("offline");
      },
    }),
    /offline/,
  );
});

async function publisher(edit = () => {}) {
  const source = Buffer.from("synthetic immutable deployment artifact");
  const main = await collectMainEvidence(fixture().input);
  const evidence = {
    environment: "staging",
    approval: { approved: true, environment: "staging", sha, scope: "publish" },
    artifact: {
      sha,
      hash: createHash("sha256").update(source).digest("hex"),
    },
    main,
    checks: Object.fromEntries(
      [
        "unit",
        "types",
        "lint",
        "build",
        "d1",
        "browser",
        "oauth",
        "retention",
        "restore",
        "terraformPlan",
        "costReview",
      ].map((name) => [
        name,
        { sha, environment: "staging", status: "passed" },
      ]),
    ),
  };
  edit(evidence);
  const transport = fixture();
  const published = [];
  return {
    evidence,
    source,
    transport,
    published,
    input: {
      environment: "staging",
      expectedSha: sha,
      runId: 12,
      readEvidence: async () => evidence,
      readArtifact: async () => source,
      fetch: transport.input.fetch,
      publish: async (release) => {
        published.push(release);
        return "synthetic-result";
      },
    },
  };
}

async function terraformPublisher(t, environment = "staging") {
  const f = await publisher((evidence) => {
    evidence.environment = environment;
    evidence.approval.environment = environment;
    for (const check of Object.values(evidence.checks))
      check.environment = environment;
  });
  const artifact = createReleaseBundle(bundleInput(environment));
  f.evidence.artifact.hash = createHash("sha256")
    .update(artifact)
    .digest("hex");
  const directory = await mkdtemp(join(tmpdir(), "m03-terraform-publish-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  f.input.environment = environment;
  f.input.readArtifact = async () => artifact;
  f.input.directory = directory;
  f.input.plan = async () => ({ saved: "synthetic plan" });
  f.input.apply = () => {
    f.published.push("applied");
    return "synthetic apply";
  };
  return { ...f, artifact };
}

async function protectedHost(t, environment = "staging") {
  const f = await terraformPublisher(t, environment);
  const calls = [];
  const lease = {
    granted: true,
    environment,
    sha,
    runId: 12,
    readEvidence: f.input.readEvidence,
    readArtifact: f.input.readArtifact,
    plan: f.input.plan,
    apply: f.input.apply,
    release: async () => {
      calls.push("release");
      return true;
    },
  };
  const publish = createProtectedDeploymentHost({
    directory: f.input.directory,
    fetch: f.input.fetch,
    acquire: async (request) => {
      assert.ok(Object.isFrozen(request));
      calls.push(request);
      return lease;
    },
  });
  return {
    ...f,
    calls,
    lease,
    publish,
    request: { environment, sha, runId: 12 },
  };
}

test("protected host joins scoped grants to real staging, exact saved plan and final main verification", async (t) => {
  for (const environment of ["development", "staging", "production"]) {
    const f = await protectedHost(t, environment);
    const savedPlan = Object.freeze({ plan: "local verified plan handle" });
    f.lease.plan = async (release) => {
      assert.equal(f.transport.calls.length, 0);
      assert.equal(release.environment, environment);
      assert.equal(release.sha, sha);
      assert.equal(release.hash, f.evidence.artifact.hash);
      const variables = JSON.parse(await readFile(release.variablesFile));
      assert.equal(variables.environment, environment);
      assert.equal(
        createHash("sha256")
          .update(await readFile(variables.worker_bundle))
          .digest("hex"),
        variables.worker_bundle_sha256,
      );
      return savedPlan;
    };
    f.lease.apply = (release, plan) => {
      assert.equal(plan, savedPlan);
      assert.equal(f.transport.calls.length, 6);
      assert.equal(release.main.mainSha, sha);
      assert.equal(release.hash, f.evidence.artifact.hash);
      f.published.push("protected apply");
      return "local result";
    };
    assert.equal(await f.publish(f.request), "local result");
    assert.deepEqual(f.calls, [f.request, "release"]);
    assert.deepEqual(f.published, ["protected apply"]);
  }
});

test("host request cannot inject evidence, artifacts, transports or unscoped targets", async () => {
  let calls = 0;
  const publish = createProtectedDeploymentHost({
    directory: "/unused-local-staging",
    acquire: async () => calls++,
    fetch: async () => assert.fail("must not read GitHub"),
  });
  const request = { environment: "staging", sha, runId: 12 };
  for (const input of [
    null,
    {},
    { ...request, environment: "main" },
    { ...request, sha: "a" },
    { ...request, runId: 0 },
    ...["readEvidence", "readArtifact", "fetch", "plan", "apply"].map(
      (key) => ({ ...request, [key]: () => {} }),
    ),
  ])
    await assert.rejects(publish(input), /invalid_host_request/);
  assert.equal(calls, 0);
  assert.throws(
    () => createProtectedDeploymentHost({ directory: "relative" }),
    /invalid_deployment_host/,
  );
});

test("host denies mismatched or incomplete grants before artifact, staging or GitHub reads", async (t) => {
  for (const change of [
    { granted: false },
    { granted: "true" },
    { environment: "production" },
    { sha: "b".repeat(40) },
    { runId: 13 },
    { readEvidence: undefined },
    { plan: undefined },
    { apply: undefined },
  ]) {
    const f = await protectedHost(t);
    Object.assign(f.lease, change);
    f.lease.readArtifact = () => assert.fail("must not load artifact");
    await assert.rejects(f.publish(f.request), /host_grant_denied/);
    assert.equal(f.transport.calls.length, 0);
    assert.deepEqual(f.published, []);
    assert.equal(f.calls.at(-1), "release");
  }
});

test("host refuses revoked acceptance, swapped artifact and lost lease at dispatch", async (t) => {
  for (const failure of ["approval", "artifact", "lease"]) {
    const f = await protectedHost(t);
    if (failure === "approval")
      f.lease.plan = async () => {
        f.evidence.approval.approved = false;
        return { saved: true };
      };
    if (failure === "artifact")
      f.lease.readArtifact = async () => Buffer.from("substituted artifact");
    if (failure === "lease")
      f.lease.apply = () => {
        throw new Error("protected_lease_lost");
      };
    await assert.rejects(
      f.publish(f.request),
      /release_not_authorized|artifact_mismatch|protected_lease_lost/,
    );
    assert.deepEqual(f.published, []);
    assert.equal(f.calls.at(-1), "release");
  }
});

test("host retains serialization through release and reports uncertain apply and release independently", async (t) => {
  const f = await protectedHost(t);
  const applyError = new Error("apply acknowledgement lost");
  const releaseError = new Error("lease release failed");
  f.lease.apply = () => {
    throw applyError;
  };
  let beginRelease;
  const releasing = new Promise((resolve) => {
    beginRelease = resolve;
  });
  let finishRelease;
  f.lease.release = () => {
    beginRelease();
    return new Promise((_resolve, reject) => {
      finishRelease = () => reject(releaseError);
    });
  };
  const result = f.publish(f.request);
  const rejected = assert.rejects(result, (error) => {
    assert.ok(error instanceof AggregateError);
    assert.deepEqual(error.errors, [applyError, releaseError]);
    return true;
  });
  await releasing;
  await assert.rejects(f.publish(f.request), /host_publish_in_progress/);
  assert.equal(f.calls.length, 1);
  finishRelease();
  await rejected;
  // No automatic re-apply, rollback or resume after an uncertain outcome.
  assert.deepEqual(f.published, []);
});

test("host requires explicit release acknowledgement even after successful local apply", async (t) => {
  for (const acknowledgement of [undefined, null, false, "true", {}]) {
    const f = await protectedHost(t);
    f.lease.release = async () => acknowledgement;
    await assert.rejects(f.publish(f.request), /host_release_unconfirmed/);
    assert.deepEqual(f.published, ["applied"]);
    // A release failure cannot retry a potentially completed deployment.
    assert.equal(f.calls.length, 1);
  }
});

test("host snapshots its request and frees local admission after acquisition failure", async () => {
  let count = 0;
  const input = { environment: "staging", sha, runId: 12 };
  const publish = createProtectedDeploymentHost({
    directory: "/unused-local-staging",
    fetch: async () => assert.fail("must not read GitHub"),
    acquire: async (request) => {
      count++;
      input.environment = "production";
      input.sha = "b".repeat(40);
      await Promise.resolve();
      assert.equal(request.environment, "staging");
      assert.equal(request.sha, sha);
      throw new Error("protected source unavailable");
    },
  });
  for (let attempt = 0; attempt < 2; attempt++) {
    input.environment = "staging";
    input.sha = sha;
    await assert.rejects(publish(input), /protected source unavailable/);
  }
  assert.equal(count, 2);
});

test("Terraform publisher stages and plans before head collection, then dispatches the exact saved plan", async (t) => {
  for (const environment of ["development", "staging", "production"]) {
    const f = await terraformPublisher(t, environment);
    const savedPlan = Object.freeze({ id: Symbol("saved-plan") });
    let staged;
    f.input.plan = async (release) => {
      assert.equal(f.transport.calls.length, 0);
      staged = release;
      assert.deepEqual(
        await readFile(join(release.directory, "release.json")),
        f.artifact,
      );
      const vars = JSON.parse(await readFile(release.variablesFile, "utf8"));
      assert.equal(vars.environment, environment);
      assert.equal(release.sha, sha);
      return savedPlan;
    };
    f.input.apply = (release, plan) => {
      assert.equal(f.transport.calls.length, 6);
      assert.equal(plan, savedPlan);
      assert.equal(release.directory, staged.directory);
      assert.equal(release.variablesFile, staged.variablesFile);
      assert.equal(release.hash, f.evidence.artifact.hash);
      assert.equal(release.main.mainSha, sha);
      assert.deepEqual(release.artifact, f.artifact);
      return "synthetic apply";
    };
    assert.equal(await publishTerraformRelease(f.input), "synthetic apply");
  }
});

test("Terraform publisher never applies on preparation failure or a changed main", async (t) => {
  for (const mode of [
    "plan-error",
    "missing-plan",
    "changed-main",
    "apply-error",
  ]) {
    const f = await terraformPublisher(t);
    if (mode === "plan-error")
      f.input.plan = async () => {
        throw new Error("plan failed");
      };
    if (mode === "missing-plan") f.input.plan = async () => undefined;
    if (mode === "changed-main") {
      const transport = fixture((replies) => {
        replies[5].object.sha = "b".repeat(40);
      });
      f.input.fetch = transport.input.fetch;
    }
    if (mode === "apply-error")
      f.input.apply = () => {
        throw new Error("apply failed");
      };
    await assert.rejects(
      publishTerraformRelease(f.input),
      /plan failed|missing_terraform_plan|main_changed|apply failed/,
    );
    assert.equal(f.published.length, 0);
    if (["plan-error", "missing-plan"].includes(mode))
      assert.equal(f.transport.calls.length, 0);
    // Failure must release the environment lock; a new attempt can proceed.
    assert.equal(
      await publishTerraformRelease((await terraformPublisher(t)).input),
      "synthetic apply",
    );
  }
});

test("Terraform publisher rejects absent approval or mismatched artifact before staging/plan", async (t) => {
  for (const mode of ["approval", "hash", "bundle", "adapter"]) {
    const f = await terraformPublisher(t);
    let plans = 0;
    f.input.plan = async () => {
      plans++;
      return {};
    };
    if (mode === "approval") f.evidence.approval.approved = false;
    if (mode === "hash") f.evidence.artifact.hash = "c".repeat(64);
    if (mode === "bundle") {
      const bytes = Buffer.from("{}");
      f.input.readArtifact = async () => bytes;
      f.evidence.artifact.hash = createHash("sha256")
        .update(bytes)
        .digest("hex");
    }
    if (mode === "adapter") f.input.apply = undefined;
    await assert.rejects(publishTerraformRelease(f.input));
    assert.equal(plans, 0);
    assert.equal(f.published.length, 0);
    assert.equal(f.transport.calls.length, 0);
  }
});

test("preparation cannot mutate the hash-verified bytes passed to final publication", async () => {
  const f = await publisher();
  const handle = {};
  f.input.prepare = async (release) => {
    assert.equal(f.transport.calls.length, 0);
    release.artifact.fill(0);
    return handle;
  };
  f.input.publish = (release, prepared) => {
    assert.equal(prepared, handle);
    assert.deepEqual(release.artifact, f.source);
    assert.equal(f.transport.calls.length, 6);
  };
  await publishVerifiedRelease(f.input);
});

test("publisher revalidates approval, checks and artifact identity after preparation", async () => {
  const changes = [
    (e) => {
      e.approval.approved = false;
    },
    (e) => {
      e.approval.sha = "b".repeat(40);
    },
    (e) => {
      e.environment = "production";
    },
    (e) => {
      e.checks.retention.status = "failed";
    },
    (e) => {
      e.checks.restore.sha = "b".repeat(40);
    },
    (e) => {
      e.artifact.hash = "c".repeat(64);
    },
  ];
  for (const change of changes) {
    const f = await publisher();
    let reads = 0;
    f.input.readEvidence = async () => {
      reads++;
      return f.evidence;
    };
    f.input.prepare = async () => change(f.evidence);
    await assert.rejects(
      publishVerifiedRelease(f.input),
      /release_not_authorized/,
    );
    assert.equal(reads, 2);
    assert.equal(f.transport.calls.length, 0);
    assert.deepEqual(f.published, []);
  }
});

test("post-preparation evidence failure stops dispatch and releases the local environment lock", async () => {
  const f = await publisher();
  let reads = 0;
  f.input.readEvidence = async () => {
    if (++reads === 2) throw new Error("approval store unavailable");
    return f.evidence;
  };
  await assert.rejects(
    publishVerifiedRelease(f.input),
    /approval store unavailable/,
  );
  assert.equal(f.transport.calls.length, 0);
  assert.deepEqual(f.published, []);
  assert.equal(await publishVerifiedRelease(f.input), "synthetic-result");
  assert.equal(reads, 4);
  assert.equal(f.published.length, 1);
});

test("artifact loading cannot retain an approval revoked before dispatch without a prepare adapter", async () => {
  const f = await publisher();
  f.input.readArtifact = async () => {
    f.evidence.approval.approved = false;
    return f.source;
  };
  await assert.rejects(
    publishVerifiedRelease(f.input),
    /release_not_authorized/,
  );
  assert.equal(f.transport.calls.length, 0);
  assert.deepEqual(f.published, []);
});

test("Terraform publisher refuses apply when approval is revoked during saved-plan creation", async (t) => {
  for (const environment of ["development", "staging", "production"]) {
    const f = await terraformPublisher(t, environment);
    f.input.plan = async () => {
      f.evidence.approval.approved = false;
      return { saved: true };
    };
    await assert.rejects(
      publishTerraformRelease(f.input),
      /release_not_authorized/,
    );
    assert.equal(f.transport.calls.length, 0);
    assert.deepEqual(f.published, []);
  }
});

test("Terraform publisher holds the environment lock while a saved plan is pending", async (t) => {
  const f = await terraformPublisher(t);
  const entered = Promise.withResolvers();
  const finish = Promise.withResolvers();
  f.input.plan = async () => {
    entered.resolve();
    return finish.promise;
  };
  const first = publishTerraformRelease(f.input);
  await entered.promise;
  try {
    assert.equal(f.transport.calls.length, 0);
    await assert.rejects(
      publishTerraformRelease(f.input),
      /publish_in_progress/,
    );
    assert.equal(f.published.length, 0);
  } finally {
    finish.resolve({ saved: true });
    assert.equal(await first, "synthetic apply");
  }
  assert.equal(f.published.length, 1);
});

test("publisher rechecks CI and head after copying and hashing the exact artifact", async () => {
  const f = await publisher();
  const read = f.input.fetch;
  f.input.fetch = async (...args) => {
    f.source.fill(0);
    f.evidence.artifact.hash = "c".repeat(64);
    return read(...args);
  };
  assert.equal(await publishVerifiedRelease(f.input), "synthetic-result");
  assert.equal(f.transport.calls.length, 6);
  assert.equal(f.published.length, 1);
  assert.equal(
    f.published[0].artifact.toString(),
    "synthetic immutable deployment artifact",
  );
  assert.equal(f.published[0].sha, sha);
});

test("product publisher deploys only the hash-verified bundle after final head collection", async () => {
  const f = await publisher();
  const bytes = createReleaseBundle(bundleInput());
  f.evidence.artifact.hash = createHash("sha256").update(bytes).digest("hex");
  f.input.readArtifact = async () => bytes;
  let calls = 0;
  const result = await publishProductRelease({
    ...f.input,
    deploy(plan) {
      calls++;
      assert.equal(f.transport.calls.length, 6);
      assert.equal(plan.config.name, "poke-ciel-staging-product");
      assert.equal(plan.config.assets.directory, "./assets");
      assert.deepEqual(plan.artifact, bytes);
      assert.equal(plan.modules[0].path, "worker.mjs");
      return "synthetic deployment";
    },
  });
  assert.equal(result, "synthetic deployment");
  assert.equal(calls, 1);
  assert.equal(f.published.length, 0);
});

test("product publisher rejects a valid hash for wrong-environment or malformed bundles", async () => {
  for (const bytes of [
    createReleaseBundle(bundleInput("production")),
    createReleaseBundle({ ...bundleInput(), sha: "b".repeat(40) }),
    Buffer.from("not a bundle"),
  ]) {
    const f = await publisher();
    f.evidence.artifact.hash = createHash("sha256").update(bytes).digest("hex");
    let calls = 0;
    await assert.rejects(
      publishProductRelease({
        ...f.input,
        readArtifact: async () => bytes,
        deploy() {
          calls++;
        },
      }),
    );
    assert.equal(calls, 0);
  }
  const f = await publisher();
  await assert.rejects(
    publishProductRelease(f.input),
    /invalid_deploy_adapter/,
  );
  assert.equal(f.transport.calls.length, 0);
});

test("publisher rejects missing approval, failed acceptance and swapped bytes before any GET", async () => {
  for (const edit of [
    (e) => {
      e.approval.approved = false;
    },
    (e) => {
      e.approval.scope = "implement";
    },
    (e) => {
      e.environment = "production";
    },
    (e) => {
      e.checks.restore.status = "failed";
    },
    (e) => {
      e.artifact.hash = "c".repeat(64);
    },
  ]) {
    const f = await publisher(edit);
    await assert.rejects(publishVerifiedRelease(f.input));
    assert.equal(f.transport.calls.length, 0);
    assert.equal(f.published.length, 0);
  }
});

test("publisher fails closed on changed head, rerun, read errors and invalid bytes", async () => {
  for (const edit of [
    (r) => {
      r[5].object.sha = "b".repeat(40);
    },
    (r) => {
      r[4].run_attempt = 3;
    },
    (r) => {
      r[3].jobs[0].steps[0].conclusion = "failure";
    },
  ]) {
    const f = await publisher();
    f.input.fetch = fixture(edit).input.fetch;
    await assert.rejects(publishVerifiedRelease(f.input));
    assert.equal(f.published.length, 0);
  }
  for (const adapter of ["readEvidence", "readArtifact", "fetch"]) {
    const f = await publisher();
    f.input[adapter] = async () => {
      throw new Error("synthetic failure");
    };
    await assert.rejects(publishVerifiedRelease(f.input), /synthetic failure/);
    assert.equal(f.published.length, 0);
  }
  for (const bytes of [undefined, "text", new Uint8Array()]) {
    const f = await publisher();
    f.input.readArtifact = async () => bytes;
    await assert.rejects(publishVerifiedRelease(f.input), /invalid_artifact/);
    assert.equal(f.published.length, 0);
  }
});

test("publisher holds its local environment lock through publication and releases on failure", async () => {
  const f = await publisher();
  let release;
  let entered;
  const started = new Promise((resolve) => {
    entered = resolve;
  });
  f.input.publish = async () => {
    entered();
    await new Promise((resolve) => {
      release = resolve;
    });
    throw new Error("publish_failed");
  };
  const pending = publishVerifiedRelease(f.input);
  await started;
  const other = await publisher();
  await assert.rejects(
    publishVerifiedRelease(other.input),
    /publish_in_progress/,
  );
  assert.equal(other.transport.calls.length, 0);
  release();
  await assert.rejects(pending, /publish_failed/);
  assert.equal(await publishVerifiedRelease(other.input), "synthetic-result");
});

test("publisher validates target and required adapters before reading evidence", async () => {
  for (const invalid of [
    { environment: undefined },
    { environment: "main" },
    { expectedSha: "main" },
    { runId: 0 },
    { runId: 1.5 },
    { runId: Number.MAX_SAFE_INTEGER + 1 },
    ...["readEvidence", "readArtifact", "fetch", "publish"].map((key) => ({
      [key]: undefined,
    })),
  ]) {
    const f = await publisher();
    let reads = 0;
    f.input.readEvidence = async () => {
      reads++;
      return f.evidence;
    };
    await assert.rejects(
      publishVerifiedRelease({ ...f.input, ...invalid }),
      /invalid_publish_request/,
    );
    assert.equal(reads, 0);
    assert.equal(f.transport.calls.length, 0);
    assert.equal(f.published.length, 0);
  }
});
