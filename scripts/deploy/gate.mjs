import { verifyMain } from "../automation/gate.mjs";

// Local preflight decision only. The publisher must obtain these attestations
// from trusted CI/environment protection and re-read main immediately before
// publishing. A caller-supplied JSON object is not an authorization mechanism.
export function verifyRelease(evidence, currentMain) {
  const e = evidence;
  const required = [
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
  ];
  return Boolean(
    verifyMain(e?.main) &&
      currentMain === e.main.mergeSha &&
      ["development", "staging", "production"].includes(e?.environment) &&
      e?.approval?.approved === true &&
      e.approval.environment === e.environment &&
      e.approval.sha === currentMain &&
      e.approval.scope === "publish" &&
      e?.artifact?.sha === currentMain &&
      /^[a-f0-9]{64}$/.test(e.artifact.hash ?? "") &&
      e?.checks &&
      Object.keys(e.checks).sort().join() === required.sort().join() &&
      required.every(
        (key) =>
          e.checks[key]?.sha === currentMain &&
          e.checks[key]?.environment === e.environment &&
          e.checks[key]?.status === "passed",
      ),
  );
}
