import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import * as d from "../../packages/domain/src/index.ts";
import {
  packInference,
  unpackInference,
} from "../../packages/domain/src/inference-cache.ts";
import { TEMPORARY_BYTES } from "../../packages/domain/src/temporary-limits.ts";
import { hpCandidates } from "../hp/rounding.mjs";

test("collection contracts are tagged, strict, bounded and preserve the calculation build contract", () => {
  const build = JSON.parse(
    readFileSync(
      new URL("../../tests/fixtures/domain/build-v1.json", import.meta.url),
    ),
  );
  const individual = {
    schemaVersion: 1,
    revision: 0,
    id: build.id,
    kind: "individual",
    build,
    memo: "",
    boxId: null,
  };
  assert.deepEqual(d.individualSchema.parse(individual), individual);
  assert.deepEqual(d.longTermResourceSchema.parse(build), build);
  for (const change of [
    { id: crypto.randomUUID() },
    { revision: 1 },
    { kind: "unknown" },
    { memo: "m".repeat(2001) },
    { boxId: "invalid" },
    { extra: true },
    { build: { ...build, moves: ["a", "b", "c", "d", "e"] } },
    { build: { ...build, moves: ["a", "a"] } },
    {
      build: {
        ...build,
        statPoints: { hp: 33, atk: 0, def: 0, spa: 0, spd: 0, spe: 0 },
      },
    },
  ])
    assert.throws(() => d.individualSchema.parse({ ...individual, ...change }));
  assert.equal(
    d.individualSchema.parse({
      ...individual,
      memo: "m".repeat(2000),
      build: { ...build, moves: ["a", "b", "c", "d"] },
    }).memo.length,
    2000,
  );
  assert.equal(
    d.individualSchema.parse({ ...individual, build: { ...build, moves: [] } })
      .build.moves.length,
    0,
  );
  const box = {
    schemaVersion: 1,
    revision: 0,
    id: build.id,
    kind: "box",
    name: "b",
  };
  assert.deepEqual(d.boxSchema.parse(box), box);
  for (const name of ["", " ", "n".repeat(101), null])
    assert.throws(() => d.boxSchema.parse({ ...box, name }));
  assert.equal(
    d.boxSchema.parse({ ...box, name: "n".repeat(100) }).name.length,
    100,
  );
  const party = {
    ...box,
    kind: "party",
    rulesetId: "r",
    dataVersion: "v",
    engineVersion: "e",
    slots: Array(6).fill(null),
  };
  assert.deepEqual(d.partySchema.parse(party), party);
  for (const slots of [
    Array(5).fill(null),
    Array(7).fill(null),
    ["bad", ...Array(5).fill(null)],
    new Array(6),
  ])
    assert.throws(() => d.partySchema.parse({ ...party, slots }));
  for (const payload of [individual, box, party]) {
    assert.deepEqual(d.collectionResourceSchema.parse(payload), payload);
    const mutation = {
      schemaVersion: 1,
      resourceId: build.id,
      baseRevision: 0,
      mutationId: crypto.randomUUID(),
      leaseToken: crypto.randomUUID(),
      payload,
    };
    assert.deepEqual(d.compatibleMutationSchema.parse(mutation), mutation);
  }
});

test("legacy mutation compatibility preserves the wire payload and requires explicit authority", () => {
  const payload = JSON.parse(
    readFileSync(
      new URL("../../tests/fixtures/domain/build-v0.json", import.meta.url),
    ),
  );
  const wire = {
    schemaVersion: 1,
    resourceId: payload.id,
    baseRevision: 42,
    mutationId: crypto.randomUUID(),
    leaseToken: crypto.randomUUID(),
    payload,
  };
  assert.deepEqual(d.compatibleMutationSchema.parse(wire), wire);
  assert.throws(() => d.mutationSchema.parse(wire));
  for (const change of [
    { resourceId: crypto.randomUUID() },
    { baseRevision: undefined },
    { baseRevision: -1 },
    { baseRevision: Number.MAX_SAFE_INTEGER },
    { schemaVersion: 0 },
    { leaseToken: null },
    { extra: true },
    { payload: { ...payload, level: 101 } },
    { payload: { ...payload, revision: 42 } },
    { payload: { ...payload, schemaVersion: 2 } },
  ])
    assert.throws(() =>
      d.compatibleMutationSchema.parse({ ...wire, ...change }),
    );
});

