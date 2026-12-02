// Offline evidence check only; no external calls or merge side effects.
export function verify(e) {
  const repo = "t-syunya/poke-ciel";
  return (
    e?.repository === repo &&
    e?.headRepository === repo &&
    e?.approved === true &&
    e?.label === "agent:autopilot" &&
    e?.base === "main" &&
    e?.draft === false &&
    e?.state === "OPEN" &&
    e?.mergeable === "MERGEABLE" &&
    e?.mergeStateStatus === "CLEAN" &&
    e?.reviewDecision === "APPROVED" &&
    e?.protected === true &&
    e?.strict === true &&
    e?.enforceAdmins === true &&
    ["WRITE", "MAINTAIN", "ADMIN"].includes(e?.permission) &&
    e?.allowSquashMerge === true &&
    e?.method === "squash" &&
    /^[a-f0-9]{40}$/.test(e?.headSha ?? "") &&
    Array.isArray(e?.checks) &&
    e.checks.length > 0 &&
    e.checks.some((c) => c?.name === "check") &&
    e.checks.every(
      (c) =>
        c?.sha === e.headSha &&
        c.app === "github-actions" &&
        c.status === "completed" &&
        c.conclusion === "success",
    )
  );
}

export function verifyMain(e) {
  return (
    e?.repository === "t-syunya/poke-ciel" &&
    /^[a-f0-9]{40}$/.test(e?.mergeSha ?? "") &&
    e?.mainSha === e.mergeSha &&
    e?.runSha === e.mergeSha &&
    e?.event === "push" &&
    e?.branch === "main" &&
    e?.workflow === "Checks" &&
    e?.check === "check" &&
    e?.status === "completed" &&
    e?.conclusion === "success"
  );
}
