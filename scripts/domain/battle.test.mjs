import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import * as b from "../../packages/domain/src/battle.ts";
import * as e from "../../packages/domain/src/battle-editor.ts";
import * as c from "../../packages/domain/src/collection.ts";
import {
  longTermResourceSchema,
  mutationSchema,
} from "../../packages/domain/src/index.ts";

const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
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
const versions = { rulesetId: "r", dataVersion: "v", engineVersion: "e" };
const party = {
  schemaVersion: 1,
  revision: 0,
  id: id(50),
  kind: "party",
  name: "構築",
  ...versions,
  slots: [build.id, null, null, null, null, null],
};
const options = {
  id: id(100),
  startedAt: "2026-12-06T00:00:00.000Z",
  nextPokemonId: () => id(101),
};
const legal = () => ({ status: "legal", reasons: [] });
const prepared = () =>
  b.prepareBattle(party, [individual], versions, legal, options);
const opponent = () => b.setOpponent(prepared(), 0, build.speciesId, id(102));
const result = {
  outcome: "unknown",
  reason: "終了",
  tags: ["手動"],
  memo: "",
  finishedAt: "2026-12-06T00:01:00.000Z",
};
const rejectChanges = (value, patches, parse) => {
  for (const patch of patches)
    assert.throws(() => parse({ ...value, ...patch }), TypeError);
};

test("battle public contracts detach start copies, validate state and exclude temporary assumptions", () => {
  const battle = opponent();
  assert.deepEqual(longTermResourceSchema.parse(battle), battle);
  assert.equal(
    mutationSchema.parse({
      schemaVersion: 1,
      resourceId: battle.id,
      baseRevision: 0,
      mutationId: id(200),
      leaseToken: id(201),
      payload: battle,
    }).payload.kind,
    "battle",
  );
  assert.notEqual(battle.own[0].startBuild, build);
  assert.throws(() => b.prepareBattle(party, [], versions, legal, options));
  assert.throws(() =>
    b.prepareBattle(
      party,
      [individual],
      { ...versions, engineVersion: "other" },
      legal,
      options,
    ),
  );
  assert.throws(() =>
    b.prepareBattle(
      party,
      [individual],
      versions,
      () => ({ status: "unknown", reasons: [] }),
      options,
    ),
  );
  rejectChanges(
    battle,
    [
      { schemaVersion: 2 },
      { kind: "build" },
      { status: "bad" },
      { revision: -1 },
      { own: [] },
      { opponent: {} },
      { latest: null },
      { result },
      { observations: [] },
      { versions: { ...versions, metaVersion: "temporary" } },
      { own: [null, ...battle.own.slice(1)] },
    ],
    b.battleSchema.parse,
  );
  assert.throws(() => b.battleSchema.parse(null));
  for (const order of [-1, 0, 4, 1.5])
    assert.throws(() => b.parseSelection({ status: "selected", order }));
  assert.throws(() => b.parseSelection({ status: "unknown", order: 1 }));
  assert.throws(() =>
    b.setSelection(battle, "own", id(999), { status: "unknown", order: null }),
  );
  const selected = b.setSelection(battle, "own", id(101), {
    status: "selected",
    order: 1,
  });
  assert.equal(selected.opponent[0].selection.status, "unknown");
  const state = structuredClone(battle.latest);
  state.activeSlots.own = [id(101)];
  state.activeSlots.opponent = [id(102)];
  state.pokemon[0].maxHp = 200;
  state.pokemon[0].state.ranks.atk = -6;
  state.pokemon[0].state.ranks.spe = 6;
  state.pokemon[0].state.status = "brn";
  for (const hp of [
    { kind: "exact", value: 0 },
    { kind: "exact", value: 200 },
    { kind: "approximate", min: 0, max: 200 },
    { kind: "rounded-percent", value: 100 },
  ]) {
    state.pokemon[0].state.currentHp = { ...hp, full: null, fainted: null };
    assert.deepEqual(b.setLatestState(battle, state).latest, state);
  }
  state.pokemon[0].state.currentHp = {
    kind: "exact",
    value: 201,
    full: null,
    fainted: null,
  };
  assert.throws(() => b.setLatestState(battle, state));
  state.pokemon[0].state.currentHp.value = 0;
  const active = b.activateBattle(b.setLatestState(battle, state));
  assert.equal(active.status, "active");
  rejectChanges(
    state,
    [
      { pokemon: [] },
      { activeSlots: { own: [id(999)], opponent: [] } },
      {
        screens: {
          own: { reflect: "yes", lightScreen: null, auroraVeil: null },
          opponent: state.screens.opponent,
        },
      },
    ],
    (next) => b.setLatestState(battle, next),
  );
  const revealed = {
    ...battle.opponent[0].revealed,
    moves: build.moves,
    abilityId: build.abilityId,
    itemId: null,
  };
  assert.deepEqual(
    b.revealBattleInfo(battle, revealed).opponent[0].revealed,
    revealed,
  );
  assert.throws(() =>
    b.revealBattleInfo(battle, { ...revealed, pokemonId: id(999) }),
  );
  const assumptions = {
    attacker: build,
    defender: build,
    moveId: build.moves[0],
    critical: false,
  };
  const context = b.battleContext(battle, id(101), id(102), assumptions);
  assert.equal(context.attacker.id, id(101));
  assert.throws(() => b.battleContext(battle, id(999), id(102), assumptions));
  assert.throws(() => b.battleContext(battle, id(101), id(101), assumptions));
  assert.throws(() =>
    b.battleContext(battle, id(101), id(102), {
      ...assumptions,
      defender: { ...build, speciesId: "wrong" },
    }),
  );
  const replaced = b.setOpponent(active, 0, "other", id(103));
  assert.deepEqual(replaced.latest.activeSlots.opponent, []);
  assert.equal(b.setOpponent(replaced, 0, null, "unused").opponent[0], null);
  assert.throws(() => b.setOpponent(battle, 6, "other", id(103)));
  const finished = b.finishBattle(active, result);
  assert.equal(finished.latest, null);
  assert.deepEqual(finished.own, active.own);
  assert.throws(() => b.activateBattle(finished));
  rejectChanges(
    result,
    [
      { tags: [""] },
      { tags: ["a", "A"] },
      { memo: "x".repeat(2001) },
      { finishedAt: "2025-01-01T00:00:00.000Z" },
    ],
    (next) => b.finishBattle(battle, next),
  );
});