test("action-order evidence preserves legacy observations and validates nullable known conditions", () => {
  assert.deepEqual(d.observationSchema.parse(observation), observation);
  const actionOrder = {
    order: "before",
    samePriority: true,
    trickRoom: false,
    attackerTailwind: null,
    defenderTailwind: true,
  };
  for (const value of [actionOrder, { ...actionOrder, order: "after" }, null]) {
    const saved = { ...observation, actionOrder: value };
    assert.deepEqual(d.observationSchema.parse(saved), saved);
  }
  for (const input of [
    null,
    [],
    false,
    { ...observation, extra: true },
    { ...observation, actionOrder: undefined },
    { ...observation, actionOrder: {} },
    { ...observation, actionOrder: { ...actionOrder, order: "tie" } },
    { ...observation, actionOrder: { ...actionOrder, samePriority: 1 } },
    { ...observation, actionOrder: { ...actionOrder, trickRoom: "unknown" } },
    {
      ...observation,
      actionOrder: { ...actionOrder, attackerTailwind: undefined },
    },
    { ...observation, actionOrder: { ...actionOrder, verified: true } },
  ])
    assert.throws(() => d.observationSchema.parse(input), TypeError);
});

test("temporary envelope validates version, lifecycle, payload and payload-free tombstones", () => {
  const edit = Date.parse("2026-12-02T00:00:00.000Z");
  const envelope = {
    schemaVersion: 1,
    battleId: id,
    ownerId: "auth-owner",
    revision: 0,
    lastAcceptedEditAt: edit,
    finishedAt: edit,
    deletedAt: null,
    payload: revealedInfo,
  };
  for (const payload of [revealedInfo, observation, inference]) {
    const value = { ...envelope, payload };
    const parsed = d.temporaryEnvelopeSchema.parse(value);
    assert.deepEqual(parsed, value);
    assert.notEqual(parsed.payload, payload);
  }
  const tombstone = { ...envelope, deletedAt: edit + 1, payload: null };
  assert.deepEqual(d.temporaryEnvelopeSchema.parse(tombstone), tombstone);
  const maxEdit = Number.MAX_SAFE_INTEGER - d.ABANDONMENT_MS - d.RETENTION_MS;
  assert.equal(
    d.temporaryEnvelopeSchema.parse({
      ...envelope,
      lastAcceptedEditAt: maxEdit,
      finishedAt: null,
    }).lastAcceptedEditAt,
    maxEdit,
  );
  const bad = [
    revealedInfo,
    { ...envelope, schemaVersion: 0 },
    { ...envelope, schemaVersion: 2 },
    { ...envelope, extra: true },
    { ...envelope, battleId: "not-a-uuid" },
    { ...envelope, ownerId: "" },
    { ...envelope, revision: -1 },
    { ...envelope, revision: Number.MAX_SAFE_INTEGER + 1 },
    { ...envelope, lastAcceptedEditAt: -1 },
    { ...envelope, lastAcceptedEditAt: 1.5 },
    { ...envelope, lastAcceptedEditAt: maxEdit + 1, finishedAt: null },
    { ...envelope, finishedAt: edit - 1 },
    { ...envelope, finishedAt: edit + d.ABANDONMENT_MS + 1 },
    { ...envelope, finishedAt: NaN },
    { ...envelope, payload: null },
    { ...envelope, payload: build },
    { ...envelope, deletedAt: edit },
    { ...tombstone, deletedAt: edit - 1 },
    { ...tombstone, deletedAt: -1 },
    {
      ...envelope,
      payload: {
        ...observation,
        battleId: "00000000-0000-4000-8000-000000000002",
      },
    },
    ...[observation, inference].map((payload) => ({
      ...envelope,
      payload: { ...payload, expiresAt: "2026-12-09T00:00:00.001Z" },
    })),
    ...Object.keys(envelope).map((key) => {
      const value = { ...envelope };
      delete value[key];
      return value;
    }),
  ];
  for (const value of bad)
    assert.throws(() => d.temporaryEnvelopeSchema.parse(value), TypeError);
  assert.deepEqual(envelope.payload, revealedInfo);
});

