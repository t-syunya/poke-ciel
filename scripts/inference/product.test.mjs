import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { createApi } from "../../apps/api/src/app.mjs";
import {
  inferenceCalculationExpiry,
  inferenceCalculations,
  watchInferenceCalculationExpiry,
} from "../../apps/web/src/inferenceCalculationModel.ts";
import {
  inferenceReason,
  inferenceStatRanges,
} from "../../apps/web/src/inferencePresentation.ts";
import { runObservationInference } from "../../apps/web/src/observationInferenceModel.ts";
import { attachObservationInference } from "../../apps/web/src/observationInferencePersistence.ts";
import {
  finishTemporarySet,
  finishTemporaryValues,
  TemporaryBattles,
} from "../../packages/database/src/temporary.mjs";
import {
  assertTemporaryEnvelopeLive,
  inferenceResultSchema,
  observationSchema,
  savedInferenceResult,
  temporaryEnvelopeSchema,
  workerResponseSchema,
} from "../../packages/domain/src/index.ts";
import { TEMPORARY_BYTES } from "../../packages/domain/src/temporary-limits.ts";
import {
  generateCandidates,
  generateCandidatesAsync,
  inferGeneratedCandidates,
  productCandidateProfiles,
} from "../../packages/inference/src/candidates.ts";
import { createInferenceHost } from "../../packages/inference/src/host.ts";
import {
  damageLikelihood,
  displayPercent,
  integerHp,
} from "../../packages/inference/src/hp.ts";
import {
  applyMetaPrior,
  metaCandidateOrdering,
} from "../../packages/inference/src/meta-prior.ts";
import { observedSpeedConstraints } from "../../packages/inference/src/observed-speed.ts";
import { supplyProductCandidates } from "../../packages/inference/src/product-supply.ts";
import {
  infer,
  selectCandidates,
} from "../../packages/inference/src/search.ts";
import { createInferenceHandler } from "../../packages/inference/src/worker.ts";
import { normalizeMaster } from "../../packages/master/src/catalog.mjs";
import { normalizeSynthetic } from "../../packages/meta/src/index.ts";
import {
  sweepTemporary,
  TEMPORARY_MS,
} from "../../packages/storage/src/retention.mjs";

const base = JSON.parse(
  await readFile(
    new URL("../../tests/fixtures/domain/build-v1.json", import.meta.url),
  ),
);

function metaFixture() {
  return {
    status: "fresh",
    version: "a".repeat(64),
    data: normalizeSynthetic(
      {
        showdownId: "synthetic",
        format: "Singles",
        season: "Current",
        date: null,
        rows: [
          {
            category: "ability",
            rank: 1,
            name: "ability",
            percentage: "60%",
            percentage_value: 60,
          },
          {
            category: "move",
            rank: 1,
            name: "synthetic",
            percentage: "20%",
            percentage_value: 20,
          },
          {
            category: "move",
            rank: 2,
            name: "zero",
            percentage: "0%",
            percentage_value: 0,
          },
        ],
      },
      "synthetic",
      {
        species: { synthetic: "合成" },
        ability: { ability: "特性" },
        move: { synthetic: "技", zero: "ゼロ" },
        held_item: {},
        stat_alignment: {},
        teammate: {},
      },
      0,
    ),
  };
}

test("M06 marginals rank without multiplying probabilities or excluding absent/zero sets", () => {
  const result = metaFixture();
  const pool = [
    {
      build: { ...base, id: "unlisted", moves: ["absent"] },
      usage: null,
      stage: "unlisted",
    },
    {
      build: { ...base, id: "zero", moves: ["zero"] },
      usage: null,
      stage: "unlisted",
    },
    {
      build: { ...base, id: "common", abilityId: "ability" },
      usage: null,
      stage: "unlisted",
    },
  ];
  const rated = applyMetaPrior(pool, "synthetic", result.version, result);
  assert.equal(rated.metaVersion, result.version);
  assert.deepEqual(
    rated.pool.map((c) => c.build.id),
    ["common", "zero", "unlisted"],
  );
  assert.equal(rated.pool[0].usage, 0.4); // arithmetic mean, not 0.6 * 0.2
  assert.equal(rated.pool[1].usage, 0);
  assert.equal(rated.pool[1].stage, "rare");
  assert.equal(rated.pool[2].usage, null);
  assert.equal(pool[2].usage, null);
  for (const invalid of [
    null,
    { status: "unavailable", version: null, data: null },
    { ...result, version: "b".repeat(64) },
    { ...result, data: { ...result.data, speciesId: "other" } },
    { ...result, data: { ...result.data, source: "unreviewed" } },
    { ...result, data: { ...result.data, groups: {} } },
  ]) {
    const fallback = applyMetaPrior(
      rated.pool,
      "synthetic",
      result.version,
      invalid,
    );
    assert.equal(fallback.metaVersion, null);
    assert.equal(fallback.pool.length, 3);
    assert.ok(
      fallback.pool.every((c) => c.usage === null && c.stage === "unlisted"),
    );
  }
  assert.equal(
    applyMetaPrior(pool, "synthetic", null, result).metaVersion,
    null,
  );
  assert.equal(
    applyMetaPrior(pool, "synthetic", result.version, {
      ...result,
      status: "stale",
    }).pool[0].usage,
    0.4,
  );
});