test("battle start check revalidates only own start builds against the pinned rule", () => {
  const battle = b.setSelection(opponent(), "own", id(101), {
    status: "selected",
    order: 1,
  });
  const before = structuredClone(battle);
  const calls = [];
  const reasons = ["Level", "Moves unavailable"];
  const result = b.checkBattleStart(battle, (rulesetId, builds) => {
    calls.push({ rulesetId, ids: builds.map((entry) => entry.id) });
    builds[0].level = 1;
    return { status: "illegal", reasons };
  });
  assert.deepEqual(calls, [{ rulesetId: versions.rulesetId, ids: [build.id] }]);
  assert.deepEqual(result, { status: "illegal", reasons });
  assert.deepEqual(battle, before);
  assert.throws(() => b.checkBattleStart(null, legal), TypeError);
});

test("durable battle editing preserves independent Undo, virtual state and terminal cleanup", () => {
  const battle = opponent();
  const editor = e.createBattleEditor(battle);
  assert.deepEqual(e.editBattle(editor, battle), editor);
  const selected = b.setSelection(battle, "own", id(101), {
    status: "selected",
    order: 1,
  });
  const edited = e.editBattle(editor, selected);
  const virtual = e.compareBattleState(edited, battle.latest);
  assert.notEqual(virtual.virtual, virtual.battle.latest);
  assert.deepEqual(e.moveBattleHistory(edited, "undo").battle, battle);
  assert.deepEqual(
    e.moveBattleHistory(e.moveBattleHistory(edited, "undo"), "redo").battle,
    selected,
  );
  assert.deepEqual(e.moveBattleHistory(editor, "undo"), editor);
  assert.equal(
    e.editBattle(virtual, b.setOpponent(selected, 0, null, "unused")).virtual,
    null,
  );
  assert.equal(e.compareBattleState(virtual, null).virtual, null);
  const ended = e.editBattle(edited, b.finishBattle(selected, result));
  assert.deepEqual(ended.undo, []);
  assert.deepEqual(ended.redo, []);
  assert.equal(ended.virtual, null);
  assert.throws(() =>
    e.editBattle(editor, { ...battle, startedAt: "2026-12-05T00:00:00.000Z" }),
  );
  assert.throws(() => e.editBattle(editor, { ...battle, revision: 1 }));
  assert.throws(() => e.moveBattleHistory(ended, "undo"));
  assert.throws(() => e.compareBattleState(ended, battle.latest));
  for (const input of [
    null,
    {},
    { ...editor, extra: true },
    { ...editor, undo: [ended.battle] },
    { ...ended, undo: [battle] },
    { ...editor, undo: Array(101).fill(battle) },
  ])
    assert.throws(() => e.parseBattleEditor(input));
});

test("battle sources use the existing collection capture and copying rules", () => {
  assert.equal(c.moveIndividual(individual, id(900)).boxId, id(900));
  assert.equal(c.duplicateIndividual(individual, id(901)).revision, 0);
  assert.throws(() => c.duplicateIndividual(individual, individual.id));
  assert.equal(c.reorderParty(party, 0, 5).slots[5], individual.id);
  assert.throws(() => c.reorderParty(party, 0, 6));
  assert.throws(() => c.resolveParty(party, [individual, individual]));
  assert.equal(
    c.duplicateParty(party, [individual], id(902), false, () => id(903)).party
      .slots[0],
    individual.id,
  );
  assert.equal(
    c.duplicateParty(party, [individual], id(902), true, () => id(903))
      .individuals[0].id,
    id(903),
  );
  assert.throws(() =>
    c.duplicateParty(party, [individual], party.id, true, () => id(903)),
  );
  assert.throws(() =>
    c.duplicateParty(party, [individual], individual.id, true, () => id(903)),
  );
  assert.throws(() =>
    c.duplicateParty(party, [individual], id(902), true, () => id(902)),
  );
});