test("temporary envelope live guard checks owner, future time, nested expiry and exact deadlines", () => {
  const envelope = {
    schemaVersion: 1,
    battleId: id,
    ownerId: "auth-owner",
    revision: 0,
    lastAcceptedEditAt: 1000,
    finishedAt: 2000,
    deletedAt: null,
    payload: revealedInfo,
  };
  for (const finishedAt of [null, 2000]) {
    const value = { ...envelope, finishedAt };
    const expiry = (finishedAt ?? 1000 + d.ABANDONMENT_MS) + d.RETENTION_MS;
    for (const now of [2000, expiry - 1])
      assert.deepEqual(
        d.assertTemporaryEnvelopeLive(value, "auth-owner", now),
        value,
      );
    for (const now of [expiry, expiry + 1, 999, -1, 0.1, NaN, Infinity])
      assert.throws(() =>
        d.assertTemporaryEnvelopeLive(value, "auth-owner", now),
      );
  }
  assert.throws(() => d.assertTemporaryEnvelopeLive(envelope, "other", 2000));
  assert.throws(() => d.assertTemporaryEnvelopeLive(envelope, "", 2000));
  assert.throws(() =>
    d.assertTemporaryEnvelopeLive(envelope, "auth-owner", 1999),
  );
  assert.throws(() =>
    d.assertTemporaryEnvelopeLive(
      { ...envelope, deletedAt: 2000, payload: null },
      "auth-owner",
      2000,
    ),
  );
  const edit = Date.parse("2026-12-02T00:00:00.000Z");
  const nestedExpiry = Date.parse(observation.expiresAt);
  const value = {
    ...envelope,
    lastAcceptedEditAt: edit,
    finishedAt: null,
    payload: observation,
  };
  assert.deepEqual(
    d.assertTemporaryEnvelopeLive(value, "auth-owner", nestedExpiry - 1),
    value,
  );
  assert.throws(() =>
    d.assertTemporaryEnvelopeLive(value, "auth-owner", nestedExpiry),
  );
  // A fresh envelope is required after reconnect; validation alone does not
  // authenticate locally stored metadata or authorize an offline display.
  assert.deepEqual(value.payload, observation);
});

const fixture = (name) =>
  JSON.parse(
    readFileSync(
      new URL(`../../tests/fixtures/domain/${name}.json`, import.meta.url),
    ),
  );
