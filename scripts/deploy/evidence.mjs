const repository = "t-syunya/poke-ciel";
const shaPattern = /^[a-f0-9]{40}$/;

// Read-only collection. Call only with an operator-authorized GitHub transport.
// This does not grant publication approval or attest external acceptance checks.
export async function collectMainEvidence({ runId, expectedSha, fetch: read }) {
  if (
    !Number.isSafeInteger(runId) ||
    runId < 1 ||
    !shaPattern.test(expectedSha ?? "") ||
    typeof read !== "function"
  )
    throw new Error("invalid_evidence_request");
  async function get(path) {
    const response = await read(
      `https://api.github.com/repos/${repository}${path}`,
      {
        method: "GET",
        redirect: "error",
        headers: {
          Accept: "application/vnd.github+json",
          "X-GitHub-Api-Version": "2022-11-28",
        },
      },
    );
    if (response.status !== 200) throw new Error("evidence_read_failed");
    return response.json();
  }
  async function checkHead() {
    const branch = await get("/git/ref/heads/main");
    if (
      branch.ref !== "refs/heads/main" ||
      branch.object?.type !== "commit" ||
      branch.object.sha !== expectedSha
    )
      throw new Error("main_changed");
  }
  await checkHead();
  const workflow = await get("/actions/workflows/ci.yml");
  if (
    !Number.isSafeInteger(workflow.id) ||
    workflow.id < 1 ||
    workflow.path !== ".github/workflows/ci.yml" ||
    workflow.name !== "Checks" ||
    workflow.state !== "active"
  )
    throw new Error("untrusted_workflow");
  function checkRun(run) {
    if (
      run.id !== runId ||
      run.workflow_id !== workflow.id ||
      run.path !== ".github/workflows/ci.yml" ||
      run.repository?.full_name !== repository ||
      run.head_repository?.full_name !== repository ||
      run.head_sha !== expectedSha ||
      run.head_branch !== "main" ||
      run.event !== "push" ||
      run.status !== "completed" ||
      run.conclusion !== "success" ||
      !Number.isSafeInteger(run.run_attempt) ||
      run.run_attempt < 1
    )
      throw new Error("untrusted_run");
  }
  const run = await get(`/actions/runs/${runId}`);
  checkRun(run);
  const jobs = await get(
    `/actions/runs/${runId}/attempts/${run.run_attempt}/jobs?per_page=100`,
  );
  // The fixed workflow has one job. Reject incomplete/paginated or expanded
  // results until the collector has been reviewed alongside workflow changes.
  const job = jobs.jobs?.[0];
  if (
    jobs.total_count !== 1 ||
    jobs.jobs?.length !== 1 ||
    job.name !== "check" ||
    job.run_id !== runId ||
    job.run_attempt !== run.run_attempt ||
    job.head_sha !== expectedSha ||
    job.status !== "completed" ||
    job.conclusion !== "success" ||
    !Array.isArray(job.steps) ||
    !["D1 integration", "Repository checks"].every(
      (name) =>
        job.steps.filter(
          (step) =>
            step.name === name &&
            step.status === "completed" &&
            step.conclusion === "success",
        ).length === 1,
    )
  )
    throw new Error("untrusted_jobs");
  const latest = await get(`/actions/runs/${runId}`);
  checkRun(latest);
  if (latest.run_attempt !== run.run_attempt) throw new Error("run_changed");
  await checkHead();
  return {
    repository,
    mergeSha: expectedSha,
    mainSha: expectedSha,
    runSha: expectedSha,
    event: "push",
    branch: "main",
    workflow: "Checks",
    check: "check",
    status: "completed",
    conclusion: "success",
    runId,
    runAttempt: run.run_attempt,
  };
}
