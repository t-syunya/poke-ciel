import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { test } from "node:test";

// Existing engine sources use bundler-style extensionless relative imports.
registerHooks({
  resolve(specifier, context, next) {
    if (specifier.startsWith(".") && !/\.[a-z]+$/i.test(specifier))
      return next(`${specifier}.ts`, context);
    return next(specifier, context);
  },
});
const { planBuilds, aggregateAttacks, typeCoverage } = await import(
  "../../packages/planning/src/index.ts"
);
const { createPlanningRunner } = await import(
  "../../packages/planning/src/client.ts"
);
const rawBuild = JSON.parse(
  readFileSync(
    new URL("../../tests/fixtures/domain/build-v1.json", import.meta.url),
  ),
);
const points = { hp: 0, atk: 0, def: 0, spa: 0, spd: 0, spe: 0 };
const master = {
  dataVersion: "fixed",
  species: [
    {
      id: "synthetic",
      baseStats: { hp: 80, atk: 80, def: 80, spa: 80, spd: 80, spe: 80 },
      types: ["normal"],
      abilities: ["pressure"],
      learnset: ["tackle", "seismictoss", "unknown", "splash"],
    },
  ],
  moves: [
    {
      id: "tackle",
      type: "normal",
      category: "physical",
      basePower: 40,
      accuracy: 100,
      critRatio: 1,
    },
    {
      id: "seismictoss",
      type: "fighting",
      category: "physical",
      basePower: 0,
      accuracy: 100,
      critRatio: 1,
    },
    { id: "unknown", type: "normal", category: "physical", basePower: 40 },
    { id: "splash", type: "normal", category: "status", basePower: 0 },
  ],
  types: [
    { id: "normal", effectiveness: { normal: 1, ghost: 0 } },
    { id: "fighting", effectiveness: { normal: 2, ghost: 0 } },
  ],
  rulesets: [
    {
      id: "test",
      verified: true,
      unsupported: [],
      species: ["synthetic"],
      items: ["choicescarf"],
      minLevel: 50,
      maxLevel: 50,
      maxMoves: 4,
      maxPoints: 66,
      bannedCombinations: [],
    },
  ],
};
const build = {
  ...rawBuild,
  natureId: "hardy",
  abilityId: "pressure",
  statPoints: points,
  moves: ["tackle", "seismictoss", "unknown"],
};
const state = {
  currentHp: null,
  ranks: { atk: 0, def: 0, spa: 0, spd: 0, spe: 0, accuracy: 0, evasion: 0 },
  status: "healthy",
  abilityId: "pressure",
  itemId: null,
};
const screens = { reflect: false, lightScreen: false, auroraVeil: false };
const side = { build, state, screens, moveId: "seismictoss" };
const context = {
  versions: {
    dataVersion: "fixed",
    rulesetId: "test",
    engineVersion: "m02-v2",
  },
  attacker: structuredClone(build),
  defender: structuredClone(build),
  attackerState: structuredClone(state),
  defenderState: structuredClone(state),
  attackerScreens: screens,
  defenderScreens: screens,
  moveId: "seismictoss",
  weather: "none",
  terrain: "none",
  critical: false,
};
const input = {
  context,
  allies: [structuredClone(side)],
  foes: [structuredClone(side)],
  axis: "hp",
  goal: "survive",
  probability: 1,
  hits: 4,
  allMoves: false,
  distribution: "conditional",
  tailwind: false,
  foeTailwind: false,
  trickRoom: false,
  selection: [0],
};

test("all 33 allocations retain other axes, show bulk, and obey the rule budget", async () => {
  const original = structuredClone(input);
  const report = await planBuilds(master, input);
  assert.equal(report.candidates.length, 33);
  assert.equal(report.candidates[0].stats.stats.hp, 155);
  assert.equal(report.candidates[32].stats.stats.hp, 187);
  assert.equal(report.candidates[32].bulk.physical, 18700);
  assert.equal(report.minimumPoints, null); // 4 x 50 > even 187 HP
  assert.deepEqual(input, original);
  const limited = structuredClone(input);
  limited.context.attacker.statPoints.atk = 32;
  limited.context.attacker.statPoints.def = 32;
  const constrained = await planBuilds(master, limited);
  assert.equal(constrained.candidates[2].stats.status, "success");
  assert.equal(constrained.candidates[3].stats.status, "unsupported");
  assert.equal(constrained.candidates[3].decision, "unknown");
});