const build = fixture("build-v1");
const id = build.id;
const versions = {
  rulesetId: "synthetic",
  dataVersion: "fixture-1",
  engineVersion: "fixture-1",
};
const iv = { ...versions, inferenceVersion: "fixture-1", metaVersion: null };
const ranks = {
  atk: 0,
  def: 0,
  spa: 0,
  spd: 0,
  spe: 0,
  accuracy: null,
  evasion: null,
};
const screens = { reflect: false, lightScreen: false, auroraVeil: null };
const state = {
  currentHp: null,
  ranks,
  status: "healthy",
  abilityId: "blaze",
  itemId: null,
};
const context = {
  versions,
  attacker: build,
  defender: build,
  attackerState: state,
  defenderState: { ...state, abilityId: "immunity" },
  moveId: "synthetic",
  weather: null,
  terrain: null,
  attackerScreens: screens,
  defenderScreens: screens,
  critical: "unknown",
};
const hp = { kind: "exact", value: 1, full: true, fainted: false };
const distribution = {
  condition: "unconditional",
  outcomes: [
    { damage: 0, probability: 0 },
    { damage: 1, probability: 1 },
  ],
};
const success = { status: "success", versions, verified: true, distribution };
const partial = {
  ...success,
  status: "partial",
  assumptions: ["synthetic"],
  warnings: ["unverified"],
};
const unsupported = {
  status: "unsupported",
  versions,
  reason: "level not validated",
};
const observation = {
  schemaVersion: 1,
  revision: 0,
  id,
  battleId: id,
  targetPokemonId: id,
  eventId: id,
  type: "damage",
  payload: { before: hp, after: hp },
  context,
  reliability: "unverified",
  enabled: true,
  expiresAt: "2026-12-09T00:00:00.000Z",
};
const search = { explored: 0, unexplored: 1, cutoffReason: "budget" };
const inference = {
  schemaVersion: 1,
  revision: 0,
  targetPokemonId: id,
  candidates: [{ build, weight: 0.5, listed: false }],
  weightMeaning: "approximate",
  contradictions: [],
  observationIds: [id],
  observationHash: "synthetic-hash",
  search,
  versions: iv,
  calculatedAt: "2026-12-02T00:00:00.000Z",
  expiresAt: observation.expiresAt,
};
const header = { protocolVersion: 1, requestId: id, revision: 0, versions: iv };
const revealedInfo = {
  schemaVersion: 1,
  revision: 0,
  pokemonId: id,
  moves: [],
  abilityId: null,
  itemId: { kind: "unknown" },
};
const inferPayload = {
  targetPokemonId: id,
  speciesId: build.speciesId,
  revealedInfo,
  observations: [observation],
};
test("versioned build fixtures, explicit legacy migration and safe boundaries", () => {
  assert.deepEqual(d.buildSchema.parse(build), build);
  assert.deepEqual(d.migrateBuild(fixture("build-v0")), build);
  for (const level of [1, 49, 50, 100])
    d.buildSchema.parse({ ...build, level });
  for (const change of [
    { schemaVersion: 0 },
    { schemaVersion: 2 },
    { revision: -1 },
    { revision: 2 ** 53 },
    { level: 0 },
    { level: 101 },
    { speciesId: id },
    { extra: 1 },
    { moves: null },
  ])
    assert.throws(() => d.buildSchema.parse({ ...build, ...change }));
  assert.throws(() => d.migrateBuild(build));
  assert.throws(() => d.migrateBuild({ ...fixture("build-v0"), level: 101 }));
  const inherited = Object.assign(Object.create({ id }), build);
  delete inherited.id;
  assert.throws(() => d.buildSchema.parse(inherited));
  assert.throws(() => d.buildSchema.parse({ ...build, moves: new Array(1) }));
  for (const bad of [null, [], 1, {}, { ...build, id: "bad" }])
    assert.throws(() => d.buildSchema.parse(bad));
});
test("probability distributions reject corrupt and unsupported numeric results", () => {
  for (const n of [0, 1]) assert.equal(d.probabilitySchema.parse(n), n);
  for (const n of [NaN, Infinity, -Infinity, -1, 1.1, "1"])
    assert.throws(() => d.probabilitySchema.parse(n));
  d.distributionSchema.parse(distribution);
  for (const condition of ["on-hit", "on-critical-hit"])
    d.distributionSchema.parse({ ...distribution, condition });
  d.distributionSchema.parse({
    condition: "unconditional",
    outcomes: [{ damage: 1, probability: 1 - 5e-10 }],
  });
  for (const outcomes of [
    [],
    [{ damage: 0, probability: 0.9 }],
    [{ damage: -1, probability: 1 }],
  ])
    assert.throws(() =>
      d.distributionSchema.parse({ ...distribution, outcomes }),
    );
  for (const result of [success, partial, unsupported])
    d.calculationResultSchema.parse(result);
  assert.throws(() =>
    d.calculationResultSchema.parse({ ...unsupported, distribution }),
  );
  assert.throws(() =>
    d.calculationResultSchema.parse({ ...partial, warnings: [] }),
  );
  assert.equal(d.canExclude(success), true);
  for (const result of [partial, unsupported, { ...success, verified: false }])
    assert.equal(d.canExclude(result), false);
});
test("observation snapshots and HP modes preserve event identity", () => {
  for (const critical of [true, false, "unknown"])
    d.contextSchema.parse({ ...context, critical });
  const parsed = d.observationSchema.parse(observation);
  parsed.context.attacker.moves.push("changed");
  assert.deepEqual(context.attacker.moves, ["synthetic"]);
  for (const value of [0, 100])
    d.hpSchema.parse({ ...hp, kind: "rounded-percent", value });
  d.hpSchema.parse({ ...hp, kind: "lower-bound" });
  d.hpSchema.parse({
    kind: "approximate",
    min: 0,
    max: 1,
    full: false,
    fainted: false,
  });
  for (const value of [-1, 101])
    assert.throws(() =>
      d.hpSchema.parse({ ...hp, kind: "rounded-percent", value }),
    );
  assert.throws(() =>
    d.hpSchema.parse({
      kind: "approximate",
      min: 2,
      max: 1,
      full: false,
      fainted: false,
    }),
  );
  assert.throws(() => d.hpSchema.parse({ ...hp, full: "true" }));
  assert.throws(() =>
    d.observationSchema.parse({ ...observation, eventId: undefined }),
  );
  d.inferenceResultSchema.parse(inference);
  assert.throws(() =>
    d.inferenceVersionsSchema.parse({ ...iv, metaVersion: undefined }),
  );
  d.inferenceVersionsSchema.parse({ ...iv, metaVersion: "fixture-1" });
});
test("worker variants, stale response rejection, sync boundaries", () => {
  for (const [kind, payload] of [
    ["calculate", context],
    ["infer", inferPayload],
    ["cancel", { targetRequestId: id }],
  ])
    d.workerRequestSchema.parse({ ...header, kind, payload });
  const response = { ...header, kind: "progress", payload: search };
  for (const [kind, payload] of [
    ["result", success],
    ["result", inference],
    ["progress", { explored: 1, unexplored: 0, cutoffReason: null }],
    ["error", { code: "crash", retryable: false }],
    ["cancelled", { targetRequestId: id }],
  ])
    d.workerResponseSchema.parse({ ...header, kind, payload });
  assert.equal(d.acceptsResponse(header, response), true);
  for (const change of [
    { requestId: "00000000-0000-4000-8000-000000000002" },
    { revision: 1 },
    { versions: { ...iv, metaVersion: "old" } },
    { versions: { ...iv, dataVersion: "old" } },
  ])
    assert.equal(d.acceptsResponse(header, { ...response, ...change }), false);
  for (const key of Object.keys(iv))
    assert.equal(
      d.acceptsResponse(header, {
        ...response,
        versions: { ...iv, [key]: "stale" },
      }),
      false,
    );
  assert.throws(() =>
    d.workerResponseSchema.parse({ ...response, protocolVersion: 2 }),
  );
  assert.throws(() =>
    d.workerRequestSchema.parse({ ...header, kind: "unknown", payload: {} }),
  );
  const revealed = {
    schemaVersion: 1,
    revision: 0,
    pokemonId: id,
    moves: [],
    abilityId: null,
    itemId: null,
  };
  for (const payload of [build, revealed])
    d.mutationSchema.parse({
      schemaVersion: 1,
      resourceId: id,
      baseRevision: 0,
      mutationId: id,
      leaseToken: id,
      payload,
    });
  d.errorSchema.parse({ code: "conflict", requestId: id, retryable: false });
});
test("UTC calendar and seven day expiry are exact", () => {
  assert.equal(d.expiresAt("2026-12-02T00:00:00.000Z"), observation.expiresAt);
  const expiry = Date.parse(observation.expiresAt);
  d.assertLive(observation.expiresAt, expiry - 1);
  for (const now of [expiry, expiry + 1, NaN])
    assert.throws(() => d.assertLive(observation.expiresAt, now));
  for (const time of [
    "2026-02-30T00:00:00.000Z",
    "2026-12-02T09:00:00+09:00",
    "bad",
  ])
    assert.throws(() => d.utcSchema.parse(time));
  assert.equal(d.ABANDONMENT_MS, 30 * 24 * 60 * 60 * 1000);
});

