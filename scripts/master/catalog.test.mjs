import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import fsPromises, {
  mkdtemp,
  open,
  readdir,
  readFile,
  writeFile,
} from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  catalogResponse,
  openCatalog,
  verifyCatalog,
} from "../../packages/master/src/browser.mjs";
import {
  CATALOG_MAX_BYTES,
  CatalogError,
  readCatalog,
} from "../../packages/storage/src/catalog.mjs";
import {
  checkTeam,
  encode,
  generate,
  hash,
  normalizeSearch,
  readMaster,
  search,
  updateMaster,
} from "./catalog.mjs";
import { fileStorage } from "./storage.mjs";
import { updateFiles } from "./update.mjs";

const commit = "a".repeat(40);
const named = (id, nameJa) => ({
  id,
  nameJa,
  nameEvidence: "synthetic fixture",
  aliases: [],
});
function fixture() {
  const species = (id, nameJa) => ({
    ...named(id, nameJa),
    baseStats: { hp: 50, atk: 50, def: 50, spa: 50, spd: 50, spe: 50 },
    types: ["normal"],
    abilities: ["ability"],
    baseSpeciesId: null,
    changesFrom: null,
    moves: ["first", "second"],
  });
  return {
    schemaVersion: 1,
    dataVersion: "synthetic-1",
    commit,
    sources: [
      {
        url: "fixture:synthetic",
        license: "synthetic test only",
        commit,
        rightsConfirmed: true,
      },
    ],
    species: [
      species("base", "テスト"),
      {
        ...species("form", "テスト（フォルム）"),
        baseSpeciesId: "base",
        changesFrom: "base",
        moves: null,
        aliases: ["ばり", "試験"],
      },
    ],
    moves: [named("first", "技一"), named("second", "技二")].map((entry) => ({
      ...entry,
      type: "normal",
      category: "physical",
      basePower: 50,
      pp: 10,
      priority: 0,
      accuracy: 100,
    })),
    abilities: [named("ability", "特性")],
    items: [named("item", "道具")],
    types: [{ ...named("normal", "ノーマル"), effectiveness: { normal: 1 } }],
    rulesets: [
      {
        id: "synthetic",
        verified: true,
        evidence: "synthetic rules only",
        unsupported: [],
        species: ["base", "form"],
        items: ["item"],
        minTeam: 1,
        maxTeam: 6,
        minLevel: 50,
        maxLevel: 50,
        maxMoves: 4,
        maxPoints: 66,
        speciesClause: true,
        itemClause: true,
        bannedCombinations: [["first", "second"]],
      },
    ],
  };
}
function pinned(input = fixture()) {
  const bytes = Buffer.from(JSON.stringify(input));
  return { bytes, pin: { commit, sha256: hash(bytes) } };
}
const make = (input = fixture()) => {
  const { bytes, pin } = pinned(input);
  return generate(bytes, pin);
};
function build(speciesId = "base", index = 1) {
  return {
    ...JSON.parse(
      readFileSync(
        new URL("../../tests/fixtures/domain/build-v1.json", import.meta.url),
      ),
    ),
    id: `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
    speciesId,
    abilityId: "ability",
    itemId: null,
    moves: ["first"],
    statPoints: { hp: 0, atk: 0, def: 0, spa: 0, spd: 0, spe: 0 },
  };
}
test("catalog read adapter verifies M01 generation, latest and pinned versions without writes", async () => {
  const master = make();
  const bytes = encode(master);
  const digest = hash(bytes);
  const key = `masters/${master.dataVersion}/${digest}.json`;
  const objects = new Map([
    [
      "catalog/latest.json",
      JSON.stringify({ key, dataVersion: master.dataVersion, sha256: digest }),
    ],
    [`catalog/versions/${master.dataVersion}.sha256`, digest],
    [`catalog/${key}`, bytes],
  ]);
  const bucket = {
    get: async (key) => {
      const value = objects.get(key);
      if (value === undefined) return null;
      const body = new TextEncoder().encode(value);
      return { size: body.length, body: new Response(body).body };
    },
  };
  const expected = {
    schemaVersion: 1,
    dataVersion: master.dataVersion,
    sha256: digest,
    master,
  };
  assert.deepEqual(await readCatalog(bucket), expected);
  assert.deepEqual(await readCatalog(bucket, master.dataVersion), expected);
  const rejects = (version, status) =>
    assert.rejects(
      () => readCatalog(bucket, version),
      (e) => e instanceof CatalogError && e.status === status,
    );
  for (const version of ["../escape", "A", "a".repeat(65), ""])
    await rejects(version, 400);
  await rejects("missing", 404);
  objects.set(`catalog/${key}`, `${bytes} `);
  await rejects(master.dataVersion, 503);
  objects.set(`catalog/${key}`, bytes);
  objects.set(`catalog/versions/${master.dataVersion}.sha256`, "0".repeat(64));
  await rejects(null, 503);
  objects.set(
    "catalog/latest.json",
    JSON.stringify({
      key: "arbitrary",
      dataVersion: master.dataVersion,
      sha256: digest,
    }),
  );
  await rejects(null, 503);
  await assert.rejects(
    () => readCatalog(null),
    (e) => e.status === 503,
  );
  await assert.rejects(
    () => readCatalog({ get: async () => ({ size: CATALOG_MAX_BYTES + 1 }) }),
    (e) => e.status === 503,
  );
  await assert.rejects(
    () =>
      readCatalog({
        get: async () => ({
          size: 1,
          body: new Response(new Uint8Array(CATALOG_MAX_BYTES + 1)).body,
        }),
      }),
    (e) => e.status === 503,
  );
});

test("catalog rejects hash-valid but invalid generated master and provenance", async () => {
  for (const mutate of [
    (x) => {
      x.schemaVersion = 2;
    },
    (x) => {
      x.sources[0].rightsConfirmed = false;
    },
    (x) => {
      x.species[0].learnset = ["unknown"];
    },
    (x) => {
      x.rulesets[0].unsupported = ["unknown"];
    },
    (x) => {
      x.dataVersion = "different";
    },
  ]) {
    const master = make();
    mutate(master);
    const bytes = encode(master);
    const digest = hash(bytes);
    const bucket = {
      get: async (key) => {
        const text = key.includes("/versions/") ? digest : bytes;
        const data = new TextEncoder().encode(text);
        return { size: data.length, body: new Response(data).body };
      },
    };
    await assert.rejects(
      () => readCatalog(bucket, "synthetic-1"),
      (e) => e.status === 503,
    );
  }
});

test("browser catalog validates envelopes, versions, content hashes and bounded network data", async () => {
  const master = make();
  const input = {
    schemaVersion: 1,
    dataVersion: master.dataVersion,
    sha256: hash(encode(master)),
    master,
  };
  assert.deepEqual(await verifyCatalog(input), input);
  const copy = await verifyCatalog(input);
  copy.master.species[0].nameJa = "edited";
  assert.notDeepEqual(copy, input);
  assert.deepEqual(
    await catalogResponse(Response.json(input), master.dataVersion),
    input,
  );
  for (const bad of [
    null,
    { ...input, extra: true },
    { ...input, schemaVersion: 2 },
    { ...input, sha256: "0".repeat(64) },
    { ...input, dataVersion: "missing" },
  ])
    await assert.rejects(() => verifyCatalog(bad));
  await assert.rejects(() => verifyCatalog(input, "unknown"));
  await assert.rejects(() =>
    catalogResponse(new Response(null, { status: 404 })),
  );
  await assert.rejects(() => catalogResponse(new Response("invalid JSON")));
  await assert.rejects(() =>
    catalogResponse(new Response(new Uint8Array(CATALOG_MAX_BYTES + 1025))),
  );
});

// Small transactional IDB double: commits only after the read callback and all
// writes finish, and retains the old Map on abort. Chromium remains a separate gate.
function catalogIdb() {
  const owners = new Map();
  const handles = [];
  return {
    owners,
    handles,
    open(name) {
      const request = {};
      const fresh = !owners.has(name);
      if (fresh) owners.set(name, new Map());
      const db = {
        closed: false,
        close() {
          this.closed = true;
        },
        createObjectStore() {},
        transaction() {
          const pending = new Map(owners.get(name));
          let aborted = false;
          const tx = {
            abort() {
              aborted = true;
              queueMicrotask(() => tx.onabort?.());
            },
            objectStore: () => ({
              get(key) {
                const req = {};
                queueMicrotask(() => {
                  if (aborted) return;
                  req.result = structuredClone(pending.get(key));
                  req.onsuccess();
                  queueMicrotask(() => {
                    if (aborted) return;
                    owners.set(name, pending);
                    tx.oncomplete();
                  });
                });
                return req;
              },
              put(value, key) {
                pending.set(key, structuredClone(value));
              },
            }),
          };
          return tx;
        },
      };
      handles.push(db);
      request.result = db;
      queueMicrotask(() => {
        if (fresh) request.onupgradeneeded();
        request.onsuccess();
      });
      return request;
    },
  };
}

test("owner catalog IndexedDB adapter retains immutable versions across reloads and rejects conflicts", async () => {
  const indexedDB = catalogIdb();
  const master = make();
  const first = {
    schemaVersion: 1,
    dataVersion: master.dataVersion,
    sha256: hash(encode(master)),
    master,
  };
  const alice = await openCatalog("alice", indexedDB);
  assert.equal(await alice.read(), null);
  await alice.save(first, true);
  assert.deepEqual(await alice.read(first.dataVersion), first);
  const altered = structuredClone(first);
  altered.master.species[0].nameJa = "別の内容";
  altered.sha256 = hash(encode(altered.master));
  await assert.rejects(() => alice.save(altered), /aborted/);
  assert.deepEqual(await alice.read(), first);
  const next = structuredClone(first);
  next.dataVersion = next.master.dataVersion = "latest";
  next.sha256 = hash(encode(next.master));
  await alice.save(next, true);
  await alice.save(first, false);
  assert.deepEqual(await alice.read(), next);
  assert.deepEqual(await alice.read("latest"), next);
  assert.deepEqual(await alice.read(first.dataVersion), first);
  alice.close();
  await assert.rejects(() => alice.read(), /closed/);
  const reloaded = await openCatalog("alice", indexedDB);
  assert.deepEqual(await reloaded.read(), next);
  const bob = await openCatalog("bob", indexedDB);
  assert.equal(await bob.read(), null);
  indexedDB.owners.get("poke-ciel-catalog-v1:alice").get("latest").sha256 =
    "0".repeat(64);
  await assert.rejects(() => reloaded.read(), /mismatch/);
  assert.deepEqual(await reloaded.read(first.dataVersion), first);
  indexedDB.handles[1].onversionchange();
  await assert.rejects(() => reloaded.save(first), /closed/);
  bob.close();
  for (const owner of ["", null, "a".repeat(257)])
    assert.throws(() => openCatalog(owner));
});

test("catalog IndexedDB blocked/error opens reject and close late connections", async () => {
  const request = {
    result: {
      close() {
        request.closed = true;
      },
    },
  };
  const opening = openCatalog("owner", { open: () => request });
  request.onblocked();
  await assert.rejects(() => opening, /blocked/);
  request.onsuccess();
  assert.equal(request.closed, true);
  const errorRequest = { error: new Error("open failed") };
  const failing = openCatalog("owner", { open: () => errorRequest });
  errorRequest.onerror();
  await assert.rejects(() => failing, /open failed/);
});
test("pinned deterministic master retains attribution and distinct form identity", () => {
  const { bytes, pin } = pinned();
  assert.equal(encode(generate(bytes, pin)), encode(generate(bytes, pin)));
  const master = make();
  assert.deepEqual(master.species[1].learnset, ["first", "second"]);
  const own = fixture();
  own.species[1].moves = ["second"];
  assert.deepEqual(make(own).species[1].learnset, ["second"]);
  const supplement = fixture();
  supplement.species[1].nameJa = null;
  assert.throws(() => make(supplement), /Japanese/);
  supplement.nameSupplements = {
    species: {
      form: { nameJa: "補完フォルム", evidence: "fixture:official-name" },
    },
  };
  assert.equal(make(supplement).species[1].nameJa, "補完フォルム");
  supplement.nameSupplements.species.form.evidence = "";
  assert.throws(() => make(supplement), /Unsubstantiated/);
  assert.throws(
    () => generate(bytes, { ...pin, sha256: "0".repeat(64) }),
    /hash/,
  );
  assert.throws(
    () => generate(bytes, { ...pin, commit: "b".repeat(40) }),
    /Commit/,
  );
  assert.throws(() => generate(bytes, { ...pin, commit: "main" }), /pin/);
});
test("quality rejects empty, broken, cyclic, unlicensed and unverified inputs", () => {
  const mutations = [
    (x) => {
      x.schemaVersion = 2;
    },
    (x) => {
      x.sources = [];
    },
    (x) => {
      x.sources[0].license = "";
    },
    (x) => {
      x.sources[0].rightsConfirmed = false;
    },
    (x) => {
      x.moves = [];
    },
    (x) => {
      x.species[0].image = "unapproved.png";
    },
    (x) => {
      x.moves[0].category = "unknown";
    },
    (x) => {
      x.moves[0].basePower = -1;
    },
    (x) => {
      x.moves[0].accuracy = 101;
    },
    (x) => {
      x.species[0].baseSpeciesId = "form";
    },
    (x) => {
      x.rulesets[0].callback = "unknown";
    },
    (x) => {
      x.species.push(x.species[0]);
    },
    (x) => {
      x.species[0].aliases = [""];
    },
    (x) => {
      x.species[0].baseStats.hp = 0;
    },
    (x) => {
      x.species[0].types = ["missing"];
    },
    (x) => {
      x.species[1].baseSpeciesId = "missing";
    },
    (x) => {
      x.species[1].changesFrom = "form";
    },
    (x) => {
      x.species[0].moves = null;
    },
    (x) => {
      x.species[0].moves = null;
      x.species[0].changesFrom = "form";
    },
    (x) => {
      x.types[0].effectiveness = {};
    },
    (x) => {
      x.types[0].effectiveness.normal = 3;
    },
    (x) => {
      x.rulesets = [];
    },
    (x) => {
      x.rulesets[0].verified = false;
    },
    (x) => {
      x.rulesets[0].unsupported = ["callback"];
    },
    (x) => {
      x.rulesets[0].minTeam = 0;
    },
    (x) => {
      x.rulesets[0].maxMoves = 5;
    },
    (x) => {
      x.rulesets[0].maxPoints = NaN;
    },
    (x) => {
      x.rulesets[0].itemClause = null;
    },
    (x) => {
      x.rulesets[0].bannedCombinations = [["missing"]];
    },
  ];
  for (const mutate of mutations) {
    const input = fixture();
    mutate(input);
    assert.throws(() => make(input));
  }
});
test("Japanese substring search normalizes kana, width and voiced marks with stable ties", () => {
  const master = make();
  assert.equal(normalizeSearch("ﾊﾞﾘ"), normalizeSearch("バリ"));
  assert.deepEqual(
    search(master, "てすと").map((x) => x.id),
    ["base", "form"],
  );
  assert.deepEqual(
    search(master, "ﾊﾞﾘ").map((x) => x.id),
    ["form"],
  );
  assert.equal(search(master, "試")[0].id, "form");
  assert.equal(search(master, "技", "moves").length, 2);
  assert.deepEqual(search(master, "　 "), []);
  assert.deepEqual(search(master, "未知"), []);
  assert.throws(() => search(master, "x", "unknown"));
});
test("fixed rules validate domain builds, forms, combinations and team boundaries", () => {
  const master = make(),
    rule = master.rulesets[0];
  assert.equal(checkTeam(master, "synthetic", [build()]).status, "legal");
  assert.equal(checkTeam(master, "unknown", []).status, "unsupported");
  assert.equal(checkTeam(master, "synthetic", null).status, "illegal");
  for (const team of [
    [],
    Array.from({ length: 7 }, (_, i) => build("base", i + 1)),
    [build(), build("form", 2)],
    [{ ...build(), level: 49 }],
    [{ ...build(), level: 51 }],
    [{ ...build(), abilityId: null }],
    [{ ...build(), speciesId: "unknown" }],
    [{ ...build(), moves: [] }],
    [{ ...build(), moves: ["first", "first"] }],
    [{ ...build(), moves: ["first", "second"] }],
    [{ ...build(), moves: ["missing"] }],
    [{ ...build(), itemId: "missing" }],
    [{ ...build(), statPoints: null }],
    [
      {
        ...build(),
        statPoints: { hp: 32, atk: 32, def: 3, spa: 0, spd: 0, spe: 0 },
      },
    ],
  ])
    assert.equal(checkTeam(master, "synthetic", team).status, "illegal");
  const exact = {
    ...build(),
    statPoints: { hp: 32, atk: 32, def: 2, spa: 0, spd: 0, spe: 0 },
  };
  assert.equal(checkTeam(master, "synthetic", [exact]).status, "legal");
  rule.speciesClause = false;
  assert.equal(
    checkTeam(master, "synthetic", [build(), build("form", 2)]).status,
    "legal",
  );
  assert.equal(
    checkTeam(master, "synthetic", [build(), build()]).status,
    "illegal",
  );
  assert.equal(
    checkTeam(master, "synthetic", [
      { ...build(), itemId: "item" },
      { ...build("form", 2), itemId: "item" },
    ]).status,
    "illegal",
  );
  rule.itemClause = false;
  assert.equal(
    checkTeam(
      master,
      "synthetic",
      Array.from({ length: 6 }, (_, i) => build("base", i + 1)),
    ).status,
    "legal",
  );
  rule.unsupported.push("callback");
  assert.equal(checkTeam(master, "synthetic", [build()]).status, "unsupported");
});

test("team validation rejects sparse arrays and non-array inputs", () => {
  const master = make();
  for (const input of [
    Array(1),
    Object.assign(Array(2), { 0: build() }),
    { 0: build(), length: 1 },
    { map: () => [build()] },
    null,
    undefined,
  ]) {
    assert.deepEqual(checkTeam(master, "synthetic", input), {
      status: "illegal",
      reasons: ["Invalid domain build"],
    });
  }
});

test("unrestricted rules require valid builds and stat points only", () => {
  const master = make();
  const unconstrained = {
    ...build("unknown"),
    level: 1,
    itemId: "missing",
    abilityId: "missing",
    moves: ["first", "first"],
    statPoints: { hp: 32, atk: 32, def: 3, spa: 0, spd: 0, spe: 0 },
  };
  for (const rulesetId of ["", "未選択"]) {
    assert.deepEqual(checkTeam(master, rulesetId, [unconstrained]), {
      status: "unrestricted",
      reasons: [],
    });
    assert.deepEqual(checkTeam(master, rulesetId, []), {
      status: "unrestricted",
      reasons: [],
    });
    assert.deepEqual(
      checkTeam(master, rulesetId, [{ ...build(), statPoints: null }]),
      { status: "illegal", reasons: ["Stat points"] },
    );
    assert.deepEqual(checkTeam(master, rulesetId, [{ ...build(), level: 0 }]), {
      status: "illegal",
      reasons: ["Invalid domain build"],
    });
    assert.deepEqual(checkTeam(master, rulesetId, null), {
      status: "illegal",
      reasons: ["Invalid domain build"],
    });
  }
  assert.deepEqual(checkTeam(master, "unknown", [build()]), {
    status: "unsupported",
    reasons: ["Unknown or unsupported ruleset"],
  });
  assert.equal(
    checkTeam(master, "synthetic", [unconstrained]).status,
    "illegal",
  );
});

test("individual UUID duplicates are case-insensitive without species clause", () => {
  const master = make();
  master.rulesets[0].speciesClause = false;
  const individual = {
    ...build(),
    id: "abcdef12-abcd-4abc-8abc-abcdef123456",
  };
  for (const id of [individual.id, individual.id.toUpperCase()]) {
    assert.deepEqual(checkTeam(master, "synthetic", [{ ...individual, id }]), {
      status: "legal",
      reasons: [],
    });
    assert.deepEqual(
      checkTeam(master, "synthetic", [
        { ...individual, id },
        { ...individual, id: individual.id.toUpperCase() },
      ]),
      { status: "illegal", reasons: ["Duplicate individual"] },
    );
    assert.deepEqual(
      checkTeam(master, "synthetic", [
        { ...individual, id: individual.id.toUpperCase() },
        { ...individual, id },
      ]),
      { status: "illegal", reasons: ["Duplicate individual"] },
    );
  }
});

test("move slots accept four distinct legal moves and reject the fifth", () => {
  const input = fixture();
  const template = input.moves[0];
  input.moves = ["one", "two", "three", "four", "five"].map((id) => ({
    ...template,
    id,
  }));
  input.species[0].moves = input.moves.map((entry) => entry.id);
  input.rulesets[0].bannedCombinations = [];
  const master = make(input);
  assert.equal(
    checkTeam(master, "synthetic", [
      { ...build(), moves: input.species[0].moves.slice(0, 4) },
    ]).status,
    "legal",
  );
  assert.equal(
    checkTeam(master, "synthetic", [
      { ...build(), moves: input.species[0].moves },
    ]).status,
    "illegal",
  );
});
function store() {
  let current = null;
  const objects = new Map();
  return {
    latest: async () => current,
    get: async (key) => objects.get(key),
    putIfAbsent: async (key, bytes) => {
      if (!objects.has(key)) objects.set(key, bytes);
    },
    compareAndSwapLatest: async (old, next) => {
      if (encode(old) !== encode(current)) return false;
      current = next;
      return true;
    },
  };
}
test("staged immutable JSON, hash verification, atomic latest and old-version reads", async () => {
  const storage = store(),
    { bytes, pin } = pinned();
  const options = {
    storage,
    pin,
    acquire: async () => bytes,
    regress: async () => true,
  };
  const first = await updateMaster(options);
  assert.equal(first.status, "updated");
  const next = fixture();
  next.dataVersion = "synthetic-2";
  const secondInput = pinned(next);
  assert.equal(
    (
      await updateMaster({
        ...options,
        acquire: async () => secondInput.bytes,
        pin: secondInput.pin,
      })
    ).status,
    "updated",
  );
  assert.equal(
    (await readMaster(storage, first.pointer)).dataVersion,
    "synthetic-1",
  );
  const latest = await storage.latest();
  const failures = [
    {
      acquire: async () => {
        throw new Error("fetch");
      },
    },
    { acquire: async () => Buffer.from("broken") },
    { regress: async () => false },
    {
      storage: {
        ...storage,
        putIfAbsent: async () => {
          throw new Error("put");
        },
      },
    },
    { storage: { ...storage, get: async () => "corrupt" } },
    { storage: { ...storage, compareAndSwapLatest: async () => false } },
    {
      ...(() => {
        const bad = fixture();
        bad.sources[0].rightsConfirmed = false;
        const p = pinned(bad);
        return { acquire: async () => p.bytes, pin: p.pin };
      })(),
    },
  ];
  for (const failure of failures) {
    assert.equal(
      (await updateMaster({ ...options, ...failure })).status,
      "retained",
    );
    assert.deepEqual(await storage.latest(), latest);
  }
  assert.equal(
    (
      await updateMaster({
        ...options,
        storage: store(),
        regress: async () => false,
      })
    ).status,
    "unavailable",
  );
  await assert.rejects(readMaster(storage, null), /unavailable/);
  await assert.rejects(
    readMaster({ ...storage, get: async () => "bad" }, first.pointer),
    /hash/,
  );
  await assert.rejects(
    readMaster(storage, { ...first.pointer, dataVersion: "wrong" }),
    /version/,
  );
});

test("local file pipeline reproduces JSON, rejects corruption and retains prior latest", async () => {
  const root = await mkdtemp(join(tmpdir(), "m01-"));
  const bundle = join(root, "bundle.json"),
    manifest = join(root, "manifest.json"),
    output = join(root, "output");
  const storage = fileStorage(output);
  const { bytes, pin } = pinned();
  await writeFile(bundle, bytes);
  await writeFile(
    manifest,
    JSON.stringify({
      pin,
      regressions: [
        { rulesetId: "synthetic", team: [build()], expected: "legal" },
        { rulesetId: "synthetic", team: [], expected: "illegal" },
        { rulesetId: "unknown", team: [], expected: "unsupported" },
      ],
    }),
  );
  assert.equal(await storage.latest(), null);
  assert.equal((await updateFiles(bundle, manifest, output)).status, "updated");
  const original = await storage.latest();
  assert.equal(
    (await readMaster(storage, original)).dataVersion,
    "synthetic-1",
  );
  assert.equal((await updateFiles(bundle, manifest, output)).status, "updated");
  assert.equal(await storage.compareAndSwapLatest(null, original), false);
  await writeFile(join(output, ".latest.lock"), "simulated concurrent writer");
  assert.equal(await storage.compareAndSwapLatest(original, original), false);
  await assert.rejects(storage.get("../outside"), /Invalid/);
  await assert.rejects(storage.putIfAbsent("invalid", "bad"), /Invalid/);
  await assert.rejects(
    storage.compareAndSwapLatest(original, { key: "invalid" }),
    /Invalid/,
  );
  await writeFile(manifest, JSON.stringify({ pin, regressions: [] }));
  assert.equal(
    (await updateFiles(bundle, manifest, output)).status,
    "retained",
  );
  await writeFile(
    manifest,
    JSON.stringify({
      pin,
      regressions: [{ rulesetId: "synthetic", team: [], expected: "legal" }],
    }),
  );
  assert.equal(
    (await updateFiles(bundle, manifest, output)).status,
    "retained",
  );
  await writeFile(bundle, "broken");
  assert.equal(
    (await updateFiles(bundle, manifest, output)).status,
    "retained",
  );
  assert.deepEqual(await storage.latest(), original);
  await writeFile(join(output, original.key), "corrupted");
  await assert.rejects(readMaster(storage, original), /hash/);
  await writeFile(join(output, "latest.json"), "broken");
  await assert.rejects(storage.latest());
  await writeFile(
    join(output, "latest.json"),
    JSON.stringify({ key: original.key, sha256: "invalid" }),
  );
  await assert.rejects(storage.latest(), /Invalid/);
});

test("invalid data versions reject generation and preserve a readable file latest", async () => {
  const root = await mkdtemp(join(tmpdir(), "m01-version-"));
  const storage = fileStorage(root);
  const update = (input) => {
    const { bytes, pin } = pinned(input);
    return updateMaster({
      storage,
      pin,
      acquire: async () => bytes,
      regress: async () => true,
    });
  };
  const first = await update(fixture());
  assert.equal(first.status, "updated");
  const original = await readFile(join(root, "latest.json"));
  for (const version of [undefined, null, 123, true, [], {}, "", "INVALID"]) {
    const input = fixture();
    if (version === undefined) delete input.dataVersion;
    else input.dataVersion = version;
    assert.throws(() => make(input), /Unknown master version/);
    const result = await update(input);
    assert.equal(result.status, "retained");
    assert.match(result.reason, /Unknown master version/);
    assert.deepEqual(await readFile(join(root, "latest.json")), original);
    assert.deepEqual(await storage.latest(), first.pointer);
    assert.equal(
      (await readMaster(storage, await storage.latest())).dataVersion,
      "synthetic-1",
    );
  }
  assert.equal((await update(fixture())).status, "updated");
});

test("file staging failures allow identical retries and never replace immutable objects", async (t) => {
  for (const method of ["writeFile", "sync"]) {
    await t.test(method, async (t) => {
      const root = await mkdtemp(join(tmpdir(), "m01-staging-"));
      const storage = fileStorage(root);
      const { bytes, pin } = pinned();
      const key = `masters/synthetic-1/${hash(encode(make()))}.json`;
      const options = {
        storage,
        pin,
        acquire: async () => bytes,
        regress: async () => true,
      };
      const probe = await open(join(root, "probe"), "wx");
      const prototype = Object.getPrototypeOf(probe);
      await probe.close();
      const write = prototype.writeFile;
      const failure = t.mock.method(prototype, method, async function () {
        if (method === "writeFile") await write.call(this, "partial");
        throw Object.assign(new Error("simulated disk failure"), {
          code: "ENOSPC",
        });
      });
      const failed = await updateMaster(options);
      failure.mock.restore();
      assert.equal(failed.status, "unavailable");
      assert.match(failed.reason, /simulated disk failure/);
      assert.equal(await storage.latest(), null);
      await assert.rejects(storage.get(key), { code: "ENOENT" });
      assert.deepEqual(await readdir(join(root, "masters/synthetic-1")), []);
      const retried = await updateMaster(options);
      assert.equal(retried.status, "updated");
      assert.equal(hash(await storage.get(key)), retried.pointer.sha256);
      await storage.putIfAbsent(key, "must not replace existing bytes");
      assert.equal(hash(await storage.get(key)), retried.pointer.sha256);
      assert.deepEqual(await readdir(join(root, "masters/synthetic-1")), [
        key.split("/").at(-1),
      ]);
    });
  }
});

test("lock release failures preserve committed update results and report warnings", async (t) => {
  for (const method of ["close", "unlink"]) {
    for (const existing of [false, true]) {
      await t.test(`${method}, existing latest: ${existing}`, async (t) => {
        const root = await mkdtemp(join(tmpdir(), "m01-release-"));
        const storage = fileStorage(root);
        const update = (input) => {
          const { bytes, pin } = pinned(input);
          return updateMaster({
            storage,
            pin,
            acquire: async () => bytes,
            regress: async () => true,
          });
        };
        if (existing) assert.equal((await update(fixture())).status, "updated");
        const warnings = t.mock.method(process, "emitWarning", () => {});
        const failure = new Error("simulated lock release failure");
        const originalOpen = fsPromises.open;
        const originalUnlink = fsPromises.unlink;
        t.mock.method(fsPromises, "open", async (...args) => {
          const handle = await originalOpen(...args);
          if (method === "close" && args[0] === join(root, ".latest.lock")) {
            const close = handle.close.bind(handle);
            t.mock.method(handle, "close", async () => {
              await close();
              throw failure;
            });
          }
          return handle;
        });
        t.mock.method(fsPromises, "unlink", async (path) => {
          if (method === "unlink" && path === join(root, ".latest.lock"))
            throw failure;
          return originalUnlink(path);
        });
        syncBuiltinESMExports();
        t.after(() => {
          t.mock.restoreAll();
          syncBuiltinESMExports();
        });
        const input = fixture();
        input.dataVersion = "synthetic-2";
        const result = await update(input);
        assert.equal(result.status, "updated");
        assert.equal(result.pointer.dataVersion, "synthetic-2");
        assert.deepEqual(result.pointer, await storage.latest());
        assert.equal(
          (await readMaster(storage, result.pointer)).dataVersion,
          "synthetic-2",
        );
        assert.equal(warnings.mock.callCount(), 1);
        assert.equal(warnings.mock.calls[0].arguments[0], failure);
        if (method === "close")
          assert.ok(!(await readdir(root)).includes(".latest.lock"));
      });
    }
  }
});

test("file storage permanently binds versions across retries, historical reuse and concurrent writers", async () => {
  const root = await mkdtemp(join(tmpdir(), "m01-binding-"));
  const update = (input, storage = fileStorage(root)) => {
    const { bytes, pin } = pinned(input);
    return updateMaster({
      storage,
      pin,
      acquire: async () => bytes,
      regress: async () => true,
    });
  };
  const first = await update(fixture());
  assert.equal(first.status, "updated");
  assert.equal((await update(fixture())).status, "updated");
  const changed = fixture();
  changed.moves[0].basePower++;
  const conflict = await update(changed);
  assert.equal(conflict.status, "retained");
  assert.match(conflict.reason, /version content conflict/);
  assert.deepEqual(await fileStorage(root).latest(), first.pointer);
  const next = fixture();
  next.dataVersion = "synthetic-2";
  const second = await update(next);
  assert.equal(second.status, "updated");
  assert.match((await update(changed)).reason, /version content conflict/);
  assert.deepEqual(await fileStorage(root).latest(), second.pointer);
  assert.equal((await update(fixture())).status, "updated");

  // Both writers pass acquisition before either can register the same new version.
  let arrived = 0,
    release;
  const ready = new Promise((resolve) => {
    release = resolve;
  });
  const concurrent = (input) => {
    input.dataVersion = "synthetic-3";
    const adapter = fileStorage(root);
    return update(input, {
      ...adapter,
      putIfAbsent: async (key, bytes) => {
        if (key.startsWith("versions/")) {
          if (++arrived === 2) release();
          await ready;
        }
        await adapter.putIfAbsent(key, bytes);
      },
    });
  };
  const results = await Promise.all([
    concurrent(fixture()),
    concurrent(changed),
  ]);
  assert.equal(
    results.filter((result) => result.status === "updated").length,
    1,
  );
  assert.match(
    results.find((result) => result.status !== "updated").reason,
    /version content conflict/,
  );
  const winner = results.find((result) => result.status === "updated");
  assert.deepEqual(await fileStorage(root).latest(), winner.pointer);
  assert.equal(
    await readFile(join(root, "versions/synthetic-3.sha256"), "utf8"),
    winner.pointer.sha256,
  );
});

test("checked-in pinned source and manifest reproduce a readable versioned artifact", async () => {
  const output = await mkdtemp(join(tmpdir(), "m01-fixture-"));
  const result = await updateFiles(
    new URL("../../tests/fixtures/master/synthetic-v1.json", import.meta.url),
    new URL("../../tests/fixtures/master/manifest-v1.json", import.meta.url),
    output,
  );
  assert.equal(result.status, "updated");
  assert.equal(
    (await readMaster(fileStorage(output), result.pointer)).schemaVersion,
    1,
  );
});

test("form items and nature IDs are checked independently", () => {
  const input = fixture();
  input.species[1].requiredItems = ["item", "otheritem"];
  const master = make(input);
  assert.equal(
    checkTeam(master, "synthetic", [build("form")]).status,
    "illegal",
  );
  assert.equal(
    checkTeam(master, "synthetic", [{ ...build("form"), itemId: "item" }])
      .status,
    "legal",
  );
  master.rulesets[0].items.push("otheritem");
  assert.equal(
    checkTeam(master, "synthetic", [{ ...build("form"), itemId: "otheritem" }])
      .status,
    "legal",
  );
  for (const natureId of [null, "adamant", "quirky"])
    assert.equal(
      checkTeam(master, "synthetic", [{ ...build(), natureId }]).status,
      "legal",
    );
  assert.equal(
    checkTeam(master, "synthetic", [{ ...build(), natureId: "notanature" }])
      .status,
    "illegal",
  );
  for (const condition of [
    { requiredMove: "first" },
    { requiredAbility: "ability" },
    { battleOnly: "base" },
    { requiredItems: null },
    { requiredItems: [""] },
  ]) {
    const broken = fixture();
    Object.assign(broken.species[1], condition);
    assert.throws(() => make(broken), /form/);
  }
});

test("failed CAS returns the published pointer even on a first update", async () => {
  for (const existing of [false, true]) {
    const root = await mkdtemp(join(tmpdir(), "m01-cas-"));
    const adapter = fileStorage(root);
    async function publish(version, storage = adapter) {
      const input = fixture();
      input.dataVersion = version;
      const { bytes, pin } = pinned(input);
      return updateMaster({
        storage,
        pin,
        acquire: async () => bytes,
        regress: async () => true,
      });
    }
    if (existing) await publish("old");
    let winner;
    const result = await publish("loser", {
      ...adapter,
      compareAndSwapLatest: async (previous, next) => {
        winner = await publish("winner");
        return adapter.compareAndSwapLatest(previous, next);
      },
    });
    assert.equal(winner.status, "updated");
    assert.equal(result.status, "retained");
    assert.deepEqual(result.pointer, winner.pointer);
  }
});

test("validates optional pinned critical metadata without rewriting legacy masters", () => {
  assert.equal(make().moves[0].critRatio, undefined);
  for (const critRatio of [0, 1, 2, 3, 4]) {
    const input = fixture();
    Object.assign(input.moves[0], { critRatio, willCrit: false });
    assert.equal(make(input).moves[0].critRatio, critRatio);
  }
  for (const attrs of [
    { critRatio: -1 },
    { critRatio: 5 },
    { critRatio: 1.5 },
    { critRatio: null },
    { willCrit: 1 },
    { willCrit: null },
  ]) {
    const input = fixture();
    Object.assign(input.moves[0], attrs);
    assert.throws(() => make(input), /critical/);
  }
});
