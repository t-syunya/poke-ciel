import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { audit } from "./audit.mjs";

assert.deepEqual(
  JSON.parse(JSON.stringify(audit(process.argv[2] || "data/phase00-sources"))),
  JSON.parse(readFileSync("docs/fixtures/p00-05/audit.json", "utf8")),
);
console.log("PASS: pinned input hashes and complete audit reproduce exactly");