test("unobserved HP flags preserve endpoint candidates", () => {
  for (const kind of [
    "exact",
    "rounded-percent",
    "lower-bound",
    "approximate",
  ]) {
    const values =
      kind === "approximate" ? { min: 0, max: 200 } : { value: 100 };
    for (const full of [true, false, null])
      for (const fainted of [true, false, null]) {
        const input = { kind, ...values, full, fainted };
        assert.deepEqual(d.hpSchema.parse(input), input);
      }
  }
  for (const [maxHp, value, flag, expected] of [
    [200, 100, "full", [199, 200]],
    [201, 0, "fainted", [0, 1]],
  ]) {
    for (const observed of [null, true, false]) {
      const parsed = d.hpSchema.parse({
        kind: "rounded-percent",
        value,
        full: null,
        fainted: null,
        [flag]: observed,
      });
      assert.deepEqual(
        hpCandidates(maxHp, {
          percent: parsed.value,
          full: parsed.full,
          fainted: parsed.fainted,
        }),
        observed === null
          ? expected
          : expected.filter(
              (hp) => (flag === "full" ? hp === maxHp : hp === 0) === observed,
            ),
      );
    }
  }
  for (const flag of ["full", "fainted"])
    assert.throws(() => d.hpSchema.parse({ ...hp, [flag]: undefined }));
});