test("product M06 load is battle scoped, pinned and cancelled/expired without revival", async () => {
  let time = Date.parse("2029-12-31T00:00:00Z");
  const envelope = {
    schemaVersion: 1,
    battleId: id(80),
    ownerId: "owner",
    revision: 7,
    lastAcceptedEditAt: time,
    finishedAt: null,
    deletedAt: null,
    payload: observation(),
  };
  let snapshot;
  let submitted;
  let errors = 0;
  let query;
  const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
  const start = (value) => {
    snapshot = value;
    return {
      submit(request) {
        submitted = request;
        return true;
      },
      dispose() {},
    };
  };
  const run = (loadMeta) =>
    runObservationInference(
      envelope,
      async () => ({ dataVersion: "test", master: {} }),
      start,
      () => {},
      () => errors++,
      () => time,
      () => id(999),
      loadMeta,
    );
  const stop = run(async (input) => {
    query = input;
    return metaFixture();
  });
  await flush();
  assert.equal(query.battleId, envelope.battleId);
  assert.equal(query.revision, 7);
  assert.equal(query.speciesId, "synthetic");
  assert.equal(snapshot.versions.metaVersion, "a".repeat(64));
  assert.equal(snapshot.pool[0].usage, 0.2);
  assert.equal(submitted.versions.metaVersion, snapshot.versions.metaVersion);
  stop();
  assert.equal(query.signal.aborted, true);
  snapshot = null;
  let finish;
  const cancel = run((input) => {
    query = input;
    return new Promise((resolve) => {
      finish = resolve;
    });
  });
  await flush();
  cancel();
  finish(metaFixture());
  await flush();
  assert.equal(snapshot, null);
  assert.equal(query.signal.aborted, true);
  run(async () => {
    throw new Error("offline");
  });
  await flush();
  assert.equal(snapshot.versions.metaVersion, null);
  assert.equal(snapshot.pool.length, 1);
  assert.equal(snapshot.pool[0].usage, null);
  snapshot = null;
  run(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  await flush();
  time = Date.parse(envelope.payload.expiresAt);
  finish(metaFixture());
  await flush();
  assert.equal(snapshot, null);
  assert.equal(errors, 1);
});

test("finite allocation endpoints respect rule caps and interleave before truncation", async () => {
  const raw = JSON.parse(
    await readFile(
      new URL("../../tests/fixtures/master/synthetic-v1.json", import.meta.url),
    ),
  );
  const master = normalizeMaster(raw, {
    commit: raw.commit,
    sha256: "a".repeat(64),
  });
  const rule = master.rulesets[0];
  const saved = {
    ...base,
    speciesId: "base",
    level: 50,
    natureId: "hardy",
    statPoints: { hp: 1, atk: 0, def: 0, spa: 0, spd: 0, spe: 0 },
    abilityId: "ability",
    itemId: null,
    moves: ["first"],
  };
  const original = structuredClone(saved);
  const profiles = productCandidateProfiles(master, rule.id, saved);
  assert.equal(profiles.length, 8);
  assert.deepEqual(profiles[0].statPoints, saved.statPoints);
  const generate = () =>
    generateCandidates(master, rule.id, "base", profiles, [], {
      maxVisits: 8,
    });
  const result = generate();
  assert.equal(result.scope.complete, false);
  assert.equal(result.scope.visited, 8);
  assert.equal(result.pool.length, 8);
  assert.ok(result.pool.some((c) => c.build.statPoints.hp === 32));
  assert.ok(result.pool.some((c) => c.build.statPoints.spe === 32));
  assert.ok(result.pool.every((c) => c.build.moves.join() === "first"));
  assert.deepEqual(generate(), result);
  assert.deepEqual(saved, original);
  rule.maxPoints = 7;
  assert.ok(
    productCandidateProfiles(master, rule.id, saved).every(
      (p) => Object.values(p.statPoints).reduce((a, b) => a + b, 0) <= 7,
    ),
  );
  rule.maxPoints = 0;
  const zero = {
    ...saved,
    statPoints: { hp: 0, atk: 0, def: 0, spa: 0, spd: 0, spe: 0 },
  };
  assert.equal(productCandidateProfiles(master, rule.id, zero).length, 1);
  for (const maxPoints of [-1, 1.5, NaN]) {
    rule.maxPoints = maxPoints;
    assert.equal(productCandidateProfiles(master, rule.id, saved).length, 1);
  }
  assert.equal(productCandidateProfiles({}, rule.id, saved).length, 1);
  assert.equal(
    productCandidateProfiles(master, rule.id, { ...saved, natureId: null })
      .length,
    1,
  );
  assert.throws(() =>
    productCandidateProfiles(master, rule.id, { ...saved, level: -1 }),
  );
});

test("catalog generation adds legal unlisted sets, recalculates stats and bounds exploration", async () => {
  const raw = JSON.parse(
    await readFile(
      new URL("../../tests/fixtures/master/synthetic-v1.json", import.meta.url),
    ),
  );
  const master = normalizeMaster(raw, {
    commit: raw.commit,
    sha256: "a".repeat(64),
  });
  const profile = {
    level: 50,
    natureId: "hardy",
    statPoints: { hp: 0, atk: 0, def: 0, spa: 0, spd: 0, spe: 0 },
  };
  const listed = {
    ...base,
    ...profile,
    speciesId: "base",
    abilityId: "ability",
    itemId: null,
    moves: ["first"],
  };
  const rule = master.rulesets[0].id;
  const generated = generateCandidates(
    master,
    rule,
    "base",
    [profile],
    [
      { build: listed, usage: 0.5 },
      { build: { ...listed, moves: ["second"] }, usage: 0 },
    ],
    { maxVisits: 100 },
  );
  assert.equal(generated.scope.complete, true);
  assert.equal(generated.pool[0].stage, "common");
  assert.equal(generated.pool[1].stage, "rare");
  assert.ok(
    generated.pool.some(
      (c) => c.stage === "unlisted" && c.build.itemId === "item",
    ),
  );
  assert.ok(
    generated.pool.every(
      (c) => c.build.stats.hp === 125 && c.build.stats.spe === 70,
    ),
  );
  assert.equal(
    new Set(generated.pool.map((c) => c.build.id)).size,
    generated.pool.length,
  );
  assert.equal(
    generated.pool.filter(
      (c) =>
        c.build.moves.length === 1 &&
        c.build.moves[0] === "first" &&
        c.build.itemId === null,
    ).length,
    1,
  );
  assert.equal(listed.stats.hp, 1);
  const bounded = generateCandidates(master, rule, "base", [profile], [], {
    maxVisits: 1,
  });
  assert.equal(bounded.pool.length, 1);
  assert.equal(bounded.scope.complete, false);
  assert.equal(bounded.scope.cutoffReason, "generation-visit-limit");
  const zero = generateCandidates(master, rule, "base", [profile], [], {
    maxVisits: 0,
  });
  assert.equal(zero.pool.length, 0);
  assert.equal(zero.scope.complete, false);
  const exact = generateCandidates(
    master,
    rule,
    "base",
    [],
    [{ build: listed, usage: 0 }],
    {
      maxVisits: 1,
    },
  );
  assert.equal(exact.scope.complete, true);
  assert.throws(
    () =>
      generateCandidates(
        master,
        rule,
        "base",
        [{ ...profile, natureId: null }],
        [],
        {
          maxVisits: 100,
        },
      ),
    /Unsupported candidate stat calculation/,
  );
  const generatedRequest = request();
  generatedRequest.payload.speciesId = "base";
  generatedRequest.payload.revealedInfo.moves = ["unavailable"];
  const report = await inferGeneratedCandidates(
    generatedRequest,
    bounded,
    () => {
      throw Error("No damage observation");
    },
    {
      now: Date.parse("2029-01-01T00:00:00Z"),
      expiresAt: Date.parse("2030-01-01T00:00:00Z"),
      rounding: "half-up",
      roundingVerified: false,
    },
  );
  assert.equal(report.generation.complete, false);
  assert.deepEqual(report.result.candidates, []);
  assert.deepEqual(report.result.contradictions, []);
  assert.equal(report.result.search.cutoffReason, "generation-visit-limit");
  assert.throws(() =>
    generateCandidates(master, "unknown", "base", [profile], [], {
      maxVisits: 10,
    }),
  );
  assert.throws(() =>
    generateCandidates(
      master,
      rule,
      "base",
      [profile],
      [{ build: listed, usage: NaN }],
      { maxVisits: 0 },
    ),
  );
  const constrained = structuredClone(master);
  constrained.species.find((s) => s.id === "base").requiredItems = ["item"];
  constrained.rulesets[0].bannedCombinations = [["first", "second"]];
  const legal = generateCandidates(constrained, rule, "base", [profile], [], {
    maxVisits: 100,
  });
  assert.ok(legal.scope.rejected > 0);
  assert.ok(legal.pool.length > 0);
  assert.ok(
    legal.pool.every(
      (c) => c.build.itemId === "item" && c.build.moves.length === 1,
    ),
  );
});

test("product generation and M06 weighting share the pinned request with explicit finite scope", async () => {
  const raw = JSON.parse(
    await readFile(
      new URL("../../tests/fixtures/master/synthetic-v1.json", import.meta.url),
    ),
  );
  const master = normalizeMaster(raw, {
    commit: raw.commit,
    sha256: "a".repeat(64),
  });
  const now = Date.parse("2029-12-31T00:00:00Z");
  const saved = {
    ...base,
    id: id(2),
    speciesId: "base",
    level: 50,
    natureId: "hardy",
    statPoints: { hp: 0, atk: 0, def: 0, spa: 0, spd: 0, spe: 0 },
    abilityId: "ability",
    itemId: null,
    moves: ["first"],
  };
  const observed = observation();
  observed.context.defender = saved;
  observed.context.versions = {
    dataVersion: master.dataVersion,
    rulesetId: master.rulesets[0].id,
    engineVersion: "m02-v2",
  };
  const envelope = {
    schemaVersion: 1,
    battleId: id(80),
    ownerId: "owner",
    revision: 7,
    lastAcceptedEditAt: now,
    finishedAt: null,
    deletedAt: null,
    payload: observed,
  };
  const meta = metaFixture();
  meta.data.speciesId = "base";
  meta.data.groups.move[0].id = "first";
  let snapshot;
  let submitted;
  let scope;
  let errors = 0;
  const execute = async (catalogMaster, response = meta) => {
    let finish;
    const done = new Promise((resolve) => {
      finish = resolve;
    });
    const stop = runObservationInference(
      envelope,
      async () => ({ dataVersion: master.dataVersion, master: catalogMaster }),
      (value, receive) => {
        snapshot = value;
        // Main thread transfers a finite specification and one fallback build.
        assert.equal(value.pool.length, 1);
        assert.equal(value.generation.options.maxVisits, 128);
        const handler = createInferenceHandler(
          async (controls) => {
            const generated = await supplyProductCandidates(value, controls);
            snapshot = {
              ...value,
              pool: generated.pool,
              poolComplete: generated.complete,
            };
            return generated;
          },
          calculate,
          () => ({ ...options, now, expiresAt: value.expiresAt }),
          (message) => {
            receive(message);
            if (message.kind === "result" || message.kind === "error") finish();
          },
        );
        return {
          submit(request) {
            submitted = request;
            return handler(request);
          },
          dispose() {},
        };
      },
      () => {},
      () => {
        errors++;
        finish();
      },
      () => now,
      () => id(999),
      async () => response,
      (value) => {
        scope = value;
      },
    );
    await done;
    stop();
  };
  await execute(master);
  assert.equal(errors, 0);
  assert.ok(snapshot.pool.length > 1);
  assert.equal(snapshot.poolComplete, true);
  assert.equal(scope.kind, "finite-profiles");
  assert.equal(scope.candidates, snapshot.pool.length);
  assert.equal(submitted.versions.dataVersion, master.dataVersion);
  assert.equal(submitted.versions.metaVersion, meta.version);
  assert.ok(snapshot.pool.some((c) => c.build.stats.hp === 125));
  assert.ok(snapshot.pool.some((c) => c.build.stats.hp === 157));
  assert.ok(snapshot.pool.some((c) => c.build.statPoints.spe === 32));
  assert.ok(snapshot.pool.some((c) => c.build.itemId === "item"));
  assert.ok(snapshot.pool.some((c) => c.usage === 0.4));
  assert.ok(snapshot.pool.some((c) => c.usage === 0.6));
  const { messages, post, finished } = workerMessages();
  const handler = createInferenceHandler(
    snapshot.pool,
    calculate,
    () => ({
      ...options,
      now,
      expiresAt: snapshot.expiresAt,
      poolComplete: snapshot.poolComplete,
    }),
    post,
  );
  handler(submitted);
  await finished;
  const result = messages.find((message) => message.kind === "result").payload;
  assert.equal(result.candidates.length, snapshot.pool.length);
  assert.equal(result.search.cutoffReason, null);
  assert.equal(result.versions.metaVersion, meta.version);
  assert.ok(result.candidates[0].weight > result.candidates.at(-1).weight);
  const expanded = structuredClone(master);
  expanded.rulesets[0].items = Array.from(
    { length: 100 },
    (_, i) => `item${i}`,
  );
  await execute(expanded);
  assert.equal(scope.visited, 128);
  assert.equal(scope.complete, false);
  assert.equal(snapshot.poolComplete, false);
  const truncated = await infer(submitted, snapshot.pool, calculate, {
    ...options,
    now,
    expiresAt: snapshot.expiresAt,
    poolComplete: snapshot.poolComplete,
  });
  assert.equal(truncated.result.search.cutoffReason, "generation-visit-limit");
  const controller = new AbortController();
  await assert.rejects(
    supplyProductCandidates(snapshot, {
      signal: controller.signal,
      assertLive() {},
      progress() {},
      chunkSize: 1,
      async yieldTask() {
        controller.abort();
      },
    }),
    /cancelled/,
  );
  let expired = false;
  await assert.rejects(
    supplyProductCandidates(snapshot, {
      signal: new AbortController().signal,
      assertLive() {
        if (expired) throw Error("expired");
      },
      progress() {},
      chunkSize: 1,
      async yieldTask() {
        expired = true;
      },
    }),
    /expired/,
  );
  await execute(master, { status: "unavailable", version: null, data: null });
  assert.ok(snapshot.pool.length > 1);
  assert.ok(snapshot.pool.every((c) => c.usage === null));
  for (const missing of [{}, { ...master, dataVersion: "wrong" }]) {
    await execute(missing);
    assert.equal(scope.kind, "saved-build");
    assert.equal(snapshot.poolComplete, false);
    assert.equal(snapshot.pool.length, 1);
    assert.deepEqual(snapshot.pool[0].build, saved);
  }
  assert.equal(errors, 0);
});

test("worker preserves incomplete candidate supply rather than asserting contradiction", async () => {
  const { messages, post, finished } = workerMessages();
  const handler = createInferenceHandler(
    pool,
    calculate,
    () => ({ ...options, poolComplete: false }),
    post,
  );
  const input = request();
  input.payload.revealedInfo.moves = ["missing"];
  handler(input);
  await finished;
  const result = messages.find((message) => message.kind === "result").payload;
  assert.deepEqual(result.candidates, []);
  assert.deepEqual(result.contradictions, []);
  assert.equal(result.search.cutoffReason, "generation-visit-limit");
});

test("incomplete generation cannot establish a contradiction", async () => {
  const report = await infer(
    request(),
    [],
    () => {
      throw Error("unexpected calculation");
    },
    {
      now: Date.parse("2029-01-01T00:00:00Z"),
      expiresAt: Date.parse("2030-01-01T00:00:00Z"),
      rounding: "half-up",
      roundingVerified: false,
      poolComplete: false,
    },
  );
  assert.deepEqual(report.result.contradictions, []);
  assert.equal(report.result.search.cutoffReason, "generation-visit-limit");
});
const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const build = (n, hp = 200) => ({
  ...base,
  id: id(n),
  stats: { hp, atk: 100, def: 100, spa: 100, spd: 100, spe: n },
});
const versions = {
  rulesetId: "synthetic",
  dataVersion: "test",
  engineVersion: "test",
  inferenceVersion: "m07-v1",
  metaVersion: null,
};
const calcVersions = {
  rulesetId: "synthetic",
  dataVersion: "test",
  engineVersion: "test",
};
const hp = (value, kind = "exact") => ({
  kind,
  value,
  full: null,
  fainted: null,
});
const state = {
  currentHp: null,
  ranks: {
    atk: 0,
    def: 0,
    spa: 0,
    spd: 0,
    spe: 0,
    accuracy: 0,
    evasion: 0,
  },
  status: "healthy",
  abilityId: null,
  itemId: null,
};
const observation = (n = 1) => ({
  schemaVersion: 1,
  revision: 0,
  id: id(100 + n),
  battleId: id(80),
  targetPokemonId: id(2),
  eventId: id(200 + n),
  type: "damage",
  payload: { before: hp(200), after: hp(180) },
  context: {
    versions: calcVersions,
    attacker: build(1),
    defender: build(2),
    attackerState: state,
    defenderState: state,
    moveId: "synthetic",
    weather: null,
    terrain: null,
    attackerScreens: {
      reflect: false,
      lightScreen: false,
      auroraVeil: false,
    },
    defenderScreens: {
      reflect: false,
      lightScreen: false,
      auroraVeil: false,
    },
    critical: false,
  },
  reliability: "verified",
  enabled: true,
  expiresAt: "2030-01-01T00:00:00.000Z",
});
const request = (observations = []) => ({
  protocolVersion: 1,
  requestId: id(90),
  revision: 0,
  versions,
  kind: "infer",
  payload: {
    targetPokemonId: id(2),
    speciesId: "synthetic",
    revealedInfo: {
      schemaVersion: 1,
      revision: 0,
      pokemonId: id(2),
      moves: [],
      abilityId: null,
      itemId: { kind: "unknown" },
    },
    observations,
  },
});
// 進捗やキャンセルの通知では、後続の推論が完了したとは判断できない。
function workerMessages() {
  const messages = [];
  const { promise, resolve } = Promise.withResolvers();
  return {
    messages,
    finished: promise,
    post(message) {
      messages.push(message);
      if (message.kind === "result" || message.kind === "error") resolve();
    },
  };
}

const pool = [1, 2, 3].map((n) => ({
  build: build(n),
  usage: n === 3 ? null : 0.5,
  stage: n === 1 ? "common" : n === 2 ? "rare" : "unlisted",
}));
const options = {
  now: 0,
  expiresAt: 1000,
  rounding: "half-up",
  roundingVerified: false,
  yieldTask: async () => {},
};
const calculate = (context) => ({
  status: "success",
  versions: calcVersions,
  verified: true,
  distribution: {
    condition: "on-hit",
    outcomes: [
      {
        damage: 20,
        probability: context?.defender?.stats.spe === 2 ? 0.75 : 0.25,
      },
      {
        damage: 30,
        probability: context?.defender?.stats.spe === 2 ? 0.25 : 0.75,
      },
    ],
  },
});

const run = (observations = [], settings = options, calculator = calculate) =>
  infer(request(observations), pool, calculator, settings);

test("calculation expiry rearms at the browser limit and clears only at the actual deadline", () => {
  let now = 0;
  const expiry = 37 * 24 * 60 * 60 * 1000;
  let expired = 0;
  let callback;
  let delay;
  let cancelled = 0;
  const cancel = watchInferenceCalculationExpiry(
    expiry,
    () => expired++,
    () => now,
    (next, ms) => {
      callback = next;
      delay = ms;
      return () => cancelled++;
    },
  );
  assert.equal(delay, 2 ** 31 - 1);
  now = delay;
  callback();
  assert.equal(expired, 0);
  assert.equal(delay, expiry - now);
  now = expiry - 1;
  callback();
  assert.equal(delay, 1);
  assert.equal(expired, 0);
  now++;
  callback();
  assert.equal(expired, 1);
  cancel();
  assert.equal(cancelled, 1);
});

test("default and maximum generated inference round-trip through migrated SQLite without losing diagnostics", async () => {
  const raw = JSON.parse(
    await readFile(
      new URL("../../tests/fixtures/master/synthetic-v1.json", import.meta.url),
    ),
  );
  const master = normalizeMaster(raw, {
    commit: raw.commit,
    sha256: "a".repeat(64),
  });
  master.rulesets[0].bannedCombinations = [];
  master.species[0].abilities = Array.from(
    { length: 16 },
    (_, n) => `ability${n}`,
  );
  master.rulesets[0].items = Array.from({ length: 16 }, (_, n) => `item${n}`);
  const saved = {
    ...base,
    speciesId: "base",
    level: 50,
    natureId: "hardy",
    statPoints: { hp: 1, atk: 0, def: 0, spa: 0, spd: 0, spe: 0 },
    abilityId: "ability0",
    moves: ["first"],
  };
  const now = Date.parse("2029-12-31T00:00:00Z");
  for (const maxVisits of [128, 4096]) {
    const generated = generateCandidates(
      master,
      master.rulesets[0].id,
      "base",
      productCandidateProfiles(master, master.rulesets[0].id, saved),
      [],
      { maxVisits },
    );
    assert.equal(generated.scope.visited, maxVisits);
    assert.equal(generated.pool.length, maxVisits);
    const source = observationSchema.parse({
      ...observation(),
      context: {
        ...observation().context,
        versions: {
          ...calcVersions,
          dataVersion: master.dataVersion,
          rulesetId: master.rulesets[0].id,
        },
        defender: { ...generated.pool[0].build, id: id(2) },
      },
    });
    const req = {
      ...request([source]),
      versions: { ...versions, ...source.context.versions },
      payload: { ...request([source]).payload, speciesId: "base" },
    };
    const { messages, post, finished } = workerMessages();
    createInferenceHandler(
      async () => ({
        pool: generated.pool,
        complete: false,
        scope: {
          kind: "finite-profiles",
          visited: maxVisits,
          candidates: generated.pool.length,
          complete: false,
        },
      }),
      calculate,
      () => ({ ...options, now, expiresAt: Date.parse(source.expiresAt) }),
      post,
    )(req);
    await finished;
    const response = messages.at(-1);
    assert.equal(response.kind, "result");
    const result = response.payload;
    assert.equal(result.candidates.length, maxVisits);
    assert.equal(result.search.generation.visited, maxVisits);
    const envelope = {
      schemaVersion: 1,
      battleId: source.battleId,
      ownerId: "owner",
      revision: 0,
      lastAcceptedEditAt: now,
      finishedAt: null,
      deletedAt: null,
      payload: source,
    };
    const attached = await attachObservationInference(
      envelope,
      result,
      req.payload.revealedInfo,
      now,
    );
    const mutation = {
      schemaVersion: 1,
      operation: "edit",
      mutationId: id(990),
      baseRevision: 0,
      payload: attached,
    };
    assert.ok(Buffer.byteLength(JSON.stringify(mutation)) < TEMPORARY_BYTES);
    assert.ok(
      Buffer.byteLength(JSON.stringify(attached)) <
        Buffer.byteLength(
          JSON.stringify({
            ...source,
            savedInference: {
              source: JSON.stringify(source),
              revealedInfo: req.payload.revealedInfo,
              result,
            },
          }),
        ),
    );
    const sql = new DatabaseSync(":memory:");
    try {
      sql.exec("PRAGMA foreign_keys=ON; BEGIN");
      for (const name of ["0000_temporary.sql", "0001_mutations.sql"])
        sql.exec(
          await readFile(
            new URL(
              `../../packages/database/temporary-migrations/${name}`,
              import.meta.url,
            ),
            "utf8",
          ),
        );
      sql
        .prepare("INSERT INTO temporary_battles VALUES (?,?,0,?,NULL,NULL,?)")
        .run(source.battleId, "owner", now, JSON.stringify(source));
      sql
        .prepare("INSERT INTO temporary_mutations VALUES (?,?,?,?,?,?)")
        .run("owner", id(991), source.battleId, "a".repeat(64), 0, now);
      sql.exec(
        await readFile(
          new URL(
            "../../packages/database/temporary-migrations/0002_inference_capacity.sql",
            import.meta.url,
          ),
          "utf8",
        ),
      );
      sql.exec("COMMIT");
      assert.equal(
        sql.prepare("SELECT count(*) AS n FROM temporary_mutations").get().n,
        1,
      );
      const db = {
        prepare(query) {
          return {
            bind(...args) {
              return {
                first: async () => sql.prepare(query).get(...args) ?? null,
                run: async () => ({
                  success: true,
                  ...sql.prepare(query).run(...args),
                }),
              };
            },
          };
        },
        async batch(statements) {
          sql.exec("BEGIN");
          try {
            const result = [];
            for (const statement of statements)
              result.push(await statement.run());
            sql.exec("COMMIT");
            return result;
          } catch (error) {
            sql.exec("ROLLBACK");
            throw error;
          }
        },
      };
      const permanent = {
        prepare(query) {
          return {
            bind() {
              return {
                first: async () =>
                  query.includes("resource_access")
                    ? { status: "approved" }
                    : null,
              };
            },
          };
        },
      };
      const origin = "https://example.test";
      const api = createApi(
        permanent,
        { origin },
        { api: { getSession: async () => ({ user: { id: "owner" } }) } },
        () => now,
      );
      const send = (path, body) =>
        api.request(
          `${origin}/api/temporary/${source.battleId}${path}`,
          {
            method: body === undefined ? "GET" : "POST",
            headers: { origin },
            ...(body === undefined ? {} : { body: JSON.stringify(body) }),
          },
          { TEMPORARY_DB: db },
        );
      for (let replay = 0; replay < 2; replay++) {
        const response = await send("/sync", mutation);
        assert.equal(response.status, 200);
        assert.deepEqual(await response.json(), {
          id: source.battleId,
          revision: 1,
        });
      }
      const read = await send("");
      assert.equal(read.status, 200);
      const restored = temporaryEnvelopeSchema.parse(await read.json());
      assert.deepEqual(
        savedInferenceResult(restored.payload.savedInference),
        result,
      );
      assert.ok(
        inferenceCalculations(
          restored,
          result,
          "most-likely",
          undefined,
          now + 1,
        ).length,
      );
      sql
        .prepare("UPDATE temporary_battles SET deleted_at=?,payload=NULL")
        .run(now);
      assert.equal(
        sql.prepare("SELECT count(*) AS n FROM temporary_mutations").get().n,
        0,
      );
    } finally {
      sql.close();
    }
  }
});

test("equivalence diagnostics sum weights after constraints without discarding members", async () => {
  const first = { build: build(1), usage: 0.5, stage: "common" };
  const second = {
    build: { ...structuredClone(first.build), id: id(4), revision: 1 },
    usage: 0.25,
    stage: "rare",
  };
  const candidates = [first, second, pool[1]];
  const original = structuredClone(candidates);
  const report = await infer(
    request([observation()]),
    candidates,
    calculate,
    options,
  );
  assert.equal(report.result.candidates.length, 3);
  assert.equal(report.equivalenceGroups.length, 2);
  const group = report.equivalenceGroups.find(
    (row) => row.candidateIds.length === 2,
  );
  assert.deepEqual(group.candidateIds, [id(1), id(4)]);
  assert.equal(group.scope, "evaluated-contexts");
  assert.equal(
    group.weight,
    report.result.candidates
      .filter((row) => group.candidateIds.includes(row.build.id))
      .reduce((sum, row) => sum + row.weight, 0),
  );
  assert.equal(report.result.evidence.length, 3);
  assert.deepEqual(candidates, original);
  const constrained = request([observation()]);
  constrained.payload.revealedInfo.moves = ["unknownmove"];
  const empty = await infer(constrained, candidates, calculate, options);
  assert.deepEqual(empty.equivalenceGroups, []);
});

test("equivalence groups survive Worker and JSON transport without pruning candidates", async () => {
  const candidates = [
    pool[0],
    {
      ...pool[0],
      build: { ...structuredClone(pool[0].build), id: id(4) },
    },
  ];
  for (const verified of [true, false]) {
    const { messages, post, finished } = workerMessages();
    const handler = createInferenceHandler(
      candidates,
      (context) => ({ ...calculate(context), verified }),
      () => options,
      post,
    );
    handler(request([observation()]));
    await finished;
    const result = workerResponseSchema.parse(
      JSON.parse(
        JSON.stringify(messages.find((message) => message.kind === "result")),
      ),
    ).payload;
    assert.equal(result.candidates.length, 2);
    assert.equal(result.evidence.length, 2);
    assert.equal(result.equivalenceGroups.length, verified ? 1 : 2);
    assert.equal(
      result.equivalenceGroups[0].candidateIds.length,
      verified ? 2 : 1,
    );
    assert.deepEqual(
      inferenceResultSchema.parse(JSON.parse(JSON.stringify(result))),
      result,
    );
    const { equivalenceGroups, ...legacy } = result;
    assert.equal(
      Object.hasOwn(inferenceResultSchema.parse(legacy), "equivalenceGroups"),
      false,
    );
    for (const invalid of [
      null,
      undefined,
      [],
      [{ ...equivalenceGroups[0], candidateIds: [] }],
      [{ ...equivalenceGroups[0], candidateIds: ["unknown"] }],
      [...equivalenceGroups, equivalenceGroups[0]],
      equivalenceGroups.map((group) => ({ ...group, weight: 0 })),
      equivalenceGroups.map((group) => ({ ...group, scope: "all-contexts" })),
    ])
      assert.throws(() =>
        inferenceResultSchema.parse({ ...legacy, equivalenceGroups: invalid }),
      );
  }
});

test("equivalence requires verified complete evidence and identical calculation distributions", async () => {
  const candidates = [
    pool[0],
    {
      ...pool[0],
      build: { ...structuredClone(pool[0].build), id: id(4) },
    },
  ];
  const separate = async (
    observations,
    calculator = calculate,
    settings = options,
  ) => {
    const report = await infer(
      request(observations),
      candidates,
      calculator,
      settings,
    );
    assert.equal(report.equivalenceGroups.length, 2);
    assert.ok(
      report.equivalenceGroups.every(
        (group) => group.candidateIds.length === 1,
      ),
    );
  };
  await separate([]);
  await separate([{ ...observation(), reliability: "unverified" }]);
  await separate([observation()], () => ({
    status: "unsupported",
    versions: calcVersions,
    reason: "test",
  }));
  await separate([observation()], (context) => ({
    ...calculate(context),
    verified: false,
  }));
  await separate([observation()], (context) => ({
    ...calculate(context),
    status: "partial",
    assumptions: ["test"],
    warnings: ["test"],
  }));
  await separate([observation()], (context) => ({
    ...calculate(context),
    versions: { ...calcVersions, engineVersion: "other" },
  }));
  // Equal likelihood for this HP change alone cannot prove equal distributions.
  await separate([observation()], (context) => ({
    ...calculate(context),
    distribution: {
      condition: "on-hit",
      outcomes: [
        { damage: 20, probability: 0.25 },
        { damage: context.defender.id === id(1) ? 30 : 40, probability: 0.75 },
      ],
    },
  }));
  await separate([
    observation(),
    { ...observation(2), eventId: observation().eventId },
  ]);
  await separate([observation()], calculate, {
    ...options,
    speed: [{ eventId: "unknown-speed", verified: false }],
  });
});

test("latest battle comparison applies four modes without mutating current conditions", async () => {
  const now = Date.parse("2029-12-31T00:00:00Z");
  const observed = observation();
  observed.context.critical = "unknown";
  const envelope = {
    schemaVersion: 1,
    battleId: observed.battleId,
    ownerId: "owner",
    revision: 0,
    lastAcceptedEditAt: now,
    finishedAt: null,
    deletedAt: null,
    payload: observed,
  };
  const result = (
    await run([observed], { ...options, now, expiresAt: now + 1000 })
  ).result;
  const member = (value, own) => ({
    id: value.id,
    speciesId: value.speciesId,
    startBuild: own ? { ...value, id: id(60) } : null,
    selection: { status: "unknown", order: null },
    revealed: {
      schemaVersion: 1,
      revision: 0,
      pokemonId: value.id,
      moves: [],
      abilityId: null,
      itemId: { kind: "unknown" },
    },
  });
  const battle = {
    schemaVersion: 1,
    kind: "battle",
    id: observed.battleId,
    revision: 4,
    startedAt: new Date(now).toISOString(),
    status: "active",
    versions: calcVersions,
    partyId: id(50),
    partyRevision: 0,
    result: null,
    own: [member(observed.context.attacker, true), ...Array(5).fill(null)],
    opponent: [
      member(observed.context.defender, false),
      ...Array(5).fill(null),
    ],
    latest: {
      activeSlots: { own: [id(1)], opponent: [id(2)] },
      pokemon: [observed.context.attacker, observed.context.defender].map(
        (value) => ({
          pokemonId: value.id,
          maxHp: 200,
          state: { ...structuredClone(state), currentHp: hp(7) },
        }),
      ),
      weather: "rain",
      terrain: null,
      screens: {
        own: observed.context.attackerScreens,
        opponent: observed.context.defenderScreens,
      },
    },
  };
  const master = {
    dataVersion: calcVersions.dataVersion,
    species: [],
    rulesets: [],
  };
  const original = structuredClone({ envelope, result, battle });
  for (const mode of ["most-likely", "likely", "all", "specified"]) {
    const rows = inferenceCalculations(
      envelope,
      result,
      mode,
      result.candidates[2].build.id,
      now + 1,
      battle,
      master,
    );
    assert.ok(rows.length > 0);
    assert.equal(
      rows.length,
      selectCandidates(result, mode, result.candidates[2].build.id).length,
    );
    for (const row of rows) {
      assert.equal(row.context.weather, "rain");
      assert.deepEqual(row.context.defenderState.currentHp, hp(7));
      assert.equal(row.context.defender.id, observed.targetPokemonId);
      assert.equal(row.context.attacker.id, observed.context.attacker.id);
      assert.equal(row.context.moveId, observed.context.moveId);
      assert.equal(row.context.critical, "unknown");
      assert.deepEqual(row.context.attacker, observed.context.attacker);
    }
    rows[0].context.defenderState.currentHp.value++;
  }
  assert.deepEqual({ envelope, result, battle }, original);
  const attacking = structuredClone(envelope);
  [attacking.payload.context.attacker, attacking.payload.context.defender] = [
    attacking.payload.context.defender,
    attacking.payload.context.attacker,
  ];
  const attacks = inferenceCalculations(
    attacking,
    result,
    "all",
    undefined,
    now + 1,
    battle,
    master,
  );
  assert.equal(attacks[0].side, "opponent");
  assert.equal(attacks[0].context.attacker.id, observed.targetPokemonId);
  assert.equal(attacks[0].context.defender.id, observed.context.attacker.id);
  const unknown = structuredClone(battle);
  unknown.latest.pokemon[1].state.currentHp = null;
  unknown.latest.pokemon[1].state.ranks.spe = null;
  const uncertain = inferenceCalculations(
    envelope,
    result,
    "all",
    undefined,
    now + 1,
    unknown,
    master,
  );
  assert.equal(uncertain[0].context.defenderState.currentHp, null);
  assert.equal(uncertain[0].context.defenderState.ranks.spe, null);
  const knownResult = structuredClone(result);
  const knownBattle = structuredClone(battle);
  const known = (build) => ({
    ...build,
    natureId: "hardy",
    abilityId: "ability",
    statPoints: { hp: 0, atk: 0, def: 0, spa: 0, spd: 0, spe: 0 },
  });
  knownBattle.own[0].startBuild = known(knownBattle.own[0].startBuild);
  for (const candidate of knownResult.candidates)
    candidate.build = known(candidate.build);
  const knownMaster = {
    ...master,
    species: [
      {
        id: "synthetic",
        baseStats: { hp: 125, atk: 50, def: 50, spa: 50, spd: 50, spe: 50 },
        abilities: ["ability"],
        learnset: ["synthetic"],
      },
    ],
    rulesets: [
      {
        id: "synthetic",
        verified: true,
        unsupported: [],
        species: ["synthetic"],
        items: [],
        minLevel: 50,
        maxLevel: 50,
        maxMoves: 4,
        maxPoints: 32,
        bannedCombinations: [],
      },
    ],
  };
  for (const source of [envelope, attacking]) {
    const compare = () =>
      inferenceCalculations(
        source,
        knownResult,
        "all",
        undefined,
        now + 1,
        knownBattle,
        knownMaster,
      );
    assert.ok(compare().length > 0);
    for (const row of knownBattle.latest.pokemon) {
      row.maxHp = 201;
      assert.throws(compare, /入力最大HP 201.*最大HP 200/);
      row.maxHp = null;
      const currentHp = row.state.currentHp;
      row.state.currentHp = null;
      assert.ok(compare().length > 0);
      row.state.currentHp = currentHp;
      row.maxHp = 200;
    }
  }
  assert.deepEqual({ envelope, result, battle }, original);
  assert.equal(
    inferenceCalculations(envelope, result, "all", undefined, now + 1)[0]
      .context.critical,
    "unknown",
  );
  for (const bad of [
    { ...battle, id: id(999) },
    { ...battle, versions: { ...calcVersions, engineVersion: "other" } },
    { ...battle, latest: null },
    { ...battle, opponent: Array(6).fill(null) },
    { ...battle, own: Array(6).fill(null) },
    {
      ...battle,
      opponent: [
        { ...battle.opponent[0], speciesId: "other" },
        ...Array(5).fill(null),
      ],
    },
    {
      ...battle,
      status: "finished",
      result: {
        outcome: "unknown",
        reason: "manual",
        tags: [],
        memo: "",
        finishedAt: new Date(now).toISOString(),
      },
    },
  ])
    assert.throws(() =>
      inferenceCalculations(
        envelope,
        result,
        "all",
        undefined,
        now + 1,
        bad,
        master,
      ),
    );
  assert.throws(() =>
    inferenceCalculations(
      envelope,
      result,
      "all",
      undefined,
      now + 1000,
      battle,
      master,
    ),
  );
});

test("four calculation modes substitute candidates without mutating observed information", async () => {
  const now = Date.parse("2029-12-31T00:00:00Z");
  const observed = observation();
  const envelope = {
    schemaVersion: 1,
    battleId: observed.battleId,
    ownerId: "owner",
    revision: 0,
    lastAcceptedEditAt: now,
    finishedAt: null,
    deletedAt: null,
    payload: observed,
  };
  const result = (
    await run([observed], { ...options, now, expiresAt: now + 1000 })
  ).result;
  result.candidates = result.candidates.map((row, i) => ({
    ...row,
    weight: [0.9, 0.095, 0.005][i],
  }));
  result.equivalenceGroups = result.candidates.map(({ build, weight }) => ({
    candidateIds: [build.id],
    weight,
    scope: "evaluated-contexts",
  }));
  const original = structuredClone({ envelope, result });
  for (const [mode, count] of [
    ["most-likely", 1],
    ["likely", 2],
    ["all", 3],
    ["specified", 1],
  ]) {
    const rows = inferenceCalculations(
      envelope,
      result,
      mode,
      result.candidates[2].build.id,
      now + 1,
    );
    assert.equal(rows.length, count);
    for (const row of rows) {
      assert.deepEqual(row.context.attacker, observed.context.attacker);
      assert.deepEqual(
        row.context.defenderState,
        observed.context.defenderState,
      );
      assert.deepEqual(
        row.context.attackerState,
        observed.context.attackerState,
      );
      assert.equal(row.context.moveId, observed.context.moveId);
      assert.equal(row.context.weather, observed.context.weather);
      assert.equal(row.context.critical, observed.context.critical);
    }
    assert.equal(
      rows[0].context.defender.id,
      result.candidates[mode === "specified" ? 2 : 0].build.id,
    );
    rows[0].context.defender.stats.hp++;
  }
  assert.deepEqual({ envelope, result }, original);
  const attacking = structuredClone(envelope);
  [attacking.payload.context.attacker, attacking.payload.context.defender] = [
    attacking.payload.context.defender,
    attacking.payload.context.attacker,
  ];
  const attackRows = inferenceCalculations(
    attacking,
    result,
    "most-likely",
    undefined,
    now + 1,
  );
  assert.equal(
    attackRows[0].context.attacker.id,
    result.candidates[0].build.id,
  );
  assert.deepEqual(attackRows[0].context.defender, observed.context.attacker);
  for (const bad of [
    { ...result, revision: 1 },
    { ...result, calculatedAt: new Date(now + 2).toISOString() },
    { ...result, observationIds: [] },
    { ...result, targetPokemonId: id(999) },
    { ...result, versions: { ...result.versions, dataVersion: "other" } },
    { ...result, expiresAt: new Date(now + 1).toISOString() },
    {
      ...result,
      candidates: [
        {
          ...result.candidates[0],
          build: { ...result.candidates[0].build, speciesId: "other" },
        },
      ],
    },
  ])
    assert.throws(() =>
      inferenceCalculations(envelope, bad, "all", undefined, now + 1),
    );
  assert.throws(() =>
    inferenceCalculations(envelope, result, "specified", "missing", now + 1),
  );
  assert.throws(() =>
    inferenceCalculations(envelope, result, "invalid", undefined, now + 1),
  );
  assert.throws(() =>
    inferenceCalculations(envelope, result, "all", undefined, now + 1000),
  );
  const ambiguous = structuredClone(envelope);
  ambiguous.payload.context.attacker.id = observed.targetPokemonId;
  assert.throws(() =>
    inferenceCalculations(ambiguous, result, "all", undefined, now + 1),
  );
  assert.deepEqual(
    inferenceCalculations(
      envelope,
      { ...result, candidates: [], equivalenceGroups: [] },
      "all",
      undefined,
      now + 1,
    ),
    [],
  );
  assert.equal(inferenceCalculationExpiry(envelope, result), now + 1000);
  const longLived = { ...result, expiresAt: "2031-01-01T00:00:00.000Z" };
  assert.equal(
    inferenceCalculationExpiry(envelope, longLived),
    Date.parse(observed.expiresAt),
  );
  assert.equal(
    inferenceCalculationExpiry({ ...envelope, finishedAt: now }, longLived),
    Date.parse(observed.expiresAt),
  );
});

test("evidence survives Worker transport; legacy and invalid diagnostics stay distinct", async () => {
  const report = await run([observation()], options, (context) => ({
    ...calculate(context),
    verified: false,
  }));
  const { messages, post, finished } = workerMessages();
  const handler = createInferenceHandler(
    pool,
    (context) => ({ ...calculate(context), verified: false }),
    () => options,
    post,
  );
  handler(request([observation()]));
  await finished;
  const message = workerResponseSchema.parse(
    JSON.parse(JSON.stringify(messages.find((m) => m.kind === "result"))),
  );
  assert.deepEqual(message.payload.evidence, report.evidence);
  assert.ok(
    message.payload.evidence.every(
      (row) => !row.applied && row.reason === "unverified-calculation",
    ),
  );
  assert.match(inferenceReason(message.payload.evidence[0].reason), /未検証/);
  assert.match(inferenceReason("future-reason"), /未対応/);
  const { evidence, ...legacy } = report.result;
  assert.equal(
    Object.hasOwn(inferenceResultSchema.parse(legacy), "evidence"),
    false,
  );
  for (const invalid of [
    null,
    undefined,
    [{ ...evidence[0], likelihood: 2 }],
    [{ ...evidence[0], extra: true }],
  ]) {
    assert.throws(() =>
      inferenceResultSchema.parse({ ...legacy, evidence: invalid }),
    );
  }
  const ranges = inferenceStatRanges(message.payload);
  assert.deepEqual(ranges.find((row) => row.stat === "spe").range, {
    min: 1,
    max: 3,
  });
  assert.equal(ranges.length, 6);
  assert.ok(
    inferenceStatRanges({ ...message.payload, candidates: [] }).every(
      (row) => row.range === null,
    ),
  );
  assert.deepEqual(message.payload.candidates, report.result.candidates);
});

test("HP integer boundaries, flags, overkill, recovery and no pair double counting", () => {
  assert.equal(displayPercent(1, 200, "half-up"), 1);
  assert.equal(displayPercent(1, 200, "floor"), 0);
  assert.equal(displayPercent(1, 200, "ceil"), 1);
  assert.deepEqual(
    integerHp(200, { ...hp(0, "rounded-percent"), fainted: true }, "half-up"),
    [0],
  );
  assert.deepEqual(
    integerHp(200, { ...hp(100, "rounded-percent"), full: true }, "half-up"),
    [200],
  );
  assert.deepEqual(
    integerHp(
      2,
      { kind: "approximate", min: 1, max: 2, full: false, fainted: null },
      "floor",
    ),
    [1],
  );
  const rolls = [{ damage: 20, probability: 1 }];
  assert.equal(damageLikelihood(200, hp(10), hp(0), rolls, "half-up"), 1);
  assert.equal(damageLikelihood(200, hp(10), hp(20), rolls, "half-up"), 0);
  assert.equal(
    damageLikelihood(
      200,
      hp(50, "rounded-percent"),
      hp(40, "rounded-percent"),
      rolls,
      "half-up",
    ),
    1,
  );
  assert.throws(() => displayPercent(1, 0, "floor"));
  assert.throws(() => displayPercent(1, 2, "unknown"));
});

test("stages, nonzero unlisted prior, normalized approximate weights and four selectors", async () => {
  const report = await run([observation()]);
  assert.equal(report.result.candidates.length, 3);
  assert.ok(report.result.candidates.find((c) => !c.listed).weight > 0);
  const total = report.result.candidates.reduce((s, c) => s + c.weight, 0);
  assert.ok(Math.abs(total - 1) < 1e-9);
  assert.equal(report.evidence[0].likelihood, 0.25);
  const weights = new Map(
    report.result.candidates.map((c) => [c.build.id, c.weight]),
  );
  assert.ok(Math.abs(weights.get(id(2)) / weights.get(id(1)) - 3) < 1e-9);
  assert.deepEqual(report.statRanges.spe, { min: 1, max: 3 });
  assert.equal(report.rangesSimultaneous, false);
  assert.equal(selectCandidates(report.result, "most-likely").length, 1);
  assert.equal(selectCandidates(report.result, "likely").length, 2);
  assert.equal(selectCandidates(report.result, "all").length, 3);
  assert.equal(
    selectCandidates(report.result, "specified", id(3))[0].build.id,
    id(3),
  );
  assert.equal(report.result.expiresAt, new Date(1000).toISOString());
});

test("duplicate events do not square likelihood; editing context changes hash", async () => {
  const first = observation();
  const second = { ...observation(2), eventId: first.eventId };
  const one = await run([first]);
  const two = await run([first, second]);
  assert.deepEqual(one.result.candidates, two.result.candidates);
  assert.equal(
    two.evidence.filter((e) => e.reason === "correlated-event").length,
    3,
  );
  const reversed = await run([second, first]);
  assert.deepEqual(reversed, two);
  const independent = await run([first, observation(2)]);
  const weights = new Map(
    independent.result.candidates.map((c) => [c.build.id, c.weight]),
  );
  assert.ok(Math.abs(weights.get(id(2)) / weights.get(id(1)) - 9) < 1e-9);
  const edited = structuredClone(first);
  edited.context.critical = true;
  assert.notEqual(
    (await run([edited])).result.observationHash,
    one.result.observationHash,
  );
});

test("unsupported, partial, unverified and unverified rounding never exclude", async () => {
  const impossible = observation();
  impossible.payload.after = hp(100);
  for (const result of [
    { status: "unsupported", versions: calcVersions, reason: "unknown" },
    { ...calculate(), verified: false },
    {
      ...calculate(),
      status: "partial",
      assumptions: ["unknown"],
      warnings: ["unknown"],
    },
  ]) {
    const report = await run([impossible], options, () => result);
    assert.equal(report.result.candidates.length, 3);
  }
  impossible.payload.before = hp(100, "rounded-percent");
  impossible.payload.after = hp(50, "rounded-percent");
  const rounded = await run([impossible]);
  assert.equal(rounded.result.candidates.length, 3);
  assert.equal(rounded.evidence[0].reason, "unverified-rounding");
});

test("complete search with a verified exact observation retains the known truth", async () => {
  const observed = observation();
  observed.reliability = "verified";
  const truth = id(2);
  const report = await run(
    [observed],
    { ...options, maxVisits: pool.length },
    (context) => ({
      ...calculate(context),
      distribution: {
        condition: "on-hit",
        outcomes: [
          {
            damage: context.defender.id === truth ? 20 : 30,
            probability: 1,
          },
        ],
      },
    }),
  );
  assert.equal(report.result.search.explored, pool.length);
  assert.equal(report.result.search.unexplored, 0);
  assert.equal(report.result.search.cutoffReason, null);
  assert.deepEqual(
    report.result.candidates.map((candidate) => candidate.build.id),
    [truth],
  );
  const applied = report.evidence.filter(
    (row) => row.candidateId === truth && row.applied,
  );
  assert.equal(applied.length, 1);
  assert.equal(applied[0].reason, "damage-distribution");
  assert.equal(applied[0].likelihood, 1);
});

test("contradictions require completed search; limits and cancellation retain unexplored count", async () => {
  const impossible = observation();
  impossible.payload.after = hp(100);
  const complete = await run([impossible]);
  assert.equal(complete.result.contradictions.length, 1);
  const limited = await run([impossible], { ...options, maxVisits: 1 });
  assert.equal(limited.result.search.unexplored, 2);
  assert.equal(limited.result.contradictions.length, 0);
  const empty = await run([], { ...options, maxVisits: 0 });
  assert.equal(empty.result.search.explored, 0);
  const controller = new AbortController();
  controller.abort();
  const cancelled = await run([], { ...options, signal: controller.signal });
  assert.equal(cancelled.result.search.cutoffReason, "cancelled");
});

test("revealed constraints, speed ties, priority and Trick Room", async () => {
  const speed = {
    eventId: id(400),
    candidateSpeed: (b) => b.stats.spe,
    opponentSpeed: 2,
    order: "before",
    samePriority: true,
    trickRoom: false,
    verified: true,
  };
  const bySpeed = (s) => run([], { ...options, speed: [s] });
  assert.equal((await bySpeed(speed)).result.candidates.length, 2);
  assert.equal(
    (await bySpeed({ ...speed, trickRoom: true })).result.candidates.length,
    2,
  );
  assert.equal(
    (await bySpeed({ ...speed, samePriority: false })).result.candidates.length,
    3,
  );
  assert.equal(
    (await bySpeed({ ...speed, verified: false })).result.candidates.length,
    3,
  );
  const known = request();
  known.payload.revealedInfo.moves = ["unknown"];
  const constrained = await infer(known, pool, calculate, options);
  assert.equal(constrained.result.candidates.length, 0);
});

test("speed likelihood weights ties once and explains ignored conditions", async () => {
  const speed = {
    eventId: id(400),
    candidateSpeed: (b) => b.stats.spe,
    opponentSpeed: 2,
    order: "before",
    samePriority: true,
    trickRoom: false,
    verified: true,
  };
  const search = (constraints) => run([], { ...options, speed: constraints });
  for (const order of ["before", "after"])
    for (const trickRoom of [false, true]) {
      const report = await search([{ ...speed, order, trickRoom }]);
      const tie = report.result.candidates.find((c) => c.build.stats.spe === 2);
      const strict = report.result.candidates.find((c) => c !== tie);
      const prior = strict.listed ? 0.5 : 0.001;
      assert.ok(Math.abs(tie.weight / strict.weight - 0.25 / prior) < 1e-9);
      assert.equal(
        report.evidence.find((e) => e.candidateId === id(2)).likelihood,
        0.5,
      );
    }
  const single = await search([speed]);
  const duplicate = await search([speed, speed]);
  assert.deepEqual(duplicate.result.candidates, single.result.candidates);
  assert.equal(
    duplicate.evidence.filter((e) => e.reason === "correlated-event").length,
    3,
  );
  for (const [patch, reason] of [
    [{ verified: false }, "unverified-speed"],
    [{ samePriority: false }, "different-priority"],
    [{ trickRoom: null }, "unknown-trick-room"],
    [{ candidateSpeed: () => null }, "unknown-candidate-speed"],
  ]) {
    const report = await search([{ ...speed, ...patch }]);
    assert.deepEqual(report.result.candidates, (await run()).result.candidates);
    assert.ok(report.evidence.every((e) => !e.applied && e.reason === reason));
    // An ignored row must not consume the correlated event.
    assert.deepEqual(
      (await search([{ ...speed, ...patch }, speed])).result.candidates,
      single.result.candidates,
    );
  }
  await assert.rejects(search([{ ...speed, order: "unknown" }]));
  await assert.rejects(search([{ ...speed, opponentSpeed: Number.NaN }]));
  await assert.rejects(search([{ ...speed, candidateSpeed: () => 0 }]));
  const damage = observation();
  const combined = await run([damage], {
    ...options,
    speed: [{ ...speed, eventId: damage.eventId }],
  });
  assert.deepEqual(
    combined.result.candidates,
    (await run([damage])).result.candidates,
  );
  assert.equal(
    combined.evidence.filter((e) => e.reason === "correlated-event").length,
    3,
  );
});

test("expired/disabled observations ignored; invalid authority and mixed input rejected", async () => {
  const expired = observation();
  expired.expiresAt = new Date(0).toISOString();
  assert.equal((await run([expired])).result.observationIds.length, 0);
  const disabled = { ...observation(), enabled: false };
  assert.equal((await run([disabled])).result.observationIds.length, 0);
  await assert.rejects(run([], { ...options, expiresAt: 0 }));
  await assert.rejects(
    infer(request(), [...pool, pool[0]], calculate, options),
  );
  await assert.rejects(run([observation(), observation()]));
  const other = observation(2);
  other.battleId = id(81);
  await assert.rejects(run([observation(), other]));
});

test("worker cancels at a chunk boundary and suppresses replaced revisions", async () => {
  const { messages, post, finished } = workerMessages();
  const gate = Promise.withResolvers();
  const handler = createInferenceHandler(
    pool,
    calculate,
    () => ({
      ...options,
      chunkSize: 1,
      yieldTask: () => gate.promise,
    }),
    post,
  );
  assert.equal(handler({}), false);
  handler(request());
  assert.equal(messages[0].kind, "progress");
  handler({
    ...request(),
    kind: "cancel",
    payload: { targetRequestId: id(90) },
  });
  gate.resolve();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(
    messages.some((m) => m.kind === "result"),
    false,
  );
  assert.equal(messages.at(-1).kind, "cancelled");
  handler(request());
  handler({ ...request(), requestId: id(91), revision: 1 });
  await finished;
  assert.deepEqual(
    messages.filter((m) => m.kind === "result").map((m) => m.revision),
    [1],
  );
  assert.equal(handler(request()), false);
});

test("worker never publishes a result after authority expires during a yield", async () => {
  const { messages, post, finished } = workerMessages();
  let now = 0;
  const handler = createInferenceHandler(
    pool,
    calculate,
    () => ({
      ...options,
      now,
      chunkSize: 1,
      yieldTask: async () => {
        now = 1000;
      },
    }),
    post,
  );
  handler(request());
  await finished;
  assert.equal(
    messages.some((m) => m.kind === "result"),
    false,
  );
  assert.equal(messages.at(-1).kind, "error");
  assert.equal(messages.filter((m) => m.kind === "progress").length, 1);
});

function hostFixture() {
  const listeners = new Map();
  const posted = [];
  const received = [];
  const failures = [];
  let now = 0;
  let timer;
  let terminated = 0;
  let failPost = false;
  const pinned = { ...versions, engineVersion: "m02-v2" };
  const worker = {
    addEventListener: (kind, fn) => listeners.set(kind, fn),
    removeEventListener: (kind) => listeners.delete(kind),
    terminate: () => terminated++,
    postMessage(value) {
      if (failPost) throw new Error("clone failed");
      posted.push(structuredClone(value));
    },
  };
  const snapshot = {
    master: { dataVersion: "test", rulesets: [{ id: "synthetic" }] },
    versions: pinned,
    pool,
    expiresAt: 1000,
  };
  const host = createInferenceHost(
    snapshot,
    () => worker,
    (m) => received.push(m),
    (code) => failures.push(code),
    {
      now: () => now,
      schedule(callback) {
        timer = callback;
        return () => {
          timer = undefined;
        };
      },
    },
  );
  return {
    host,
    posted,
    received,
    failures,
    listeners,
    pinned,
    request: () => ({ ...request(), versions: pinned }),
    emit: (data) => listeners.get("message")?.({ data }),
    ready: () =>
      listeners.get("message")?.({
        data: { kind: "inference-ready", versions: pinned },
      }),
    expire() {
      now = 1000;
      timer?.();
    },
    advance(value) {
      now = value;
      timer?.();
    },
    failPost() {
      failPost = true;
    },
    terminated: () => terminated,
    timer: () => timer,
  };
}

test("host queues latest revision until pinned ready and rejects stale, foreign and expired results", async () => {
  const f = hostFixture();
  assert.equal(f.posted[0].kind, "initialize-inference");
  assert.equal(f.host.submit(f.request()), true);
  assert.equal(f.host.submit(f.request()), false);
  const current = { ...f.request(), requestId: id(91), revision: 1 };
  assert.equal(f.host.submit(current), true);
  assert.equal(f.posted.length, 1);
  f.ready();
  assert.deepEqual(f.posted[1], current);
  assert.equal(f.host.submit(f.request()), false);
  const report = await infer(
    current,
    pool,
    () => {
      throw new Error("unused");
    },
    options,
  );
  const result = { ...current, kind: "result", payload: report.result };
  f.emit({ ...result, requestId: id(90) });
  f.emit({ ...result, revision: 0 });
  f.emit({ ...result, versions });
  f.emit({ ...result, payload: { ...report.result, targetPokemonId: id(1) } });
  f.emit({
    ...result,
    payload: { ...report.result, expiresAt: new Date(1001).toISOString() },
  });
  f.emit({
    ...result,
    payload: { ...report.result, expiresAt: new Date(0).toISOString() },
  });
  assert.equal(f.received.length, 0);
  f.emit(result);
  f.emit(result);
  assert.equal(f.received.length, 1);
  f.host.dispose();
});

test("host cancellation suppresses in-flight output; dispose releases listeners, timer and Worker", async () => {
  const f = hostFixture();
  f.ready();
  f.host.submit(f.request());
  assert.equal(f.host.cancel(), true);
  assert.equal(f.posted.at(-1).kind, "cancel");
  const report = await infer(f.request(), pool, calculate, options);
  f.emit({ ...f.request(), kind: "result", payload: report.result });
  assert.equal(f.received.length, 0);
  f.host.dispose();
  f.host.dispose();
  assert.equal(f.terminated(), 1);
  assert.equal(f.listeners.size, 0);
  assert.equal(f.timer(), undefined);
  assert.equal(f.host.submit(f.request()), false);
});

test("host expires without new input and terminates on bootstrap, crash and post failures", () => {
  const expired = hostFixture();
  expired.host.submit(expired.request());
  expired.expire();
  expired.ready();
  assert.equal(expired.terminated(), 1);
  assert.deepEqual(expired.failures, ["EXPIRED"]);
  assert.equal(expired.posted.length, 1);
  for (const kind of ["error", "messageerror"]) {
    const f = hostFixture();
    f.listeners.get(kind)();
    assert.equal(f.terminated(), 1);
    assert.deepEqual(f.failures, ["WORKER_CRASHED"]);
  }
  const bootstrap = hostFixture();
  bootstrap.emit({ kind: "inference-ready", versions });
  assert.deepEqual(bootstrap.failures, ["WORKER_CRASHED"]);
  const post = hostFixture();
  post.ready();
  post.failPost();
  assert.equal(post.host.submit(post.request()), false);
  assert.equal(post.terminated(), 1);
  assert.deepEqual(post.failures, ["POST_FAILED"]);
});

test("host retains the earliest submitted data deadline across cancel and replacement", () => {
  for (const enabled of [true, false]) {
    const f = hostFixture();
    f.ready();
    const row = {
      ...observation(),
      enabled,
      expiresAt: new Date(500).toISOString(),
    };
    const first = { ...f.request(), payload: request([row]).payload };
    assert.equal(f.host.submit(first), true);
    assert.equal(f.host.cancel(), true);
    assert.equal(
      f.host.submit({ ...f.request(), requestId: id(91), revision: 1 }),
      true,
    );
    f.advance(499);
    assert.equal(f.terminated(), 0);
    f.advance(500);
    assert.equal(f.terminated(), 1);
    assert.deepEqual(f.failures, ["EXPIRED"]);
    assert.equal(f.listeners.size, 0);
    assert.equal(
      f.host.submit({ ...f.request(), requestId: id(92), revision: 2 }),
      false,
    );
  }
});

test("host rejects expired data before transmission even when disabled", () => {
  for (const enabled of [true, false]) {
    const f = hostFixture();
    f.ready();
    const row = {
      ...observation(),
      enabled,
      expiresAt: new Date(0).toISOString(),
    };
    assert.equal(
      f.host.submit({ ...f.request(), payload: request([row]).payload }),
      false,
    );
    assert.equal(f.posted.length, 1);
    f.host.dispose();
  }
});

test("worker rejects replayed request IDs without replacing an active job", async () => {
  const { messages, post, finished } = workerMessages();
  const handler = createInferenceHandler(pool, calculate, () => options, post);
  assert.equal(handler(request()), true);
  assert.equal(handler({ ...request(), revision: 1 }), false);
  await finished;
  assert.deepEqual(
    messages.filter((m) => m.kind === "result").map((m) => m.revision),
    [0],
  );
  assert.equal(handler({ ...request(), revision: 2 }), false);
});

test("optional action order round-trips, changes inference hash and expires with its observation", async () => {
  const original = observation();
  assert.deepEqual(observationSchema.parse(original), original);
  // Saved caches use this canonical serialization; preserve pre-speed records.
  assert.equal(
    JSON.stringify(observationSchema.parse(original)),
    JSON.stringify(original),
  );
  const actionOrder = {
    order: "before",
    samePriority: true,
    trickRoom: false,
    attackerTailwind: null,
    defenderTailwind: false,
  };
  const edited = observationSchema.parse({ ...original, actionOrder });
  assert.deepEqual(
    observationSchema.parse(JSON.parse(JSON.stringify(edited))),
    edited,
  );
  actionOrder.trickRoom = true;
  assert.equal(edited.actionOrder.trickRoom, false);
  for (const change of [
    undefined,
    {},
    { ...actionOrder, order: "tie" },
    { ...actionOrder, samePriority: "unknown" },
    { ...actionOrder, defenderTailwind: undefined },
    { ...actionOrder, expiresAt: original.expiresAt },
  ]) {
    assert.throws(() =>
      observationSchema.parse({ ...original, actionOrder: change }),
    );
  }
  assert.equal(
    observationSchema.parse({ ...edited, actionOrder: null }).actionOrder,
    null,
  );
  const before = await infer(request([original]), pool, calculate, options);
  const after = await infer(request([edited]), pool, calculate, options);
  assert.notEqual(before.result.observationHash, after.result.observationHash);
  const expiry = Date.parse(edited.expiresAt);
  const envelope = temporaryEnvelopeSchema.parse({
    schemaVersion: 1,
    battleId: edited.battleId,
    ownerId: "owner",
    revision: 0,
    lastAcceptedEditAt: expiry - 7 * 86400000,
    finishedAt: expiry - 7 * 86400000,
    deletedAt: null,
    payload: edited,
  });
  assert.deepEqual(
    assertTemporaryEnvelopeLive(envelope, "owner", expiry - 1).payload,
    edited,
  );
  assert.throws(() => assertTemporaryEnvelopeLive(envelope, "owner", expiry));
  assert.throws(() =>
    assertTemporaryEnvelopeLive(
      {
        ...envelope,
        payload: {
          ...edited,
          expiresAt: new Date(expiry + 1).toISOString(),
        },
      },
      "owner",
      expiry - 1,
    ),
  );
});

test("independent speed observations need no damage and survive product save, edit and expiry", async () => {
  const now = Date.parse("2029-12-31T00:00:00Z");
  const source = observationSchema.parse({
    ...observation(),
    type: "speed",
    payload: null,
    actionOrder: {
      order: "before",
      samePriority: true,
      trickRoom: false,
      attackerTailwind: false,
      defenderTailwind: false,
    },
  });
  assert.deepEqual(
    observationSchema.parse(JSON.parse(JSON.stringify(source))),
    source,
  );
  for (const change of [
    { payload: observation().payload },
    { payload: {} },
    { actionOrder: null },
    { actionOrder: undefined },
    { actionOrder: { ...source.actionOrder, order: "tie" } },
  ])
    assert.throws(() => observationSchema.parse({ ...source, ...change }));
  const req = request([source]);
  const speed = observedSpeedConstraints(
    { species: [], rulesets: [] },
    req,
    now,
  );
  assert.equal(speed.length, 1);
  assert.equal(speed[0].verified, false);
  const settings = {
    ...options,
    now,
    expiresAt: Date.parse(source.expiresAt),
    speed,
  };
  const noDamage = () =>
    assert.fail("speed observation must not calculate damage");
  const result = (await infer(req, pool, noDamage, settings)).result;
  assert.equal(result.candidates.length, pool.length);
  assert.ok(result.evidence.some((row) => row.reason === "unverified-speed"));
  const envelope = {
    schemaVersion: 1,
    battleId: source.battleId,
    ownerId: "owner",
    revision: 0,
    lastAcceptedEditAt: now,
    finishedAt: null,
    deletedAt: null,
    payload: source,
  };
  const attached = await attachObservationInference(
    envelope,
    result,
    req.payload.revealedInfo,
    now,
  );
  const restored = temporaryEnvelopeSchema.parse(
    JSON.parse(
      JSON.stringify({
        ...envelope,
        revision: 1,
        payload: attached,
      }),
    ),
  );
  assert.equal(restored.payload.payload, null);
  assert.deepEqual(
    savedInferenceResult(restored.payload.savedInference),
    result,
  );
  const sql = new DatabaseSync(":memory:");
  try {
    sql.exec(
      "CREATE TABLE temporary_battles(finished_at INTEGER, payload TEXT)",
    );
    sql
      .prepare("INSERT INTO temporary_battles VALUES(NULL,?)")
      .run(JSON.stringify(attached));
    sql
      .prepare(`UPDATE temporary_battles SET ${finishTemporarySet}`)
      .run(...finishTemporaryValues(now));
    assert.deepEqual(
      JSON.parse(
        sql.prepare("SELECT payload FROM temporary_battles").get().payload,
      ),
      source,
    );
  } finally {
    sql.close();
  }
  const { savedInference: _saved, ...original } = restored.payload;
  const changed = observationSchema.parse({
    ...original,
    payload: null,
    context: source.context,
    enabled: true,
    reliability: "verified",
    actionOrder: { ...source.actionOrder, order: "after" },
  });
  assert.equal(changed.savedInference, undefined);
  assert.notEqual(
    (await infer(request([changed]), pool, noDamage, settings)).result
      .observationHash,
    result.observationHash,
  );
  const disabled = { ...source, enabled: false };
  assert.deepEqual(
    observedSpeedConstraints(
      { species: [], rulesets: [] },
      request([disabled]),
      now,
    ),
    [],
  );
  const expiry = Date.parse(source.expiresAt);
  assert.deepEqual(
    observedSpeedConstraints({ species: [], rulesets: [] }, req, expiry),
    [],
  );
  assert.throws(() => assertTemporaryEnvelopeLive(restored, "owner", expiry));
  assert.throws(() =>
    assertTemporaryEnvelopeLive(
      { ...restored, deletedAt: now, payload: null },
      "owner",
      now,
    ),
  );

  let submitted;
  let failed = 0;
  const stop = runObservationInference(
    restored,
    async () => ({ dataVersion: "test", master: {} }),
    () => ({
      submit(value) {
        submitted = value;
        return true;
      },
      dispose() {},
    }),
    () => {},
    () => failed++,
    () => now,
    () => id(999),
  );
  await new Promise((resolve) => setTimeout(resolve, 0));
  stop();
  assert.equal(failed, 0);
  assert.deepEqual(submitted.payload.observations, [source]);
});

test("independent speed events constrain ties and Trick Room without double weighting", async () => {
  const row = observationSchema.parse({
    ...observation(),
    type: "speed",
    payload: null,
    actionOrder: {
      order: "before",
      samePriority: true,
      trickRoom: false,
      attackerTailwind: false,
      defenderTailwind: false,
    },
  });
  const speed = {
    eventId: row.eventId,
    candidateSpeed: (b) => b.stats.spe,
    opponentSpeed: 2,
    order: "before",
    samePriority: true,
    trickRoom: false,
    verified: true,
  };
  const settings = { ...options, speed: [speed, speed] };
  const result = (
    await infer(
      request([row]),
      pool,
      () => assert.fail("damage called"),
      settings,
    )
  ).result;
  assert.deepEqual(
    result.candidates.map((c) => c.build.stats.spe).sort(),
    [2, 3],
  );
  assert.equal(
    result.evidence.filter((r) => r.reason === "correlated-event").length,
    3,
  );
  const reversed = (
    await infer(request([row]), pool, calculate, {
      ...options,
      speed: [{ ...speed, trickRoom: true }],
    })
  ).result;
  assert.deepEqual(
    reversed.candidates.map((c) => c.build.stats.spe).sort(),
    [1, 2],
  );
  for (const change of [
    { samePriority: false },
    { trickRoom: null },
    { verified: false },
    { opponentSpeed: null },
  ]) {
    const kept = await infer(request([row]), pool, calculate, {
      ...options,
      speed: [{ ...speed, ...change }],
    });
    assert.equal(kept.result.candidates.length, pool.length);
  }
  const other = { ...row, id: id(444), eventId: id(445) };
  const combined = await infer(
    request([observation(), other]),
    pool,
    calculate,
    { ...options, speed: [{ ...speed, eventId: other.eventId }] },
  );
  assert.ok(
    combined.result.evidence.some(
      (r) => r.reason === "damage-distribution" && r.applied,
    ),
  );
  assert.ok(
    combined.result.evidence.some(
      (r) => r.reason === "speed-order-including-ties" && r.applied,
    ),
  );
});

test("stored action order reaches speed constraints without promoting unverified M02", async () => {
  const original = observationSchema.parse({
    ...observation(),
    actionOrder: {
      order: "after",
      samePriority: null,
      trickRoom: null,
      attackerTailwind: null,
      defenderTailwind: null,
    },
  });
  const master = { species: [], rulesets: [] };
  const rows = observedSpeedConstraints(master, request([original]), 0);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].eventId, original.eventId);
  assert.equal(rows[0].order, "after");
  assert.equal(rows[0].verified, false);
  assert.equal(rows[0].samePriority, false);
  assert.equal(rows[0].trickRoom, null);
  assert.equal(rows[0].candidateSpeed(build(2)), null);
  assert.equal(rows[0].opponentSpeed, null);
  const unknownOpponent = await infer(request(), pool, calculate, {
    ...options,
    speed: [
      { ...rows[0], verified: true, samePriority: true, trickRoom: false },
    ],
  });
  assert.equal(unknownOpponent.result.candidates.length, pool.length);
  assert.ok(
    unknownOpponent.evidence.every(
      (e) => e.reason === "unknown-opponent-speed",
    ),
  );
  const report = await infer(
    request([original]),
    pool,
    () => ({
      status: "unsupported",
      versions: calcVersions,
      reason: "synthetic",
    }),
    { ...options, speed: rows },
  );
  assert.equal(report.result.candidates.length, pool.length);
  assert.ok(report.evidence.some((e) => e.reason === "unverified-speed"));
  for (const changed of [
    { enabled: false },
    { actionOrder: null },
    {
      context: {
        ...original.context,
        versions: { ...calcVersions, dataVersion: "old" },
      },
    },
    { targetPokemonId: id(88) },
  ])
    assert.deepEqual(
      observedSpeedConstraints(
        master,
        request([{ ...original, ...changed }]),
        0,
      ),
      [],
    );
  assert.deepEqual(
    observedSpeedConstraints(
      master,
      request([original]),
      Date.parse(original.expiresAt),
    ),
    [],
  );
  const unknown = {
    ...original,
    actionOrder: {
      ...original.actionOrder,
      samePriority: true,
      trickRoom: false,
    },
  };
  assert.equal(
    observedSpeedConstraints(master, request([unknown]), 0)[0].verified,
    false,
  );
  const points = { hp: 0, atk: 0, def: 0, spa: 0, spd: 0, spe: 0 };
  const knownBuild = {
    ...build(2),
    natureId: "hardy",
    statPoints: points,
    abilityId: "pressure",
  };
  const knownState = { ...state, abilityId: "pressure" };
  const known = {
    ...original,
    actionOrder: {
      ...unknown.actionOrder,
      attackerTailwind: false,
      defenderTailwind: true,
    },
    context: {
      ...original.context,
      weather: "none",
      attacker: { ...knownBuild, id: id(1) },
      defender: knownBuild,
      attackerState: knownState,
      defenderState: knownState,
    },
  };
  const supported = {
    species: [
      {
        id: "synthetic",
        abilities: ["pressure"],
        learnset: ["synthetic"],
        baseStats: {
          hp: 100,
          atk: 100,
          def: 100,
          spa: 100,
          spd: 100,
          spe: 100,
        },
      },
    ],
    rulesets: [
      {
        id: "synthetic",
        verified: true,
        unsupported: [],
        species: ["synthetic"],
        items: [],
        minLevel: 50,
        maxLevel: 50,
        maxMoves: 4,
        maxPoints: 66,
        bannedCombinations: [],
      },
    ],
  };
  const effective = observedSpeedConstraints(supported, request([known]), 0)[0];
  assert.equal(effective.opponentSpeed, 120);
  assert.equal(effective.candidateSpeed(knownBuild), 240);
  assert.equal(effective.verified, false);
  const unknownWind = {
    ...known,
    actionOrder: { ...known.actionOrder, defenderTailwind: null },
  };
  assert.equal(
    observedSpeedConstraints(
      supported,
      request([unknownWind]),
      0,
    )[0].candidateSpeed(knownBuild),
    null,
  );
});

