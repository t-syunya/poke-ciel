import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import { prepareLegacyShell } from "./legacy-shell.mjs";
import { stageLegacyShell } from "./stage-legacy-shell.mjs";

async function stagingFixture() {
  const root = join(process.cwd(), "node_modules/.cache/m03-legacy-staging");
  await mkdir(root, { recursive: true });
  const directory = await mkdtemp(join(root, "case-"));
  const source = join(directory, "archive");
  await mkdir(join(source, "assets"), { recursive: true });
  for (const [path, bytes] of archive())
    await writeFile(join(source, path), bytes);
  return { directory, source, output: join(directory, "release") };
}

test("disk staging creates a separate public release without changing the archive", async () => {
  const { source, output } = await stagingFixture();
  const result = await stageLegacyShell(source, output);
  assert.deepEqual(result.files, [
    "assets/old.js",
    "icon.svg",
    "index.html",
    "manifest.webmanifest",
    "sw.js",
  ]);
  for (const [path, bytes] of archive()) {
    assert.deepEqual(await readFile(join(source, path)), bytes);
    assert.deepEqual(await readFile(join(output, path)), bytes);
  }
  assert.match(
    await readFile(join(output, "sw.js"), "utf8"),
    /activation-blocked/,
  );
  await assert.rejects(stageLegacyShell(source, output), { code: "EEXIST" });
  assert.deepEqual(
    await readFile(join(output, "assets/old.js")),
    archive().get("assets/old.js"),
  );
});

test("disk staging rejects unsafe inputs before creating any output", async () => {
  for (const kind of [
    "private",
    "file-link",
    "directory-link",
    "archive-link",
    "overlap",
  ]) {
    const { directory, source, output } = await stagingFixture();
    let input = source;
    let destination = output;
    if (kind === "private")
      await writeFile(join(source, "private.json"), "private");
    if (kind === "file-link")
      await symlink(join(source, "index.html"), join(source, "assets/link.js"));
    if (kind === "directory-link")
      await symlink(directory, join(source, "assets/link"));
    if (kind === "archive-link") {
      input = join(directory, "linked");
      await symlink(source, input);
    }
    if (kind === "overlap") destination = join(source, "release");
    await assert.rejects(stageLegacyShell(input, destination));
    await assert.rejects(readFile(join(destination, "sw.js")), {
      code: "ENOENT",
    });
    assert.deepEqual(
      await readFile(join(source, "index.html")),
      archive().get("index.html"),
    );
  }
});

test("staging CLI reports success only for a new complete release", async () => {
  const { source, output } = await stagingFixture();
  const run = (...args) =>
    spawnSync(
      process.execPath,
      [
        "--experimental-strip-types",
        "scripts/pwa/stage-legacy-shell.mjs",
        ...args,
      ],
      { encoding: "utf8" },
    );
  const success = run(source, output);
  assert.equal(success.status, 0, success.stderr);
  assert.match(success.stdout, /Prepared 5 public files locally/);
  assert.ok((await readFile(join(output, "sw.js"))).byteLength > 0);
  const duplicate = run(source, output);
  assert.equal(duplicate.status, 1);
  assert.equal(duplicate.stdout, "");
  assert.match(duplicate.stderr, /staging failed/);
  assert.ok(!duplicate.stderr.includes(source));
  assert.equal(run().status, 1);
});

const archive = () =>
  new Map([
    ["index.html", Buffer.from('<script src="/assets/old.js"></script>')],
    ["assets/old.js", Buffer.from("archived application")],
  ]);

test("legacy release installs archived bytes with the guarded worker", async () => {
  const files = archive();
  const original = archive();
  const release = prepareLegacyShell(files);
  assert.deepEqual(files, original);
  assert.deepEqual(release.get("index.html"), files.get("index.html"));
  const source = release.get("sw.js").toString();
  assert.match(source, /poke-ciel-shell-execution/);
  assert.match(source, /activation-blocked/);
  assert.doesNotMatch(source, /indexedDB|localStorage|unregister/);
  const handlers = {};
  const cache = new Map();
  runInNewContext(source, {
    URL,
    Response,
    self: {
      addEventListener: (name, fn) => {
        handlers[name] = fn;
      },
    },
    caches: {
      open: async () => ({
        match: async () => undefined,
        addAll: async (paths) => {
          for (const path of paths) {
            const bytes = release.get(
              path === "/" ? "index.html" : path.slice(1),
            );
            assert.ok(bytes, `missing public asset ${path}`);
            cache.set(path, Buffer.from(bytes));
          }
        },
      }),
    },
  });
  let installed;
  handlers.install({
    waitUntil: (promise) => {
      installed = promise;
    },
  });
  await installed;
  assert.deepEqual(cache.get("/"), files.get("index.html"));
  assert.deepEqual(cache.get("/assets/old.js"), files.get("assets/old.js"));
  release.get("index.html")[0] = 0;
  assert.equal(files.get("index.html")[0], 60);
  files.get("assets/old.js")[0] = 0;
  assert.equal(release.get("assets/old.js")[0], 97);
});

test("legacy identity is deterministic and covers archived bytes and paths", () => {
  const version = (files) => prepareLegacyShell(files).get("sw.js").toString();
  const files = archive();
  assert.equal(version(files), version(new Map([...files].reverse())));
  for (const [path, value] of [
    ["index.html", "other html"],
    ["assets/old.js", "other code"],
  ])
    assert.notEqual(
      version(files),
      version(new Map([...files, [path, Buffer.from(value)]])),
    );
  const renamed = archive();
  renamed.set("assets/renamed.js", renamed.get("assets/old.js"));
  renamed.delete("assets/old.js");
  assert.notEqual(version(files), version(renamed));
});

test("legacy preparation rejects private, unsafe and unsupported files", () => {
  for (const files of [
    undefined,
    {},
    new Map(),
    new Map([["index.html", Buffer.from("html")]]),
  ])
    assert.throws(() => prepareLegacyShell(files), /invalid_legacy_shell/);
  for (const path of [
    "sw.js",
    "api/me",
    "private.json",
    "assets/../private.js",
    "assets/a.js.map",
    "/assets/a.js",
    "assets/a?x.js",
    "__proto__",
  ])
    assert.throws(
      () =>
        prepareLegacyShell(
          new Map([...archive(), [path, Buffer.from("secret")]]),
        ),
      /invalid_legacy_shell/,
    );
  for (const bytes of ["html", null, new Uint8Array()])
    assert.throws(
      () => prepareLegacyShell(new Map([...archive(), ["index.html", bytes]])),
      /invalid_legacy_shell/,
    );
});