test("calculation and observation snapshots round-trip build and current state", () => {
  for (const status of ["healthy", "brn"]) {
    const snapshot = {
      ...context,
      attacker: { ...build, abilityId: "blaze", itemId: "leftovers" },
      attackerState: { ...state, status, abilityId: "immunity", itemId: null },
    };
    const saved = JSON.parse(
      JSON.stringify({ ...observation, context: snapshot }),
    );
    const parsed = d.observationSchema.parse(saved);
    assert.deepEqual(parsed.context, snapshot);
    assert.deepEqual(
      d.workerRequestSchema.parse({
        ...header,
        kind: "calculate",
        payload: snapshot,
      }).payload,
      snapshot,
    );
    parsed.context.attackerState.status = "par";
    assert.equal(snapshot.attackerState.status, status);
  }
  for (const side of ["attackerState", "defenderState"]) {
    for (const status of [null, "par", "slp", "psn", "tox", "frz"])
      d.contextSchema.parse({ ...context, [side]: { ...state, status } });
    for (const change of [
      { status: "burn" },
      { abilityId: "Bad ID" },
      { itemId: "Bad ID" },
      { extra: true },
    ])
      assert.throws(() =>
        d.contextSchema.parse({ ...context, [side]: { ...state, ...change } }),
      );
  }
});

test("calculate request versions must agree with the envelope", () => {
  for (const key of Object.keys(versions)) {
    for (const changeHeader of [true, false]) {
      const request = {
        ...header,
        kind: "calculate",
        versions: changeHeader ? { ...iv, [key]: "stale" } : iv,
        payload: changeHeader
          ? context
          : { ...context, versions: { ...versions, [key]: "stale" } },
      };
      assert.throws(() => d.workerRequestSchema.parse(request));
    }
  }
});

test("worker result versions must agree with the envelope", () => {
  for (const payload of [success, partial, unsupported, inference]) {
    for (const key of Object.keys(payload.versions)) {
      const response = {
        ...header,
        kind: "result",
        payload: {
          ...payload,
          versions: { ...payload.versions, [key]: "stale" },
        },
      };
      assert.throws(() => d.workerResponseSchema.parse(response));
      assert.throws(() => d.acceptsResponse(header, response));
    }
  }
});

test("build calculation inputs and observed conditions survive storage and Workers", () => {
  for (const known of [true, false]) {
    const configured = {
      ...build,
      natureId: known ? "adamant" : null,
      statPoints: known
        ? { hp: 0, atk: 32, def: 1, spa: 0, spd: 0, spe: 31 }
        : null,
    };
    assert.deepEqual(
      d.buildSchema.parse(JSON.parse(JSON.stringify(configured))),
      configured,
    );
    const snapshot = {
      ...context,
      attacker: configured,
      defender: configured,
      attackerState: {
        ...state,
        currentHp: known ? { ...hp, value: 10, full: false } : null,
        ranks: { ...ranks, atk: known ? -6 : null, spa: known ? 6 : null },
      },
      terrain: known ? "electricterrain" : null,
      attackerScreens: {
        reflect: known ? false : null,
        lightScreen: known ? true : null,
        auroraVeil: null,
      },
      defenderScreens: {
        reflect: known ? true : null,
        lightScreen: null,
        auroraVeil: known ? false : null,
      },
    };
    const saved = d.observationSchema.parse(
      JSON.parse(JSON.stringify({ ...observation, context: snapshot })),
    );
    assert.deepEqual(saved.context, snapshot);
    for (const request of [
      { ...header, kind: "calculate", payload: snapshot },
      {
        ...header,
        kind: "infer",
        payload: { ...inferPayload, observations: [saved] },
      },
    ])
      assert.deepEqual(
        d.workerRequestSchema.parse(JSON.parse(JSON.stringify(request))),
        request,
      );
    saved.context.attackerState.ranks.atk = 1;
    assert.equal(snapshot.attackerState.ranks.atk, known ? -6 : null);
  }
  d.contextSchema.parse({ ...context, terrain: "none" });
  for (const atk of [0, 1, 31, 32])
    d.buildSchema.parse({ ...build, statPoints: { ...build.stats, atk } });
  for (const atk of [-1, 33, 0.5, NaN, Infinity, "32"])
    assert.throws(() =>
      d.buildSchema.parse({ ...build, statPoints: { ...build.stats, atk } }),
    );
  assert.throws(() => d.buildSchema.parse({ ...build, natureId: "Bad ID" }));
  for (const atk of [-7, 7, 0.5, NaN, Infinity, "0"])
    assert.throws(() =>
      d.pokemonStateSchema.parse({ ...state, ranks: { ...ranks, atk } }),
    );
  assert.throws(() =>
    d.pokemonStateSchema.parse({ ...state, currentHp: { ...hp, value: -1 } }),
  );
  assert.throws(() =>
    d.contextSchema.parse({
      ...context,
      defenderScreens: { ...screens, reflect: "false" },
    }),
  );
});