test("exact survival boundary and multiple opponents produce the minimum legal allocation", async () => {
  const request = structuredClone(input);
  request.hits = 3;
  request.context.attacker.statPoints.hp = 0;
  const result = await planBuilds(master, request);
  assert.equal(result.minimumPoints, 0); // HP155 > 150
  const small = structuredClone(master);
  small.species[0].baseStats.hp = 75;
  const boundary = await planBuilds(small, request);
  assert.equal(boundary.candidates[0].decision, "not-met"); // HP150 == damage
  assert.equal(boundary.minimumPoints, 1);
  request.foes.push({ ...side, moveId: "unknown" });
  const unknown = await planBuilds(small, request);
  assert.equal(unknown.candidates[1].decision, "unknown");
  assert.equal(unknown.minimumPoints, null);
});

test("specified KO probability and full-HP recalculation use the damage support", async () => {
  const request = structuredClone(input);
  request.goal = "attack";
  request.hits = 4;
  request.probability = 1;
  const report = await planBuilds(master, request);
  assert.equal(report.minimumPoints, 0);
  assert.equal(report.candidates[0].targets[0].guaranteedKO, true);
  request.context.attackerState.currentHp = {
    kind: "exact",
    value: 155,
    full: true,
    fainted: false,
  };
  request.goal = "survive";
  request.hits = 3;
  const full = await planBuilds(master, request);
  assert.equal(full.candidates[32].targets[0].hp, 187);
  request.context.attackerState.currentHp = {
    kind: "exact",
    value: 100,
    full: false,
    fainted: false,
  };
  assert.equal(
    (await planBuilds(master, request)).candidates[32].targets[0].hp,
    100,
  );
});

test("speed ties, strict outspeed, modifiers, and Trick Room retain unknowns", async () => {
  const request = { ...structuredClone(input), axis: "spe" };
  const report = await planBuilds(master, request);
  assert.equal(report.candidates[0].relations[0], "tie");
  assert.equal(report.minimumSpeedPoints, 1);
  request.foeTailwind = true;
  assert.equal((await planBuilds(master, request)).minimumSpeedPoints, null);
  request.trickRoom = true;
  assert.equal((await planBuilds(master, request)).minimumSpeedPoints, 0);
  request.foes[0].state.abilityId = "unknown";
  assert.equal(
    (await planBuilds(master, request)).candidates[0].relations[0],
    "unknown",
  );
});

test("6x6 covers all attacking learnset moves and retains unsupported rows", async () => {
  const request = structuredClone(input);
  request.allies = Array.from({ length: 6 }, () => structuredClone(side));
  request.foes = Array.from({ length: 6 }, () => structuredClone(side));
  request.allMoves = true;
  request.selection = [0, 1, 2];
  const progress = [];
  const report = await planBuilds(master, request, (done, total) =>
    progress.push([done, total]),
  );
  assert.equal(report.matrix.length, 108);
  assert.equal(
    report.matrix.filter((r) => r.result.status === "unsupported").length,
    36,
  );
  // Three single fixed attacks, not four repetitions each.
  assert.equal(report.aggregate[0].min, 150);
  assert.equal(report.aggregate[0].ko, 0);
  assert.deepEqual(progress.at(-1), [39, 39]);
  assert.equal(report.selectedCoverage[1].weak, 3);
});

