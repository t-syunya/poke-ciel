import { createHash } from "node:crypto";
import { collectMainEvidence } from "./evidence.mjs";
import { verifyRelease } from "./gate.mjs";

const active = new Set();

// Only a trusted deployment host may supply these adapters. In particular,
// readEvidence must authenticate environment approval and acceptance records;
// user-submitted JSON is not proof of approval. No default network/CLI exists.
export async function publishVerifiedRelease({
  environment,
  expectedSha,
  runId,
  readEvidence,
  readArtifact,
  fetch,
  publish,
  prepare,
}) {
  if (
    !["development", "staging", "production"].includes(environment) ||
    !/^[a-f0-9]{40}$/.test(expectedSha ?? "") ||
    !Number.isSafeInteger(runId) ||
    runId < 1 ||
    (prepare !== undefined && typeof prepare !== "function") ||
    [readEvidence, readArtifact, fetch, publish].some(
      (adapter) => typeof adapter !== "function",
    )
  )
    throw new Error("invalid_publish_request");
  // Host environment protection must also serialize distributed publishers.
  if (active.has(environment)) throw new Error("publish_in_progress");
  active.add(environment);
  try {
    const request = Object.freeze({ environment, sha: expectedSha, runId });
    const evidence = structuredClone(await readEvidence(request));
    if (
      evidence?.environment !== environment ||
      !verifyRelease(evidence, expectedSha)
    )
      throw new Error("release_not_authorized");
    const source = await readArtifact(request);
    if (!(source instanceof Uint8Array) || source.byteLength === 0)
      throw new Error("invalid_artifact");
    // Keep a private copy: the artifact loader cannot swap bytes during GETs.
    const artifact = Buffer.from(source);
    const hash = createHash("sha256").update(artifact).digest("hex");
    if (hash !== evidence.artifact.hash) throw new Error("artifact_mismatch");
    // Staging and saved-plan creation must finish BEFORE the final main read.
    // Give preparation its own bytes so it cannot alter the verified artifact.
    const prepared = prepare
      ? await prepare({ ...request, hash, artifact: Buffer.from(artifact) })
      : undefined;
    // Artifact staging/planning can take long enough for environment approval
    // or acceptance records to be revoked. Re-read through the trusted host;
    // the initial snapshot cannot authorize dispatch after preparation.
    const latestEvidence = structuredClone(await readEvidence(request));
    if (
      latestEvidence?.environment !== environment ||
      !verifyRelease(latestEvidence, expectedSha) ||
      latestEvidence.artifact.hash !== hash
    )
      throw new Error("release_not_authorized");
    const main = await collectMainEvidence({ runId, expectedSha, fetch });
    if (!verifyRelease({ ...latestEvidence, main }, expectedSha))
      throw new Error("release_not_authorized");
    // No asynchronous work between the collector's final main read and dispatch.
    // The host must publish these exact bytes and use its protected environment.
    return await publish({ ...request, hash, artifact, main }, prepared);
  } finally {
    active.delete(environment);
  }
}
