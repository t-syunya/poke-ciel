import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

test("差分が作業記録やブラウザ試験だけのときに限り検証範囲を絞る", (t) => {
  const cwd = mkdtempSync(join(tmpdir(), "pc-scope-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (...args) =>
    execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
  const script = new URL("./check-scope.mjs", import.meta.url);
  const scope = (base, local = false) =>
    execFileSync(process.execPath, [script.pathname, local ? "local" : "ci"], {
      cwd,
      encoding: "utf8",
      env: { ...process.env, PR_BASE: base, LOOPER_RECHECK_BASE: base },
    }).trim();
  git("init", "-q");
  git("config", "user.name", "test");
  git("config", "user.email", "test@example.invalid");
  const commit = () => {
    git("add", ".");
    git("commit", "-qm", "fixture");
    return git("rev-parse", "HEAD");
  };
  for (const dir of ["docs", "backlog/tasks", "tests/e2e"])
    mkdirSync(join(cwd, dir), { recursive: true });
  writeFileSync(join(cwd, "app.ts"), "original");
  const base = commit();
  writeFileSync(join(cwd, "docs/TASK-42.md"), "test");
  writeFileSync(join(cwd, "backlog/tasks/task-42 - 検証.md"), "test");
  assert.equal(scope(base, true), "full");
  git("add", ".");
  assert.equal(scope(base, true), "records");
  const docs = commit();
  assert.equal(scope(base), "records");
  assert.equal(scope(docs), "full");
  assert.equal(scope(""), "full");
  writeFileSync(join(cwd, "tests/e2e/demo.spec.ts"), "test");
  const browser = commit();
  assert.equal(scope(docs), "browser");
  assert.equal(scope(docs, true), "full");
  git("mv", "app.ts", "docs/TASK-1.md");
  commit();
  assert.equal(scope(browser), "full");
});