test("aggregate convolves distinct attack distributions on one target", () => {
  const metric = (outcomes) => ({
    status: "partial",
    min: 0,
    max: 10,
    hp: 15,
    ko: 0,
    guaranteedKO: false,
    guaranteedSurvival: true,
    outcomes,
    warnings: [],
  });
  const coin = metric([
    { damage: 0, probability: 0.5 },
    { damage: 10, probability: 0.5 },
  ]);
  assert.equal(aggregateAttacks([coin, coin]).ko, 0.25);
  assert.equal(
    aggregateAttacks([coin, { status: "unsupported", reason: "unknown" }])
      .status,
    "unsupported",
  );
  assert.equal(
    aggregateAttacks([coin, { ...coin, hp: 16 }]).status,
    "unsupported",
  );
  assert.equal(aggregateAttacks([]).status, "unsupported");
});

test("intermediate probability uses discrete rolls and unconditional critical rates", async () => {
  const request = structuredClone(input);
  request.context.moveId = "tackle";
  request.goal = "attack";
  request.hits = 1;
  request.probability = 0.4;
  request.foes[0].state.currentHp = {
    kind: "exact",
    value: 27,
    full: false,
    fainted: false,
  };
  const conditional = (await planBuilds(master, request)).candidates[0];
  assert.equal(conditional.targets[0].ko, 6 / 16);
  assert.equal(conditional.decision, "not-met");
  request.distribution = "unconditional";
  const unconditional = (await planBuilds(master, request)).candidates[0];
  const expected = 1 / 24 + (23 * 6) / (24 * 16);
  assert.ok(Math.abs(unconditional.targets[0].ko - expected) < 1e-12);
  assert.equal(unconditional.decision, "met");
});

test("invalid full HP flags and whole-learnset illegal builds are not repaired silently", async () => {
  const request = structuredClone(input);
  request.foes[0].state.currentHp = {
    kind: "exact",
    value: 100,
    full: true,
    fainted: false,
  };
  await assert.rejects(planBuilds(master, request));
  request.foes[0].state.currentHp = null;
  request.allMoves = true;
  request.allies[0].build.moves = ["notlearned"];
  const report = await planBuilds(master, request);
  assert.ok(report.matrix.every((row) => row.result.status === "unsupported"));
});

test("type coverage distinguishes immunity, resistance and unknown chart entries", () => {
  const data = structuredClone(master);
  data.species.push({ ...data.species[0], id: "ghost", types: ["ghost"] });
  const coverage = typeCoverage(data, [
    build,
    { ...build, speciesId: "ghost" },
    { ...build, speciesId: "missing" },
  ]);
  assert.deepEqual(coverage[0].factors, [1, 0, null]);
  assert.equal(coverage[0].immune, 1);
  assert.equal(coverage[0].unknown, 1);
  data.types.push({
    id: "water",
    effectiveness: { normal: 0.5, ghost: 1 },
  });
  assert.equal(typeCoverage(data, [build])[2].resist, 1);
  assert.deepEqual(
    typeCoverage(data, [{ ...build, speciesId: "ghost" }])[0].factors,
    [0],
  );
});

test("speed retains ranks, paralysis, items and detached progress snapshots", async () => {
  const request = structuredClone(input);
  request.axis = "spe";
  request.context.attackerState.ranks.spe = 1;
  request.context.attackerState.status = "par";
  request.context.attackerState.itemId = "choicescarf";
  const data = structuredClone(master);
  const report = await planBuilds(data, request, () => {
    request.context.attackerState.ranks.spe = 6;
    data.species[0].baseStats.spe = 255;
  });
  // 100 x rank1.5 x scarf1.5, half-down to225, paralysis floor112.
  assert.equal(report.candidates[0].speed.speed, 112);
  assert.equal(report.candidates[0].relations[0], "before");
  assert.equal(report.ranking[0].result.speed, 100);
});

test("invalid bounds, versions, unknown points and exhausted rules never fabricate results", async () => {
  for (const patch of [
    { hits: 0 },
    { hits: 5 },
    { probability: NaN },
    { probability: 1.1 },
    { axis: "invalid" },
    { allies: [] },
    { foes: Array(7).fill(side) },
    { selection: [0, 0] },
    { selection: [1] },
    { tailwind: null },
    { distribution: "invalid" },
  ]) {
    await assert.rejects(planBuilds(master, { ...input, ...patch }));
  }
  const old = structuredClone(input);
  old.context.versions.engineVersion = "m02-v1";
  await assert.rejects(planBuilds(master, old));
  const unknown = structuredClone(input);
  unknown.context.attacker.statPoints = null;
  assert.equal(
    (await planBuilds(master, unknown)).candidates[0].decision,
    "unknown",
  );
});

