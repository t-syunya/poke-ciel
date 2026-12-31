import { execFileSync } from "node:child_process";

const git = (...args) =>
  execFileSync("git", args, { encoding: "utf8" }).trimEnd();

export function scope(base, local = false) {
  if (!/^[a-f0-9]{40}$/.test(base ?? "")) return "full";
  try {
    // PRではテスト対象のマージ結果を第一親と比較。手元は直前の検証済みツリーと比較する。
    if (!local && git("rev-parse", "HEAD^1") !== base) return "full";
    if (local && git("ls-files", "--others", "--exclude-standard", "-z"))
      return "full";
    const diff = git(
      "diff",
      "--raw",
      "-z",
      "--no-renames",
      base,
      ...(local ? [] : ["HEAD"]),
      "--",
    );
    if (!diff.endsWith("\0")) return "full";
    const fields = diff.slice(0, -1).split("\0");
    if (fields.length % 2) return "full";
    let browser = false;
    for (let i = 0; i < fields.length; i += 2) {
      if (!/^:(000000|100644) 100644 [a-f0-9]+ [a-f0-9]+ [AM]$/.test(fields[i]))
        return "full";
      const file = fields[i + 1];
      if (
        /^(docs\/TASK-\d+|backlog\/tasks\/task-\d+ - [^/\r\n]+)\.md$/.test(file)
      )
        continue;
      if (!local && /^tests\/e2e\/[\w-]+\.spec\.ts$/.test(file)) browser = true;
      else return "full";
    }
    return browser ? "browser" : "records";
  } catch {
    return "full";
  }
}

if (import.meta.main) {
  const local = process.argv[2] === "local";
  console.log(
    scope(local ? process.env.LOOPER_RECHECK_BASE : process.env.PR_BASE, local),
  );
}