test("product preparation expires during catalog/meta waits and revokes late work", async () => {
  for (const phase of ["catalog", "meta", "worker"]) {
    let now = Date.parse("2029-12-31T00:00:00Z");
    const deadline = now + 1000;
    const envelope = {
      schemaVersion: 1,
      battleId: id(80),
      ownerId: "owner",
      revision: 7,
      lastAcceptedEditAt: now,
      finishedAt: null,
      deletedAt: null,
      payload: {
        ...observation(),
        expiresAt: new Date(deadline).toISOString(),
      },
    };
    let finish;
    const pending = new Promise((resolve) => {
      finish = resolve;
    });
    const catalog = { dataVersion: "test", master: {} };
    let starts = 0;
    let disposals = 0;
    let errors = 0;
    let signal;
    let deliver;
    let received = 0;
    let scopeReports = 0;
    const timers = [];
    const stop = runObservationInference(
      envelope,
      () => (phase === "catalog" ? pending : Promise.resolve(catalog)),
      (_snapshot, receive) => {
        starts++;
        deliver = receive;
        return { submit: () => true, dispose: () => disposals++ };
      },
      () => received++,
      () => errors++,
      () => now,
      () => id(999),
      ({ signal: value }) => {
        signal = value;
        return phase === "meta" ? pending : Promise.resolve(null);
      },
      () => scopeReports++,
      (callback, delay) => {
        const timer = { callback, delay, cancelled: false };
        timers.push(timer);
        return () => {
          timer.cancelled = true;
        };
      },
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(timers[0].delay, 1000);
    // An early timer must rearm, never revoke authority before its boundary.
    now = deadline - 1;
    timers[0].callback();
    assert.equal(errors, 0);
    assert.equal(timers[1].delay, 1);
    now = deadline;
    timers[1].callback();
    assert.equal(errors, 1);
    if (signal) assert.equal(signal.aborted, true);
    assert.equal(disposals, phase === "worker" ? 1 : 0);
    if (deliver)
      deliver({
        kind: "progress",
        payload: { explored: 0, unexplored: 0, cutoffReason: null },
      });
    assert.equal(received, 0);
    finish(phase === "catalog" ? catalog : null);
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(starts, phase === "worker" ? 1 : 0);
    assert.equal(scopeReports, 0); // Scope is reported only after Worker generation.
    stop();
    timers[1].callback();
    assert.equal(errors, 1);
    assert.equal(timers[1].cancelled, true);
  }
});

test("product revealed constraints are snapshotted and invalid targets never start", async () => {
  const now = Date.parse("2029-12-31T00:00:00Z");
  const envelope = {
    schemaVersion: 1,
    battleId: id(80),
    ownerId: "owner",
    revision: 7,
    lastAcceptedEditAt: now,
    finishedAt: null,
    deletedAt: null,
    payload: observation(),
  };
  const revealed = {
    schemaVersion: 1,
    revision: 2,
    pokemonId: envelope.payload.targetPokemonId,
    moves: ["tackle"],
    abilityId: "static",
    itemId: null,
  };
  let release;
  const pending = new Promise((resolve) => {
    release = resolve;
  });
  let request;
  let starts = 0;
  let errors = 0;
  const start = () => {
    starts++;
    return {
      submit(value) {
        request = value;
        return true;
      },
      dispose() {},
    };
  };
  const run = (value, load) =>
    runObservationInference(
      envelope,
      load,
      start,
      () => {},
      () => errors++,
      () => now,
      () => id(999),
      undefined,
      undefined,
      undefined,
      value,
    );
  const expected = structuredClone(revealed);
  const stop = run(revealed, () => pending);
  revealed.moves.push("growl");
  revealed.abilityId = null;
  release({ dataVersion: "test", master: {} });
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(starts, 1);
  assert.deepEqual(request.payload.revealedInfo, expected);
  stop();
  for (const invalid of [
    { ...expected, pokemonId: id(88) },
    { ...expected, moves: ["invalid move"] },
    { ...expected, itemId: "" },
  ]) {
    let loaded = false;
    run(invalid, async () => {
      loaded = true;
      return {};
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(loaded, false);
  }
  assert.equal(starts, 1);
  assert.equal(errors, 3);
});

test("product exploration budgets reach the Worker and reject unsupported bounds before loading", async () => {
  const now = Date.parse("2029-12-31T00:00:00Z");
  const envelope = {
    schemaVersion: 1,
    battleId: id(80),
    ownerId: "owner",
    revision: 7,
    lastAcceptedEditAt: now,
    finishedAt: null,
    deletedAt: null,
    payload: observation(),
  };
  const original = structuredClone(envelope);
  for (const limit of [
    undefined,
    128,
    1024,
    4096,
    0,
    129,
    4097,
    -1,
    NaN,
    Infinity,
    "128",
  ]) {
    let loaded = 0;
    let started = 0;
    let failed = 0;
    const stop = runObservationInference(
      envelope,
      async () => {
        loaded++;
        return { dataVersion: "test", master: {} };
      },
      (snapshot) => {
        started++;
        assert.equal(snapshot.generation.options.maxVisits, limit ?? 128);
        return { submit: () => true, dispose() {} };
      },
      () => {},
      () => {
        failed++;
      },
      () => now,
      () => id(999),
      undefined,
      undefined,
      undefined,
      undefined,
      limit,
    );
    await new Promise((resolve) => setImmediate(resolve));
    const valid = limit === undefined || [128, 1024, 4096].includes(limit);
    assert.equal(loaded, valid ? 1 : 0);
    assert.equal(started, valid ? 1 : 0);
    assert.equal(failed, valid ? 0 : 1);
    stop();
    assert.deepEqual(envelope, original);
  }
});

test("product runner pins authority and revokes stale catalog work", async () => {
  const now = Date.parse("2029-12-31T00:00:00Z");
  const envelope = {
    schemaVersion: 1,
    battleId: id(80),
    ownerId: "owner",
    revision: 7,
    lastAcceptedEditAt: now,
    finishedAt: null,
    deletedAt: null,
    payload: observation(),
  };
  const catalog = { dataVersion: "test", master: {} };
  const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
  let resolve;
  const pending = new Promise((done) => {
    resolve = done;
  });
  let starts = 0;
  let disposed = 0;
  let errors = 0;
  let submitted;
  let deliver;
  let expire;
  const received = [];
  const start = (snapshot, receive, failed) => {
    starts++;
    assert.equal(snapshot.expiresAt, Date.parse(envelope.payload.expiresAt));
    assert.equal(snapshot.pool.length, 1);
    assert.equal(snapshot.pool[0].build.id, id(2));
    assert.equal(snapshot.versions.inferenceVersion, "m07-v1");
    deliver = receive;
    expire = failed;
    return {
      submit(value) {
        submitted = value;
        return true;
      },
      dispose() {
        disposed++;
      },
    };
  };
  const args = [
    start,
    (value) => received.push(value),
    () => errors++,
    () => now,
    () => id(999),
  ];
  const cancelled = runObservationInference(envelope, () => pending, ...args);
  cancelled();
  resolve(catalog);
  await flush();
  assert.equal(starts, 0);
  const stop = runObservationInference(envelope, async () => catalog, ...args);
  await flush();
  assert.equal(starts, 1);
  assert.equal(submitted.revision, 7);
  assert.equal(submitted.payload.targetPokemonId, id(2));
  assert.deepEqual(submitted.payload.observations, [envelope.payload]);
  deliver({
    kind: "progress",
    payload: { explored: 0, unexplored: 0, cutoffReason: null },
  });
  assert.equal(received.length, 1);
  expire();
  assert.equal(errors, 1);
  assert.equal(disposed, 1);
  deliver({ kind: "result" });
  assert.equal(received.length, 1);
  stop();
  assert.equal(disposed, 1);
  for (const invalid of [
    { ...envelope, payload: { ...observation(), targetPokemonId: id(88) } },
    {
      ...envelope,
      payload: {
        ...observation(),
        context: { ...observation().context, attacker: build(2) },
      },
    },
  ]) {
    runObservationInference(invalid, async () => catalog, ...args);
    await flush();
  }
  runObservationInference(
    envelope,
    async () => ({ ...catalog, dataVersion: "wrong" }),
    ...args,
  );
  await flush();
  assert.equal(starts, 1);
  assert.equal(errors, 4);
  let time = now;
  let finish;
  const delayed = new Promise((done) => {
    finish = done;
  });
  runObservationInference(
    envelope,
    () => delayed,
    start,
    () => {},
    () => errors++,
    () => time,
  );
  time = Date.parse(envelope.payload.expiresAt);
  finish(catalog);
  await flush();
  assert.equal(starts, 1);
  assert.equal(errors, 5);
});

test("chunked generation matches synchronous output and stops on cancellation or expiry", async () => {
  const raw = JSON.parse(
    await readFile(
      new URL("../../tests/fixtures/master/synthetic-v1.json", import.meta.url),
    ),
  );
  const master = normalizeMaster(raw, {
    commit: raw.commit,
    sha256: "a".repeat(64),
  });
  const args = [
    master,
    master.rulesets[0].id,
    "base",
    [
      {
        level: 50,
        natureId: "hardy",
        statPoints: { hp: 0, atk: 0, def: 0, spa: 0, spd: 0, spe: 0 },
      },
    ],
    [],
    { maxVisits: 5 },
  ];
  const progress = [];
  let yields = 0;
  const controls = {
    signal: new AbortController().signal,
    assertLive() {},
    chunkSize: 2,
    async yieldTask() {
      yields++;
    },
    progress(visited, candidates) {
      progress.push([visited, candidates]);
    },
  };
  assert.deepEqual(
    await generateCandidatesAsync(args, controls),
    generateCandidates(...args),
  );
  assert.equal(yields, 2);
  assert.deepEqual(
    progress.map(([visited]) => visited),
    [2, 4],
  );
  const legal = generateCandidates(...args).pool[0].build;
  const invalidArgs = [
    ...args.slice(0, 4),
    Array.from({ length: 6 }, () => ({
      build: { ...legal, moves: ["unknownmove"] },
      usage: 0,
    })),
    { maxVisits: 4 },
  ];
  const rejectedProgress = [];
  const rejected = await generateCandidatesAsync(invalidArgs, {
    ...controls,
    progress(visited) {
      rejectedProgress.push(visited);
    },
  });
  assert.deepEqual(rejectedProgress, [2, 4]);
  assert.equal(rejected.scope.rejected, 4);
  assert.equal(rejected.scope.complete, false);
  assert.deepEqual(rejected.pool, []);
  const duplicateArgs = [
    ...args.slice(0, 4),
    Array.from({ length: 6 }, () => ({ build: legal, usage: 0 })),
    { maxVisits: 4 },
  ];
  const duplicateProgress = [];
  const duplicates = await generateCandidatesAsync(duplicateArgs, {
    ...controls,
    progress(visited) {
      duplicateProgress.push(visited);
    },
  });
  assert.deepEqual(duplicateProgress, [2, 4]);
  assert.equal(duplicates.scope.visited, 4);
  assert.equal(duplicates.pool.length, 1);
  const controller = new AbortController();
  await assert.rejects(
    generateCandidatesAsync(args, {
      ...controls,
      signal: controller.signal,
      async yieldTask() {
        controller.abort();
      },
    }),
    /cancelled/,
  );
  let expired = false;
  await assert.rejects(
    generateCandidatesAsync(args, {
      ...controls,
      assertLive() {
        if (expired) throw Error("expired");
      },
      async yieldTask() {
        expired = true;
      },
    }),
    /expired/,
  );
  const stopped = new AbortController();
  stopped.abort();
  await assert.rejects(
    generateCandidatesAsync(args, { ...controls, signal: stopped.signal }),
    /cancelled/,
  );
  await assert.rejects(
    generateCandidatesAsync(args, { ...controls, chunkSize: 0 }),
    /chunk size/,
  );
  for (const limit of [0, 1, 1000]) {
    const bounded = [...args.slice(0, -1), { maxVisits: limit }];
    assert.deepEqual(
      await generateCandidatesAsync(bounded, controls),
      generateCandidates(...bounded),
    );
  }
});

test("worker generation shares cancellation, replacement, progress and expiry guards", async () => {
  const { messages, post, finished } = workerMessages();
  let release;
  let controls;
  const handler = createInferenceHandler(
    async (input) => {
      controls = input;
      input.progress(2, 1);
      await new Promise((resolve) => {
        release = resolve;
      });
      input.assertLive();
      if (input.signal.aborted) throw Error("cancelled");
      return { pool, complete: false };
    },
    calculate,
    () => options,
    post,
  );
  const first = request();
  handler(first);
  assert.equal(messages[0].kind, "progress");
  assert.equal(messages[0].payload.cutoffReason, "candidate-generation");
  handler({
    ...first,
    kind: "cancel",
    payload: { targetRequestId: first.requestId },
  });
  assert.equal(controls.signal.aborted, true);
  release();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(
    messages.filter((m) => m.kind === "result" || m.kind === "error").length,
    0,
  );
  const second = request();
  second.requestId = id(998);
  handler(second);
  const oldRelease = release;
  const oldControls = controls;
  const third = {
    ...second,
    requestId: id(997),
    revision: second.revision + 1,
  };
  handler(third);
  assert.equal(oldControls.signal.aborted, true);
  oldRelease();
  release();
  await finished;
  const results = messages.filter((m) => m.kind === "result");
  assert.equal(results.length, 1);
  assert.equal(results[0].requestId, third.requestId);
  assert.equal(
    results[0].payload.search.cutoffReason,
    "generation-visit-limit",
  );

  let now = options.now;
  const expiry = workerMessages();
  const expiryHandler = createInferenceHandler(
    async (input) => {
      now = options.expiresAt;
      input.assertLive();
      return { pool, complete: true };
    },
    calculate,
    () => ({ ...options, now }),
    expiry.post,
  );
  expiryHandler(request());
  await expiry.finished;
  assert.equal(expiry.messages.length, 1);
  assert.equal(expiry.messages[0].kind, "error");
});

test("product generation cancellation stops real enumeration before inference or fallback publication", async () => {
  const raw = JSON.parse(
    await readFile(
      new URL("../../tests/fixtures/master/synthetic-v1.json", import.meta.url),
    ),
  );
  const master = normalizeMaster(raw, {
    commit: raw.commit,
    sha256: "a".repeat(64),
  });
  const snapshot = {
    master,
    versions: {
      ...versions,
      dataVersion: master.dataVersion,
      rulesetId: master.rulesets[0].id,
    },
    pool,
    generation: {
      speciesId: "base",
      profiles: [
        {
          level: 50,
          natureId: "hardy",
          statPoints: { hp: 0, atk: 0, def: 0, spa: 0, spd: 0, spe: 0 },
        },
      ],
      listed: [],
      options: { maxVisits: 100 },
    },
  };
  const messages = [];
  let calculations = 0;
  let visits = 0;
  let finishGeneration;
  const generated = new Promise((resolve) => {
    finishGeneration = resolve;
  });
  const first = { ...request(), versions: snapshot.versions };
  const handler = createInferenceHandler(
    async (controls) => {
      try {
        return await supplyProductCandidates(snapshot, {
          ...controls,
          chunkSize: 1,
          progress(visited, candidates) {
            visits = visited;
            controls.progress(visited, candidates);
          },
          async yieldTask() {
            // The real generator has yielded after its first legal visit.
            // Cancel before allowing it to resume, without a timing race.
            assert.equal(
              handler({
                ...first,
                kind: "cancel",
                payload: { targetRequestId: first.requestId },
              }),
              true,
            );
          },
        });
      } finally {
        finishGeneration();
      }
    },
    () => {
      calculations++;
      throw Error("Cancelled generation must not calculate");
    },
    () => options,
    (message) => messages.push(message),
  );
  assert.equal(handler(first), true);
  await generated;
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(visits, 1);
  assert.equal(calculations, 0);
  assert.deepEqual(
    messages.map((message) => message.kind),
    ["progress", "cancelled"],
  );
  assert.equal(messages[0].payload.cutoffReason, "candidate-generation");
  assert.equal(messages[1].payload.targetRequestId, first.requestId);
  assert.equal(handler(first), false);
});

test("product Worker fallback never converts cancellation or expiry into success", async () => {
  const snapshot = {
    master: { dataVersion: "wrong" },
    versions,
    pool,
    generation: {
      speciesId: "synthetic",
      profiles: [],
      listed: [],
      options: { maxVisits: 128 },
    },
  };
  const controls = {
    signal: new AbortController().signal,
    assertLive() {},
    progress() {},
  };
  const fallback = await supplyProductCandidates(snapshot, controls);
  assert.equal(fallback.scope.kind, "saved-build");
  assert.equal(fallback.complete, false);
  assert.equal(fallback.pool.length, pool.length);
  const aborted = new AbortController();
  aborted.abort();
  await assert.rejects(
    supplyProductCandidates(snapshot, { ...controls, signal: aborted.signal }),
    /cancelled/,
  );
  await assert.rejects(
    supplyProductCandidates(snapshot, {
      ...controls,
      assertLive() {
        throw Error("expired");
      },
    }),
    /expired/,
  );
});

test("generation diagnostics preserve legacy progress and reject invalid scope", () => {
  const header = {
    protocolVersion: 1,
    requestId: id(999),
    revision: 0,
    versions,
    kind: "progress",
  };
  const payload = {
    explored: 1,
    unexplored: 0,
    cutoffReason: "candidate-generation",
  };
  assert.deepEqual(
    workerResponseSchema.parse({ ...header, payload }).payload,
    payload,
  );
  const generation = {
    kind: "finite-profiles",
    visited: 128,
    candidates: 12,
    complete: false,
  };
  assert.deepEqual(
    workerResponseSchema.parse({
      ...header,
      payload: { ...payload, generation },
    }).payload.generation,
    generation,
  );
  for (const invalid of [
    undefined,
    {},
    { ...generation, visited: -1 },
    { ...generation, complete: "yes" },
  ])
    assert.throws(() =>
      workerResponseSchema.parse({
        ...header,
        payload: { ...payload, generation: invalid },
      }),
    );
});

test("observation inference cache preserves original and rejects stale, mismatched and expired associations", async () => {
  const now = Date.parse("2029-12-31T00:00:00Z");
  const source = observationSchema.parse(observation());
  const req = request([source]);
  const result = (
    await infer(req, pool, calculate, {
      ...options,
      now,
      expiresAt: Date.parse(source.expiresAt),
    })
  ).result;
  const envelope = {
    schemaVersion: 1,
    battleId: source.battleId,
    ownerId: "owner",
    revision: 0,
    lastAcceptedEditAt: now,
    finishedAt: null,
    deletedAt: null,
    payload: source,
  };
  const attached = await attachObservationInference(
    envelope,
    result,
    req.payload.revealedInfo,
    now,
  );
  const roundTrip = temporaryEnvelopeSchema.parse(
    JSON.parse(JSON.stringify({ ...envelope, revision: 1, payload: attached })),
  );
  assert.deepEqual(
    savedInferenceResult(roundTrip.payload.savedInference),
    result,
  );
  const { savedInference, ...original } = roundTrip.payload;
  assert.deepEqual(original, source);
  assert.deepEqual(savedInference.revealedInfo, req.payload.revealedInfo);
  for (const mode of ["most-likely", "likely", "all", "specified"]) {
    assert.ok(
      inferenceCalculations(
        roundTrip,
        result,
        mode,
        result.candidates[0].build.id,
        now + 1,
      ).length,
    );
  }
  assert.throws(
    () =>
      inferenceCalculations(
        { ...roundTrip, revision: 2 },
        result,
        "all",
        undefined,
        now + 1,
      ),
    /Stale/,
  );
  assert.throws(
    () =>
      inferenceCalculations(
        { ...envelope, revision: 1 },
        result,
        "all",
        undefined,
        now + 1,
      ),
    /Stale/,
  );
  await assert.rejects(
    attachObservationInference(
      { ...envelope, payload: { ...source, enabled: false } },
      result,
      req.payload.revealedInfo,
      now,
    ),
    /active observation/,
  );
  let submitted;
  let failures = 0;
  const stop = runObservationInference(
    roundTrip,
    async () => ({ dataVersion: "test", master: {} }),
    () => ({
      submit(value) {
        submitted = value;
        return true;
      },
      dispose() {},
    }),
    () => {},
    () => failures++,
    () => now,
    () => id(999),
  );
  await new Promise((resolve) => setTimeout(resolve, 0));
  stop();
  assert.equal(failures, 0);
  assert.deepEqual(submitted.payload.observations, [source]);
  assert.equal(submitted.revision, 1);
  const sql = new DatabaseSync(":memory:");
  try {
    sql.exec(
      "CREATE TABLE temporary_battles(finished_at INTEGER, payload TEXT)",
    );
    sql
      .prepare("INSERT INTO temporary_battles VALUES(NULL,?)")
      .run(JSON.stringify(attached));
    sql
      .prepare(`UPDATE temporary_battles SET ${finishTemporarySet}`)
      .run(...finishTemporaryValues(now));
    const finished = sql.prepare("SELECT * FROM temporary_battles").get();
    assert.equal(finished.finished_at, now);
    assert.deepEqual(JSON.parse(finished.payload), source);
  } finally {
    sql.close();
  }
  for (const change of [
    { enabled: false },
    { revision: 1 },
    { reliability: "unverified" },
    { payload: { before: hp(200), after: hp(170) } },
    {
      actionOrder: {
        order: "before",
        samePriority: true,
        trickRoom: false,
        attackerTailwind: false,
        defenderTailwind: false,
      },
    },
  ])
    assert.throws(() => observationSchema.parse({ ...attached, ...change }));
  for (const change of [
    { targetPokemonId: id(3) },
    { versions: { ...versions, engineVersion: "other" } },
    { expiresAt: "2030-01-02T00:00:00.000Z" },
    { observationIds: [id(999)] },
    { expiresAt: "2029-12-31T12:00:00.000Z" },
    { calculatedAt: source.expiresAt },
  ])
    assert.throws(() =>
      observationSchema.parse({
        ...attached,
        savedInference: { ...savedInference, result: { ...result, ...change } },
      }),
    );
  for (const [input, changedResult, clock] of [
    [{ ...envelope, revision: 1 }, result, now],
    [envelope, { ...result, observationHash: "changed" }, now],
    [envelope, result, Date.parse(source.expiresAt)],
    [{ ...envelope, finishedAt: now }, result, now],
    [{ ...envelope, deletedAt: now, payload: null }, result, now],
  ])
    await assert.rejects(
      attachObservationInference(
        input,
        changedResult,
        req.payload.revealedInfo,
        clock,
      ),
    );
  assert.throws(() =>
    assertTemporaryEnvelopeLive(
      roundTrip,
      "owner",
      Date.parse(source.expiresAt),
    ),
  );
  assert.throws(() =>
    assertTemporaryEnvelopeLive(roundTrip, "other-owner", now),
  );
});

test("stored observation and inference are invalidated on finish and physically swept at seven days", async () => {
  let now = Date.parse("2029-12-20T00:00:00Z");
  const source = observationSchema.parse(observation());
  const req = request([source]);
  const result = (
    await infer(req, pool, calculate, {
      ...options,
      now,
      expiresAt: Date.parse(source.expiresAt),
    })
  ).result;
  const sql = new DatabaseSync(":memory:");
  try {
    sql.exec(
      await readFile(
        new URL(
          "../../packages/database/temporary-migrations/0000_temporary.sql",
          import.meta.url,
        ),
        "utf8",
      ),
    );
    const db = {
      prepare(query) {
        return {
          bind(...args) {
            return {
              async first() {
                return sql.prepare(query).get(...args) ?? null;
              },
              async all() {
                return {
                  success: true,
                  results: sql.prepare(query).all(...args),
                };
              },
            };
          },
        };
      },
    };
    const store = new TemporaryBattles(db, () => now);
    await store.writeEnvelope("owner", source.battleId, source);
    const envelope = await store.readEnvelope("owner", source.battleId);
    const saved = await attachObservationInference(
      envelope,
      result,
      req.payload.revealedInfo,
      now,
    );
    await store.writeEnvelope("owner", source.battleId, saved, 0);
    assert.deepEqual(
      (await store.readEnvelope("owner", source.battleId)).payload,
      saved,
    );
    now += 1000;
    await store.finish("owner", source.battleId, 1);
    const finished = await store.read("owner", source.battleId, now);
    const { savedInference: _saved, ...original } = saved;
    const deadline = now + TEMPORARY_MS;
    const clamped = {
      ...original,
      expiresAt: new Date(deadline).toISOString(),
    };
    assert.deepEqual(finished.payload, clamped);
    now = deadline - 1;
    assert.deepEqual(
      (await store.readEnvelope("owner", source.battleId)).payload,
      clamped,
    );
    assert.deepEqual(await sweepTemporary(store, now), { expired: 0 });
    now++;
    assert.equal(await store.readEnvelope("owner", source.battleId), null);
    assert.deepEqual(await sweepTemporary(store, now), { expired: 1 });
    assert.deepEqual(
      {
        ...sql
          .prepare("SELECT payload,deleted_at FROM temporary_battles")
          .get(),
      },
      { payload: null, deleted_at: now },
    );
    assert.equal(
      await store.restore("owner", { ...finished, payload: saved }),
      null,
    );
    assert.equal(await store.edit("owner", source.battleId, 2, saved), null);
    assert.equal(await store.create("owner", source.battleId, saved), null);
    assert.deepEqual(await sweepTemporary(store, now), { expired: 0 });
  } finally {
    sql.close();
  }
});

test("product generation ranks pinned M06 choices before spending its finite budget", async () => {
  const raw = JSON.parse(
    await readFile(
      new URL("../../tests/fixtures/master/synthetic-v1.json", import.meta.url),
    ),
  );
  raw.rulesets[0].bannedCombinations = [];
  const master = normalizeMaster(raw, {
    commit: raw.commit,
    sha256: "a".repeat(64),
  });
  const profile = {
    level: 50,
    natureId: "hardy",
    statPoints: { hp: 0, atk: 0, def: 0, spa: 0, spd: 0, spe: 0 },
  };
  const meta = metaFixture();
  meta.data.speciesId = "base";
  meta.data.groups.move[0].id = "second";
  meta.data.groups.move[1].id = "first";
  const snapshot = {
    master,
    versions: {
      ...versions,
      dataVersion: master.dataVersion,
      rulesetId: master.rulesets[0].id,
      metaVersion: meta.version,
    },
    pool: [],
    generation: {
      speciesId: "base",
      profiles: [profile],
      listed: [],
      options: { maxVisits: 1 },
    },
    meta,
  };
  const controls = { signal: new AbortController().signal, assertLive() {} };
  const result = await supplyProductCandidates(snapshot, controls);
  assert.deepEqual(result.pool[0].build.moves, ["second", "first"]);
  assert.equal(result.scope.visited, 1);
  assert.equal(result.complete, false);
  assert.equal(result.scope.kind, "finite-profiles");
  assert.deepEqual(await supplyProductCandidates(snapshot, controls), result);
  const illegalMaster = structuredClone(master);
  illegalMaster.rulesets[0].bannedCombinations = [["first", "second"]];
  const rejected = generateCandidates(
    illegalMaster,
    illegalMaster.rulesets[0].id,
    "base",
    [profile],
    [],
    {
      maxVisits: 1000,
      ordering: metaCandidateOrdering("base", meta.version, meta),
    },
  );
  assert.equal(rejected.scope.rejected, 3);
  assert.ok(rejected.pool.every(({ build }) => build.moves.length === 1));
  const withItem = structuredClone(meta);
  withItem.data.groups.held_item = [
    { ...withItem.data.groups.ability[0], id: "item" },
  ];
  withItem.data.missing = withItem.data.missing.filter(
    (group) => group !== "held_item",
  );
  const itemFirst = await supplyProductCandidates(
    { ...snapshot, meta: withItem },
    controls,
  );
  assert.equal(itemFirst.pool[0].build.itemId, "item");
  const tied = structuredClone(meta);
  tied.data.groups.move[0].percentage = 0;
  assert.deepEqual(metaCandidateOrdering("base", meta.version, tied).moves, [
    "first",
    "second",
  ]);
  tied.data.groups.move[0].percentage = null;
  tied.data.missing = Object.keys(tied.data.groups).filter(
    (group) =>
      !tied.data.groups[group].length ||
      tied.data.groups[group].some((entry) => entry.percentage === null),
  );
  assert.deepEqual(metaCandidateOrdering("base", meta.version, tied).moves, [
    "first",
  ]);
  const exhaustive = generateCandidates(
    master,
    master.rulesets[0].id,
    "base",
    [profile],
    [],
    {
      maxVisits: 1000,
      ordering: metaCandidateOrdering("base", meta.version, meta),
    },
  );
  const ordinary = generateCandidates(
    master,
    master.rulesets[0].id,
    "base",
    [profile],
    [],
    { maxVisits: 1000 },
  );
  const identities = (generated) =>
    generated.pool
      .map(({ build }) =>
        JSON.stringify([
          build.abilityId,
          build.itemId,
          [...build.moves].sort(),
        ]),
      )
      .sort();
  assert.equal(exhaustive.scope.complete, true);
  assert.equal(exhaustive.pool[0].usage, null);
  assert.equal(exhaustive.pool[0].stage, "unlisted");
  const zeroBudget = generateCandidates(
    master,
    master.rulesets[0].id,
    "base",
    [profile],
    [],
    {
      maxVisits: 0,
      ordering: metaCandidateOrdering("base", meta.version, meta),
    },
  );
  assert.equal(zeroBudget.scope.visited, 0);
  assert.equal(zeroBudget.scope.complete, false);
  assert.deepEqual(zeroBudget.pool, []);
  assert.deepEqual(identities(exhaustive), identities(ordinary));
  assert.ok(
    exhaustive.pool.some(
      ({ build }) => build.moves.length === 1 && build.moves[0] === "first",
    ),
  );

  for (const response of [
    null,
    { ...meta, version: "b".repeat(64) },
    { ...meta, data: { ...meta.data, speciesId: "wrong" } },
    { status: "unavailable", version: null, data: null },
  ]) {
    assert.equal(
      metaCandidateOrdering("base", meta.version, response),
      undefined,
    );
    const fallback = await supplyProductCandidates(
      { ...snapshot, meta: response },
      controls,
    );
    assert.deepEqual(fallback.pool[0].build.moves, ["first"]);
    assert.equal(fallback.complete, false);
  }
  const unknown = structuredClone(meta);
  unknown.data.groups.move[0].id = "not-in-catalog";
  const retained = generateCandidates(
    master,
    master.rulesets[0].id,
    "base",
    [profile],
    [],
    {
      maxVisits: 1000,
      ordering: metaCandidateOrdering("base", meta.version, unknown),
    },
  );
  assert.deepEqual(identities(retained), identities(ordinary));
  const empty = structuredClone(meta);
  for (const category of Object.keys(empty.data.groups))
    empty.data.groups[category] = [];
  empty.data.missing = Object.keys(empty.data.groups);
  assert.equal(metaCandidateOrdering("base", meta.version, empty), undefined);
});