test("runner drops queued, cancelled and mismatched responses and terminates workers", () => {
  const workers = [];
  const published = [];
  const runner = createPlanningRunner(
    () => {
      const worker = {
        terminate() {
          this.closed = true;
        },
        postMessage(value) {
          this.sent = value;
        },
        onmessage: null,
        onerror: null,
      };
      workers.push(worker);
      return worker;
    },
    (value) => published.push(value),
  );
  runner.run(master, input);
  const first = workers[0];
  runner.run(master, input);
  first.onmessage({
    data: { requestId: first.sent.requestId, kind: "failed" },
  });
  assert.deepEqual(published, [null, null]);
  assert.equal(first.closed, true);
  const second = workers[1];
  second.onmessage({ data: { requestId: "wrong", kind: "failed" } });
  assert.equal(published.length, 2);
  second.onerror();
  assert.equal(published.at(-1).kind, "failed");
  assert.equal(second.closed, true);
  runner.run(master, input);
  runner.cancel();
  workers[2].onerror();
  assert.equal(published.at(-1), null);
});

test("runner publishes only its own progress and success, and reports creation/post failures", () => {
  const published = [];
  let sent;
  let closed = false;
  const worker = {
    onmessage: null,
    onerror: null,
    postMessage(value) {
      sent = value;
    },
    terminate() {
      closed = true;
    },
  };
  const runner = createPlanningRunner(
    () => worker,
    (value) => published.push(value),
  );
  runner.run(master, input);
  worker.onmessage({
    data: {
      requestId: sent.requestId,
      kind: "progress",
      completed: 1,
      total: 34,
    },
  });
  assert.equal(published.at(-1).kind, "progress");
  worker.onmessage({
    data: { requestId: sent.requestId, kind: "result", report: {} },
  });
  assert.equal(published.at(-1).kind, "result");
  assert.equal(closed, true);
  const failed = createPlanningRunner(
    () => {
      throw new Error("Worker unavailable");
    },
    (value) => published.push(value),
  );
  failed.run(master, input);
  assert.equal(published.at(-1).kind, "failed");
  worker.postMessage = () => {
    throw new Error("Clone failed");
  };
  runner.run(master, input);
  assert.equal(published.at(-1).kind, "failed");
});

test("attack allocations reject HP above the new maximum and inconsistent full flags", async () => {
  for (const moveId of ["tackle", "seismictoss"]) {
    for (const full of [false, null]) {
      const request = structuredClone(input);
      request.goal = "attack";
      request.probability = 0;
      request.context.moveId = moveId;
      request.context.attacker.statPoints.hp = 32;
      request.context.attackerState.currentHp = {
        kind: "exact",
        value: 175,
        full,
        fainted: false,
      };
      const report = await planBuilds(master, request);
      assert.equal(report.candidates[0].stats.stats.hp, 155);
      assert.equal(report.candidates[19].decision, "unknown");
      assert.equal(report.candidates[0].targets[0].status, "unsupported");
      assert.equal(
        report.candidates[20].decision,
        full === null ? "met" : "unknown",
      );
      assert.equal(report.candidates[21].decision, "met");
      assert.equal(report.candidates[32].decision, "met");
      assert.equal(report.minimumPoints, null);
    }
  }
});

test("a supported larger allocation does not establish a minimum past unknown smaller rows", async () => {
  const request = structuredClone(input);
  request.hits = 3;
  request.context.attacker.statPoints.hp = 32;
  request.context.attackerState.currentHp = {
    kind: "exact",
    value: 175,
    full: false,
    fainted: false,
  };
  const report = await planBuilds(master, request);
  assert.equal(report.candidates[0].decision, "unknown");
  assert.equal(report.candidates[32].decision, "met");
  assert.equal(report.minimumPoints, null);
});
