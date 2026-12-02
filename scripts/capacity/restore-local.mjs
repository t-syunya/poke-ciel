// Isolated synthetic probe; no account credentials or persistent user data.
import assert from "node:assert/strict";
import { Miniflare } from "miniflare";

const mf = new Miniflare({
  modules: true,
  script: "export default {fetch(){return new Response()}}",
  compatibilityDate: "2026-07-30",
  d1Databases: ["SOURCE", "RESTORED"],
  r2Buckets: ["SRC", "DST"],
});
try {
  const src = await mf.getD1Database("SOURCE");
  const dst = await mf.getD1Database("RESTORED");
  const a = await mf.getR2Bucket("SRC");
  const b = await mf.getR2Bucket("DST");
  for (const db of [src, dst]) {
    await db
      .prepare("CREATE TABLE observations (id TEXT, expires INTEGER)")
      .run();
  }
  for (const [id, expiry] of [
    ["keep", 101],
    ["past", 99],
    ["boundary", 100],
  ]) {
    await src
      .prepare("INSERT INTO observations VALUES (?, ?)")
      .bind(id, expiry)
      .run();
    await a.put(id, id);
  }
  const backup = (await src.prepare("SELECT * FROM observations").all())
    .results;
  for (const { id, expires } of backup) {
    if (expires <= 100) continue;
    const object = await a.get(id);
    assert(object);
    await b.put(id, await object.arrayBuffer());
    await dst
      .prepare("INSERT INTO observations VALUES (?, ?)")
      .bind(id, expires)
      .run();
  }
  assert.deepEqual(
    (await dst.prepare("SELECT id FROM observations").all()).results,
    [{ id: "keep" }],
  );
  assert.deepEqual(
    (await b.list()).objects.map((v) => v.key),
    ["keep"],
  );
  assert.equal(await (await b.get("keep")).text(), "keep");
  console.log("PASS isolated synthetic D1/R2 restore: exact expiry excluded");
} finally {
  await mf.dispose();
}