test("item states survive storage and Worker transfer", () => {
  for (const itemId of [{ kind: "unknown" }, null, "leftovers"]) {
    const snapshot = {
      ...context,
      attackerState: { ...state, itemId },
      defenderState: { ...state, itemId },
    };
    const saved = d.observationSchema.parse(
      JSON.parse(JSON.stringify({ ...observation, context: snapshot })),
    );
    assert.deepEqual(saved.context, snapshot);
    const known = { ...revealedInfo, itemId };
    assert.deepEqual(
      d.revealedInfoSchema.parse(JSON.parse(JSON.stringify(known))),
      known,
    );
    for (const request of [
      { ...header, kind: "calculate", payload: snapshot },
      {
        ...header,
        kind: "infer",
        payload: {
          ...inferPayload,
          revealedInfo: known,
          observations: [saved],
        },
      },
    ])
      assert.deepEqual(
        d.workerRequestSchema.parse(structuredClone(request)),
        request,
      );
  }
  for (const itemId of [
    undefined,
    { kind: "none" },
    { kind: "unknown", itemId: "leftovers" },
    "Bad ID",
  ])
    for (const [schema, base] of [
      [d.pokemonStateSchema, state],
      [d.revealedInfoSchema, revealedInfo],
    ])
      assert.throws(() => schema.parse({ ...base, itemId }));
});
test("infer supports zero observations and revealed-only updates", () => {
  for (const observations of [[], [observation]])
    for (const known of [
      revealedInfo,
      {
        ...revealedInfo,
        revision: 1,
        moves: ["synthetic"],
        abilityId: "blaze",
        itemId: "leftovers",
      },
    ]) {
      const request = {
        ...header,
        kind: "infer",
        payload: { ...inferPayload, revealedInfo: known, observations },
      };
      assert.deepEqual(
        d.workerRequestSchema.parse(JSON.parse(JSON.stringify(request))),
        request,
      );
    }
  const otherId = "00000000-0000-4000-8000-000000000002";
  for (const payload of [
    [],
    [observation],
    ...Object.keys(inferPayload).map((key) => ({
      ...inferPayload,
      [key]: undefined,
    })),
    { ...inferPayload, speciesId: "Bad ID" },
    { ...inferPayload, revealedInfo: { ...revealedInfo, pokemonId: otherId } },
    {
      ...inferPayload,
      observations: [{ ...observation, targetPokemonId: otherId }],
    },
  ])
    assert.throws(() =>
      d.workerRequestSchema.parse({ ...header, kind: "infer", payload }),
    );
});

test("compressed inference near both limits avoids excessive additional RSS", (t) => {
  // Emit literal framing followed by LZW's next-code repeated-phrase case.
  // Construct directly so the test does not need to compress megabytes first.
  const compressed = (length) => {
    const prefix = '{"format":"inference-dictionary-v1","nodes":["';
    const codes = Array.from(prefix, (char) => char.charCodeAt(0));
    codes.push(97);
    let remaining = length - 1;
    let phraseLength = 2;
    let next = 256 + prefix.length;
    while (remaining >= phraseLength) {
      codes.push(next++);
      remaining -= phraseLength++;
    }
    codes.push(...Array(remaining).fill(97));
    codes.push(...Array.from('"],"root":0}', (char) => char.charCodeAt(0)));
    return `lzw1:${btoa(codes.map((code) => String.fromCharCode(code >> 8, code & 255)).join(""))}`;
  };
  const packed = compressed(16_000_000).padEnd(TEMPORARY_BYTES, " ");
  const child = spawnSync(
    process.execPath,
    [
      "--experimental-strip-types",
      "--max-old-space-size=48",
      "--input-type=module",
      "-e",
      `import { readFileSync } from "node:fs";
     import { unpackInference } from "./packages/domain/src/inference-cache.ts";
     const baseline = process.resourceUsage().maxRSS;
     const value = unpackInference(readFileSync(0, "utf8"));
     if (value.length !== 16_000_000) process.exit(1);
     console.log(process.resourceUsage().maxRSS - baseline);`,
    ],
    { input: packed, encoding: "utf8" },
  );
  assert.equal(child.status, 0, child.stderr);
  assert.ok(Number(child.stdout.trim()) < 128 * 1024, child.stdout);
  t.diagnostic(`Additional peak RSS: ${child.stdout.trim()} KiB`);
  assert.throws(() => unpackInference(compressed(16_777_216)), /Expanded/);
});

