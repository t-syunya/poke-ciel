import { isAbsolute } from "node:path";
import { publishTerraformRelease } from "./terraform.mjs";

// Construct once in trusted host startup, never from an HTTP/request body.
// acquire must obtain environment protection AND distributed serialization.
// Its apply method must atomically refuse an expired/revoked lease and apply
// only the supplied saved plan. release releases coordination, never resumes
// traffic or retries an apply whose outcome is unknown. No default transport,
// credentials, CLI or deployment is installed by this module.
export function createProtectedDeploymentHost({ directory, acquire, fetch }) {
  if (
    typeof directory !== "string" ||
    !isAbsolute(directory) ||
    typeof acquire !== "function" ||
    typeof fetch !== "function"
  )
    throw new Error("invalid_deployment_host");
  const active = new Set();
  return async function publish(input) {
    const request = Object.freeze({
      environment: input?.environment,
      sha: input?.sha,
      runId: input?.runId,
    });
    if (
      !input ||
      Object.keys(input).sort().join() !== "environment,runId,sha" ||
      !["development", "staging", "production"].includes(request.environment) ||
      !/^[a-f0-9]{40}$/.test(request.sha ?? "") ||
      !Number.isSafeInteger(request.runId) ||
      request.runId < 1
    )
      throw new Error("invalid_host_request");
    if (active.has(request.environment))
      throw new Error("host_publish_in_progress");
    active.add(request.environment);
    let release;
    let result;
    const failures = [];
    try {
      const lease = await acquire(request);
      // Retain release even for an invalid grant so a partially acquired host
      // lease does not leak. A missing release is itself an invalid grant.
      if (typeof lease?.release === "function")
        release = lease.release.bind(lease);
      if (
        lease?.granted !== true ||
        lease.environment !== request.environment ||
        lease.sha !== request.sha ||
        lease.runId !== request.runId ||
        ["readEvidence", "readArtifact", "plan", "apply", "release"].some(
          (name) => typeof lease[name] !== "function",
        )
      )
        throw new Error("host_grant_denied");
      // Capture capabilities before any subsequent await. Request input cannot
      // substitute approval, artifact, plan or dispatch adapters.
      result = await publishTerraformRelease({
        directory,
        environment: request.environment,
        expectedSha: request.sha,
        runId: request.runId,
        fetch,
        readEvidence: lease.readEvidence.bind(lease),
        readArtifact: lease.readArtifact.bind(lease),
        plan: lease.plan.bind(lease),
        apply: lease.apply.bind(lease),
      });
    } catch (error) {
      failures.push(error);
    }
    try {
      if (release && (await release()) !== true)
        throw new Error("host_release_unconfirmed");
    } catch (error) {
      failures.push(error);
    } finally {
      active.delete(request.environment);
    }
    if (failures.length > 1)
      throw new AggregateError(failures, "host_publish_failed");
    if (failures.length) throw failures[0];
    return result;
  };
}