test("compressed inference rejects millions of references within memory limits", (t) => {
  const packed = packInference(Array(4_000_000).fill(null));
  assert.ok(packed.length < TEMPORARY_BYTES);
  const child = spawnSync(
    process.execPath,
    [
      "--experimental-strip-types",
      "--max-old-space-size=48",
      "--input-type=module",
      "-e",
      `import assert from "node:assert/strict";
       import { readFileSync } from "node:fs";
       import { unpackInference } from "./packages/domain/src/inference-cache.ts";
       const input = readFileSync(0, "utf8");
       const baseline = process.resourceUsage().maxRSS;
       assert.throws(() => unpackInference(input), /Inference structure too large/);
       console.log(process.resourceUsage().maxRSS - baseline);`,
    ],
    { input: packed, encoding: "utf8" },
  );
  assert.equal(child.status, 0, child.stderr);
  assert.ok(Number(child.stdout.trim()) < 128 * 1024, child.stdout);
  t.diagnostic(`Additional peak RSS: ${child.stdout.trim()} KiB`);
});

test("inference structure, node and total reference budgets are bounded", () => {
  const dictionary = (nodes) =>
    JSON.stringify({
      format: "inference-dictionary-v1",
      nodes,
      root: nodes.length - 1,
    });
  assert.equal(unpackInference(dictionary(Array(32_768).fill(null))), null);
  assert.throws(
    () => unpackInference(dictionary(Array(32_769).fill(null))),
    /Too many inference nodes/,
  );
  const refs = [0, ...Array(131_072).fill(0)];
  assert.equal(unpackInference(dictionary([null, refs, refs])).length, 131_072);
  assert.throws(
    () => unpackInference(dictionary([null, refs, [...refs, 0]])),
    /Too many inference references/,
  );
  assert.throws(() => unpackInference("[".repeat(65)), /structure too deep/);
  assert.throws(
    () => unpackInference(`[${",".repeat(524_288)}]`),
    /structure too large/,
  );
  const escaped = '"\\\\\\"[],:{}';
  assert.equal(unpackInference(packInference(escaped)), escaped);
});

test("inference dictionary rejects malformed, cyclic and oversized expansions", () => {
  const value = {
    unicode: "日本語",
    nested: [{ a: null }, { a: null }],
    flags: [true, false],
  };
  assert.deepEqual(unpackInference(packInference(value)), value);
  for (const packed of [
    null,
    {},
    { format: "other", nodes: [] },
    { format: "inference-dictionary-v1", nodes: [[0, 0]], root: 0 },
    { format: "inference-dictionary-v1", nodes: [[2]], root: 0 },
    { format: "inference-dictionary-v1", nodes: [null, [1, 0, 0]], root: 1 },
    { format: "inference-dictionary-v1", nodes: [{}], root: 0 },
    { format: "inference-dictionary-v1", nodes: [null], root: 2 },
  ])
    assert.throws(() => unpackInference(JSON.stringify(packed)));
  assert.throws(() => unpackInference("x".repeat(TEMPORARY_BYTES + 1)));
  const nodes = ["a"];
  for (let i = 0; i < 30; i++) nodes.push([0, i, i]);
  assert.throws(
    () =>
      unpackInference(
        JSON.stringify({ format: "inference-dictionary-v1", nodes, root: 30 }),
      ),
    /Expanded/,
  );
});
