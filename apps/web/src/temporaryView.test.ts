import { expect, it } from "vitest";
import {
  showdownIdSchema,
  uuidSchema,
} from "../../../packages/domain/src/index";
import type { TemporaryEnvelope } from "../../../packages/domain/src/index.ts";
import type { TemporaryConflictComparison } from "../../../packages/sync/src/session.mjs";
import build from "../../../tests/fixtures/domain/build-v1.json";
import {
  newRevealedInfo,
  parseNewTemporaryPayload,
  parseObservationDraft,
  parseRevealedDraft,
  TemporaryView,
  type TemporaryViewState,
} from "./temporaryView";

const DAY = 86_400_000;
const id = uuidSchema.parse("11111111-1111-4111-8111-111111111111");

it("放置期限の直前・丁度・超過で対戦状態を更新し読取は保持する", async () => {
  const value = { ...envelope(), finishedAt: null };
  const deadline = value.lastAcceptedEditAt + 30 * DAY;
  for (const start of [deadline - 1, deadline, deadline + 1]) {
    let now = start;
    const reports: boolean[] = [];
    let state: TemporaryViewState = { status: "hidden", envelope: null };
    const view = new TemporaryView(
      async () => value,
      (next) => {
        state = next;
      },
      () => now,
      () => 0,
      () => {},
      (_id, active) => {
        reports.push(active);
      },
    );
    await view.open(id);
    expect(reports.at(-1)).toBe(start < deadline);
    now = deadline + 1;
    view.check();
    expect(reports.at(-1)).toBe(false);
    expect(state.status).toBe("ready");
  }
});

it("再送拒否後の定期照合は成功GETで警告を消さず明示確認で再表示する", async () => {
  let reads = 0;
  let state: TemporaryViewState = { status: "hidden", envelope: null };
  const view = new TemporaryView(
    async () => {
      reads++;
      return envelope();
    },
    (value) => {
      state = value;
    },
    () => 3000,
    () => 0,
  );
  await view.open(id);
  await view.write(
    id,
    async () => {
      throw new Error("409");
    },
    false,
  );
  for (let tick = 0; tick < 3; tick++) {
    await view.verify();
    view.check();
    expect(state).toEqual({ status: "unavailable", envelope: null });
  }
  expect(reads).toBe(1);
  await view.open(id);
  expect(state.status).toBe("ready");
  expect(reads).toBe(2);
});

it("比較からの書込拒否と通信失敗で表示と保存層の確認を失効する", async () => {
  for (const requireLive of [true, false]) {
    let revoked = 0;
    let writes = 0;
    let state: TemporaryViewState = { status: "hidden", envelope: null };
    const view = new TemporaryView(
      async () => envelope(),
      (value) => {
        state = value;
      },
      () => 3000,
      () => 0,
      () => {
        revoked++;
      },
    );
    await view.compare(id, async () => conflictComparison());
    expect(state.conflict).toBeDefined();
    expect(revoked).toBe(1);
    await view.write(
      requireLive ? "invalid" : id,
      async () => {
        // Adoption must retain its token until the operation has run.
        expect(revoked).toBe(1);
        writes++;
        throw new Error("unknown outcome");
      },
      requireLive,
    );
    expect(writes).toBe(requireLive ? 0 : 1);
    expect(revoked).toBe(2);
    expect(state).toEqual({ status: "unavailable", envelope: null });
    view.check();
    await view.verify();
    expect(state).toEqual({ status: "unavailable", envelope: null });
    await view.compare(id, async () => conflictComparison());
    expect(state.conflict).toBeDefined();
  }
});

it("再読込と比較の置換・検証失敗で保存層の古い確認を失効する", async () => {
  let revoked = 0;
  let state: TemporaryViewState = { status: "hidden", envelope: null };
  const view = new TemporaryView(
    async () => envelope(),
    (value) => {
      state = value;
    },
    () => 3000,
    () => 0,
    () => {
      revoked++;
    },
  );
  await view.compare(id, async () => {
    expect(revoked).toBe(1);
    return conflictComparison();
  });
  expect(state.status).toBe("ready");
  expect(revoked).toBe(1);
  await view.open(id);
  expect(revoked).toBe(2);
  expect(state.conflict).toBeUndefined();
  await view.compare(id, async () => {
    expect(revoked).toBe(3);
    const invalid = conflictComparison();
    invalid.baseline.ownerId = "other";
    return invalid;
  });
  expect(revoked).toBe(4);
  expect(state).toEqual({ status: "unavailable", envelope: null });
});

it("比較表示を閉じると保存層の確認を同期的に失効する", () => {
  let revoked = 0;
  const states: TemporaryViewState[] = [];
  const view = new TemporaryView(
    async () => {
      throw new Error("must not load");
    },
    (state) => states.push(state),
    undefined,
    undefined,
    () => {
      revoked++;
    },
  );
  view.hide();
  view.hide();
  expect(revoked).toBe(2);
  expect(states).toEqual([
    { status: "hidden", envelope: null },
    { status: "hidden", envelope: null },
  ]);
});

it("判明情報の下書きは共通契約で検査し原本を保持する", () => {
  const original = newRevealedInfo(id);
  for (const [status, itemId] of [
    ["unknown", { kind: "unknown" }],
    ["none", null],
    ["known", "leftovers"],
  ] as const) {
    const parsed = parseRevealedDraft(
      original,
      " protect\n tackle\t surf thunderbolt ",
      "intimidate",
      status,
      "leftovers",
    );
    expect(parsed).toMatchObject({
      moves: ["protect", "tackle", "surf", "thunderbolt"],
      abilityId: "intimidate",
      itemId,
    });
    parsed.moves.pop();
    expect(original).toEqual(newRevealedInfo(id));
  }
  expect(parseRevealedDraft(original, " \n ", "", "none", "")).toMatchObject({
    moves: [],
    abilityId: null,
    itemId: null,
  });
});

it("不正な下書きの修正で同じ判明情報を再検査できる", () => {
  const original = newRevealedInfo(id);
  for (const [moves, ability, status, item] of [
    ["INVALID!", "", "none", ""],
    ["protect", "INVALID!", "none", ""],
    ["protect", "", "known", ""],
    ["protect", "", "known", "INVALID!"],
    ["protect", "", "invalid", ""],
  ] as const) {
    expect(() =>
      parseRevealedDraft(original, moves, ability, status, item),
    ).toThrow();
    expect(original).toEqual(newRevealedInfo(id));
    expect(
      parseRevealedDraft(original, "protect", "", "unknown", "").moves,
    ).toEqual(["protect"]);
  }
});

it("新規判明情報は持ち物なしと未確認を区別し個体ごとに独立する", () => {
  const first = newRevealedInfo(id);
  const second = newRevealedInfo(id);
  expect(first).toEqual({
    schemaVersion: 1,
    revision: 0,
    pokemonId: id,
    moves: [],
    abilityId: null,
    itemId: { kind: "unknown" },
  });
  first.moves.push(showdownIdSchema.parse("tackle"));
  expect(second.moves).toEqual([]);
  expect(first.itemId).not.toBe(second.itemId);
});

it("新規判明情報の不正な個体IDは送信前に拒否する", () => {
  for (const invalid of ["", "invalid", ` ${id}`, `${id} `])
    expect(() => newRevealedInfo(invalid)).toThrow();
});

function observationEnvelope(): TemporaryEnvelope {
  const ranks = {
    atk: 0,
    def: 0,
    spa: 0,
    spd: 0,
    spe: 0,
    accuracy: null,
    evasion: null,
  };
  const state = {
    currentHp: null,
    ranks,
    status: "healthy",
    abilityId: null,
    itemId: null,
  };
  const screens = { reflect: null, lightScreen: null, auroraVeil: null };
  return {
    ...envelope(),
    finishedAt: null,
    payload: {
      schemaVersion: 1,
      revision: 0,
      id,
      battleId: id,
      targetPokemonId: id,
      eventId: id,
      type: "damage",
      payload: {
        before: { kind: "exact", value: 100, full: true, fainted: false },
        after: { kind: "exact", value: 50, full: false, fainted: false },
      },
      context: {
        versions: {
          rulesetId: "synthetic",
          dataVersion: "fixture-1",
          engineVersion: "fixture-1",
        },
        attacker: build,
        defender: build,
        attackerState: state,
        defenderState: state,
        moveId: "tackle",
        weather: null,
        terrain: null,
        attackerScreens: screens,
        defenderScreens: screens,
        critical: "unknown",
      },
      enabled: true,
      reliability: "unverified",
      expiresAt: new Date(37 * DAY).toISOString(),
    },
  } as TemporaryEnvelope;
}

it("新規観測は共通契約と対戦IDを検査し入力の期限と文脈を保持する", () => {
  const original = observationEnvelope().payload;
  const text = JSON.stringify(original);
  const parsed = parseNewTemporaryPayload(id, "observation", text);
  expect(parsed).toEqual(original);
  expect(parsed).not.toBe(original);
  expect(() =>
    parseNewTemporaryPayload(
      "22222222-2222-4222-8222-222222222222",
      "observation",
      text,
    ),
  ).toThrow();
  for (const invalid of [
    "",
    "{",
    "null",
    "{}",
    JSON.stringify(observationEnvelope()),
  ])
    expect(() =>
      parseNewTemporaryPayload(id, "observation", invalid),
    ).toThrow();
  expect(() =>
    parseNewTemporaryPayload("invalid", "observation", text),
  ).toThrow();
  expect(() => parseNewTemporaryPayload(id, "inference", text)).toThrow();
  expect(parseNewTemporaryPayload(id, "observation", text)).toEqual(original);
});

it("推定結果は新規保存と編集で探索・矛盾・版・期限を補完せず検査する", async () => {
  const original = {
    schemaVersion: 1,
    revision: 0,
    targetPokemonId: id,
    candidates: [{ build, weight: 0.5, listed: false }],
    weightMeaning: "approximate",
    contradictions: ["synthetic contradiction"],
    observationIds: [id],
    observationHash: "synthetic-hash",
    search: { explored: 1, unexplored: 2, cutoffReason: "budget" },
    versions: {
      rulesetId: "synthetic",
      dataVersion: "fixture-1",
      engineVersion: "fixture-1",
      inferenceVersion: "fixture-1",
      metaVersion: null,
    },
    calculatedAt: new Date(DAY).toISOString(),
    expiresAt: new Date(7 * DAY).toISOString(),
  };
  const text = JSON.stringify(original);
  expect(parseNewTemporaryPayload(id, "inference", text)).toEqual(original);
  const f = fixture(async () => ({
    ...envelope(),
    finishedAt: null,
    payload: parseNewTemporaryPayload(id, "inference", text),
  }));
  await f.view.open(id);
  let saves = 0;
  for (const changes of [
    { schemaVersion: 2 },
    { candidates: [{ build, weight: 1.1, listed: false }] },
    { search: { explored: -1, unexplored: 0, cutoffReason: null } },
    { expiresAt: "invalid" },
    { versions: { ...original.versions, inferenceVersion: undefined } },
  ]) {
    expect(() =>
      parseNewTemporaryPayload(
        id,
        "inference",
        JSON.stringify({ ...original, ...changes }),
      ),
    ).toThrow();
    expect(f.state().status).toBe("ready");
    expect(f.state().envelope?.payload).toEqual(original);
  }
  expect(() => parseNewTemporaryPayload(id, "observation", text)).toThrow();
  expect(parseNewTemporaryPayload(id, "inference", text)).toEqual(original);
  const draft = { ...structuredClone(original), observationHash: "edited" };
  const parsed = parseNewTemporaryPayload(
    id,
    "inference",
    JSON.stringify(draft),
  );
  let saved: unknown;
  await f.view.edit(id, parsed, async (input) => {
    saves++;
    saved = input;
    draft.search.explored = 100;
  });
  expect(saves).toBe(1);
  expect(saved).toEqual({ ...original, observationHash: "edited" });
  expect(f.state().status).toBe("ready");
});

it("観測下書きの文脈を表示破棄前に検査し、修正と入力固定ができる", () => {
  const original = observationEnvelope().payload;
  if (!original || !("eventId" in original)) throw new Error("fixture");
  const snapshot = structuredClone(original);
  const changes = {
    context: structuredClone(original.context),
    payload: structuredClone(original.payload),
    enabled: false,
    reliability: "verified" as const,
  };
  for (const invalid of [
    { moveId: "Bad Move" },
    { weather: "Bad Weather" },
    { terrain: "Bad Terrain" },
    { attackerState: { ...changes.context.attackerState, abilityId: "Bad!" } },
    { defenderState: { ...changes.context.defenderState, itemId: "" } },
  ]) {
    expect(() =>
      parseObservationDraft(original, {
        ...changes,
        context: { ...changes.context, ...invalid },
      }),
    ).toThrow();
    expect(original).toEqual(snapshot);
    expect(parseObservationDraft(original, changes)).toMatchObject({
      enabled: false,
      reliability: "verified",
      expiresAt: original.expiresAt,
    });
  }
  const parsed = parseObservationDraft(original, changes);
  changes.context.moveId = showdownIdSchema.parse("protect");
  changes.context.attacker.stats.hp = 999;
  expect(parsed.context.moveId).toBe("tackle");
  expect(parsed.context.attacker.stats.hp).toBe(
    snapshot.context.attacker.stats.hp,
  );
  expect(original).toEqual(snapshot);
});

it("観測編集は関連付けた推定を破棄し原本を変更しない", () => {
  const original = observationEnvelope().payload;
  if (!original || !("eventId" in original)) throw new Error("fixture");
  const savedInference = {
    source: JSON.stringify(original),
    revealedInfo: newRevealedInfo(original.targetPokemonId),
    result: {
      schemaVersion: 1 as const,
      revision: 0,
      targetPokemonId: original.targetPokemonId,
      candidates: [],
      weightMeaning: "approximate" as const,
      contradictions: [],
      observationIds: [original.id],
      observationHash: "synthetic",
      search: { explored: 0, unexplored: 0, cutoffReason: null },
      versions: {
        ...original.context.versions,
        inferenceVersion: "m07-v1",
        metaVersion: null,
      },
      calculatedAt: new Date(1000).toISOString(),
      expiresAt: original.expiresAt,
    },
  };
  const attached = { ...original, savedInference };
  const edited = parseObservationDraft(attached, {
    context: original.context,
    payload: original.payload,
    enabled: false,
    reliability: original.reliability,
  });
  expect(edited).toEqual({ ...original, enabled: false });
  expect(attached.savedInference).toEqual(savedInference);
});

it("行動順の下書きは編集・解除・再読込で観測の期限を維持する", () => {
  const original = observationEnvelope().payload;
  if (!original || !("eventId" in original)) throw new Error("fixture");
  const changes = {
    context: original.context,
    payload: original.payload,
    enabled: original.enabled,
    reliability: original.reliability,
    actionOrder: {
      order: "before",
      samePriority: null,
      trickRoom: false,
      attackerTailwind: true,
      defenderTailwind: null,
    },
  };
  const edited = parseObservationDraft(original, changes);
  expect(edited.actionOrder).toEqual(changes.actionOrder);
  expect(edited.expiresAt).toBe(original.expiresAt);
  expect(edited.eventId).toBe(original.eventId);
  expect(
    parseNewTemporaryPayload(
      original.battleId,
      "observation",
      JSON.stringify(edited),
    ),
  ).toEqual(edited);
  changes.actionOrder.order = "after";
  expect(edited.actionOrder?.order).toBe("before");
  expect(
    parseObservationDraft(edited, { ...changes, actionOrder: null })
      .actionOrder,
  ).toBeNull();
  expect(() =>
    parseObservationDraft(edited, {
      ...changes,
      actionOrder: { ...changes.actionOrder, samePriority: "unknown" },
    }),
  ).toThrow();
});

it("独立速度観測はHPなしで作成・編集し行動順を必須にする", () => {
  const original = observationEnvelope().payload;
  if (!original || !("eventId" in original)) throw new Error("fixture");
  const changes = {
    type: "speed" as const,
    payload: null,
    context: original.context,
    enabled: true,
    reliability: original.reliability,
    actionOrder: {
      order: "before",
      samePriority: null,
      trickRoom: false,
      attackerTailwind: null,
      defenderTailwind: false,
    },
  };
  const speed = parseObservationDraft(original, changes);
  expect(speed.type).toBe("speed");
  expect(speed.payload).toBeNull();
  expect(speed.eventId).toBe(original.eventId);
  expect(speed.expiresAt).toBe(original.expiresAt);
  expect(
    parseNewTemporaryPayload(
      original.battleId,
      "observation",
      JSON.stringify(speed),
    ),
  ).toEqual(speed);
  expect(() =>
    parseObservationDraft(speed, { ...changes, actionOrder: null }),
  ).toThrow();
  expect(() =>
    parseObservationDraft(speed, { ...changes, payload: original.payload }),
  ).toThrow();
  changes.actionOrder.order = "after";
  expect(speed.actionOrder?.order).toBe("before");
  const updated = parseObservationDraft(speed, changes);
  expect(updated.actionOrder?.order).toBe("after");
  expect(original.type).toBe("damage");
});

it("観測HP・採用・信頼度変更は文脈と期限を保持して入力を固定する", async () => {
  const value = observationEnvelope();
  const f = fixture(async () => value);
  await f.view.open(id);
  expect(f.state().status).toBe("ready");
  const hp = {
    before: { kind: "lower-bound", value: 100, full: null, fainted: false },
    after: { kind: "approximate", min: 20, max: 30, full: null, fainted: null },
  };
  const payload = {
    ...value.payload,
    payload: hp,
    enabled: false,
    reliability: "verified",
  };
  let saved: unknown;
  await f.view.edit(id, payload, async (input) => {
    saved = input;
    payload.enabled = true;
    payload.reliability = "unverified";
    hp.after.max = 200;
  });
  expect(saved).toEqual({
    ...value.payload,
    payload: {
      before: { kind: "lower-bound", value: 100, full: null, fainted: false },
      after: {
        kind: "approximate",
        min: 20,
        max: 30,
        full: null,
        fainted: null,
      },
    },
    enabled: false,
    reliability: "verified",
  });
});

it("観測文脈の編集は入力を固定し個体・版・期限を保持する", async () => {
  const value = observationEnvelope();
  if (!value.payload || !("eventId" in value.payload))
    throw new Error("fixture");
  const f = fixture(async () => value);
  await f.view.open(id);
  const context = {
    ...value.payload.context,
    moveId: "protect",
    weather: "sunnyday",
    terrain: null,
    critical: false,
    attackerState: {
      ...value.payload.context.attackerState,
      status: "brn",
      ranks: {
        ...value.payload.context.attackerState.ranks,
        atk: -6,
        accuracy: null,
      },
    },
    defenderState: {
      ...value.payload.context.defenderState,
      status: null,
      ranks: {
        ...value.payload.context.defenderState.ranks,
        def: 6,
        evasion: 0,
      },
    },
    attackerScreens: { reflect: true, lightScreen: false, auroraVeil: null },
    defenderScreens: { reflect: null, lightScreen: true, auroraVeil: false },
  };
  const expected = structuredClone({ ...value.payload, context });
  let saved: unknown;
  await f.view.edit(id, { ...value.payload, context }, async (input) => {
    saved = input;
    context.moveId = "tackle";
    context.attackerScreens.reflect = false;
    context.attackerState.ranks.atk = 0;
  });
  expect(saved).toEqual(expected);
});

it("観測の両側の特性と持ち物三状態は他の文脈を保持して固定する", async () => {
  for (const itemId of [null, { kind: "unknown" }, "leftovers"]) {
    const value = observationEnvelope();
    if (!value.payload || !("eventId" in value.payload))
      throw new Error("fixture");
    const f = fixture(async () => value);
    await f.view.open(id);
    const context = {
      ...value.payload.context,
      attackerState: {
        ...value.payload.context.attackerState,
        abilityId: "intimidate",
        itemId,
      },
      defenderState: {
        ...value.payload.context.defenderState,
        abilityId: null,
        itemId: "choicescarf" as string | null,
      },
    };
    const expected = structuredClone({ ...value.payload, context });
    let saved: unknown;
    await f.view.edit(id, { ...value.payload, context }, async (input) => {
      saved = input;
      context.attackerState.abilityId = "levitate";
      context.defenderState.itemId = null;
      if (itemId && typeof itemId === "object") itemId.kind = "changed";
    });
    expect(saved).toEqual(expected);
  }
});

it("両側の現在HPを固定し、個体と観測期限を保持する", async () => {
  const value = observationEnvelope();
  if (!value.payload || !("eventId" in value.payload))
    throw new Error("fixture");
  for (const currentHp of [
    null,
    { kind: "exact", value: 0, full: null, fainted: null },
    { kind: "rounded-percent", value: 100, full: true, fainted: false },
    { kind: "lower-bound", value: 1, full: null, fainted: false },
    { kind: "approximate", min: 10, max: 10, full: false, fainted: null },
  ]) {
    const f = fixture(async () => value);
    await f.view.open(id);
    const context = structuredClone(value.payload.context);
    const payload = {
      ...value.payload,
      context: {
        ...context,
        attackerState: { ...context.attackerState, currentHp },
        defenderState: { ...context.defenderState, currentHp },
      },
    };
    const expected = structuredClone(payload);
    let saved: unknown;
    await f.view.edit(id, payload, async (input) => {
      saved = input;
      if (currentHp && "value" in currentHp) currentHp.value = 999;
    });
    expect(saved).toEqual(expected);
  }
});

it("観測個体の種族とレベル境界を編集しID・能力値・状態・版・期限を保持する", async () => {
  const value = observationEnvelope();
  if (!value.payload || !("eventId" in value.payload))
    throw new Error("fixture");
  for (const level of [1, 100]) {
    const f = fixture(async () => value);
    await f.view.open(id);
    const context = structuredClone(value.payload.context);
    context.attacker.speciesId = showdownIdSchema.parse("pikachu");
    context.attacker.level = level;
    context.defender.speciesId = showdownIdSchema.parse("ditto");
    context.defender.level = 101 - level;
    const expected = structuredClone({ ...value.payload, context });
    let saved: unknown;
    await f.view.edit(id, { ...value.payload, context }, async (input) => {
      saved = input;
      context.attacker.level = 50;
      context.defender.stats.hp = 999;
    });
    expect(saved).toEqual(expected);
    expect(value.payload.context.attacker).toEqual(build);
    expect(value.payload.context.defender).toEqual(build);
  }
});

it("観測の能力値と配分は両側独立のsnapshotで保存し未確認と0を区別する", async () => {
  const value = observationEnvelope();
  if (!value.payload || !("eventId" in value.payload))
    throw new Error("fixture");
  for (const points of [
    null,
    { hp: 0, atk: 32, def: 0, spa: 32, spd: 0, spe: 32 },
  ]) {
    const f = fixture(async () => value);
    await f.view.open(id);
    const context = structuredClone(value.payload.context);
    context.attacker.stats = {
      hp: 1,
      atk: 0,
      def: 200,
      spa: 100,
      spd: 50,
      spe: 999,
    };
    context.defender.stats = {
      hp: 300,
      atk: 100,
      def: 0,
      spa: 50,
      spd: 200,
      spe: 1,
    };
    context.attacker.statPoints = points;
    context.defender.statPoints = {
      hp: 32,
      atk: 0,
      def: 32,
      spa: 0,
      spd: 32,
      spe: 0,
    };
    const expected = structuredClone({ ...value.payload, context });
    let saved: unknown;
    await f.view.edit(id, { ...value.payload, context }, async (input) => {
      saved = input;
      context.attacker.stats.hp = 999;
      context.defender.statPoints = null;
      if (points) points.atk = 1;
    });
    expect(saved).toEqual(expected);
    expect(value.payload.context.attacker).toEqual(build);
    expect(value.payload.context.defender).toEqual(build);
  }
});

it("不正な観測・別対戦・期限超過・未終了30日境界では観測を保存しない", async () => {
  const value = observationEnvelope();
  if (!value.payload || !("eventId" in value.payload))
    throw new Error("fixture");
  const context = value.payload.context;
  for (const change of [
    { reliability: "invalid" },
    { enabled: "true" },
    ...["", "Bad Move", "../tackle"].map((moveId) => ({
      context: { ...context, moveId },
    })),
    ...[
      ...(["attacker", "defender"] as const).flatMap((side) =>
        [
          ...[0, 101, -1, 0.5, Number.NaN, "50", undefined].map((level) => ({
            level,
          })),
          ...["", "Bad Species", "../pikachu"].map((speciesId) => ({
            speciesId,
          })),
          ...(["hp", "atk", "def", "spa", "spd", "spe"] as const).flatMap(
            (stat) => [
              ...[
                -1,
                0.5,
                Number.NaN,
                Number.MAX_SAFE_INTEGER + 1,
                "1",
                undefined,
              ].map((n) => ({
                stats: { ...context[side].stats, [stat]: n },
              })),
              ...[-1, 33, 0.5, Number.NaN, "0", undefined].map((n) => ({
                statPoints: {
                  hp: 0,
                  atk: 0,
                  def: 0,
                  spa: 0,
                  spd: 0,
                  spe: 0,
                  [stat]: n,
                },
              })),
            ],
          ),
        ].map((change) => ({ [side]: { ...context[side], ...change } })),
      ),
      ...[-7, 7, 0.5, "0", undefined].map((atk) => ({
        attackerState: {
          ...context.attackerState,
          ranks: { ...context.attackerState.ranks, atk },
        },
      })),
      ...(["attackerState", "defenderState"] as const).flatMap((side) =>
        [
          ...[
            { kind: "rounded-percent", value: 101, full: null, fainted: null },
            { kind: "exact", value: -1, full: null, fainted: null },
            { kind: "exact", value: 0.5, full: null, fainted: null },
            { kind: "approximate", min: 2, max: 1, full: null, fainted: null },
          ].map((currentHp) => ({ currentHp })),
          { abilityId: "Bad Ability" },
          { abilityId: "" },
          { itemId: "" },
          { itemId: "Bad Item" },
          { itemId: { kind: "none" } },
        ].map((change) => ({ [side]: { ...context[side], ...change } })),
      ),
      { defenderState: { ...context.defenderState, status: "invalid" } },
      { critical: null },
      { weather: "Bad Weather" },
      {
        defenderScreens: {
          reflect: "true",
          lightScreen: null,
          auroraVeil: null,
        },
      },
    ].map((change) => ({ context: { ...context, ...change } })),
    {
      payload: {
        before: {
          kind: "rounded-percent",
          value: 101,
          full: null,
          fainted: null,
        },
        after: { kind: "exact", value: 0, full: false, fainted: true },
      },
    },
    { battleId: "22222222-2222-4222-8222-222222222222" },
    { expiresAt: new Date(38 * DAY).toISOString() },
    {},
  ]) {
    const f = fixture(async () => value);
    await f.view.open(id);
    if (Object.keys(change).length === 0) f.clock(1000 + 30 * DAY);
    let saves = 0;
    await f.view.edit(id, { ...value.payload, ...change }, async () => {
      saves++;
    });
    expect(saves).toBe(0);
    expect(f.state()).toEqual(
      Object.keys(change).length === 0
        ? { status: "unavailable", envelope: null, draft: value }
        : { status: "ready", envelope: value },
    );
  }
});

it("技と持ち物の三状態を固定して保存し、不正な技や空の既知持ち物は送信しない", async () => {
  for (const itemId of [null, { kind: "unknown" }, "leftovers"]) {
    const f = fixture(async () => ({ ...envelope(), finishedAt: null }));
    await f.view.open(id);
    const payload = {
      ...envelope().payload,
      moves: ["protect", "tackle"],
      itemId,
    };
    let saved: unknown;
    await f.view.edit(id, payload, async (input) => {
      saved = input;
      payload.moves.push("surf");
      if (typeof itemId === "object" && itemId) itemId.kind = "changed";
    });
    expect(saved).toMatchObject({
      pokemonId: id,
      revision: 0,
      moves: ["protect", "tackle"],
      itemId:
        typeof itemId === "object" && itemId ? { kind: "unknown" } : itemId,
    });
  }
  for (const change of [{ moves: ["INVALID!"] }, { itemId: "" }]) {
    const f = fixture(async () => ({ ...envelope(), finishedAt: null }));
    await f.view.open(id);
    let saves = 0;
    await f.view.edit(id, { ...envelope().payload, ...change }, async () => {
      saves++;
    });
    expect(saves).toBe(0);
    expect(f.state().status).toBe("ready");
  }
});

it("編集中の定期照合は同じ権威だけを保持し変更・失敗で下書きと送信権限を分離する", async () => {
  let value = { ...envelope(), finishedAt: null };
  let fail = false;
  const f = fixture(async () => {
    if (fail) throw new Error("offline");
    return value;
  });
  await f.view.open(id);
  await f.view.verify();
  expect(f.state().status).toBe("ready");
  const original = value;
  value = { ...value, revision: 1 };
  await f.view.verify();
  expect(f.state()).toEqual({
    status: "unavailable",
    envelope: null,
    draft: original,
  });
  await f.view.open(id);
  fail = true;
  await f.view.verify();
  expect(f.state()).toEqual({
    status: "unavailable",
    envelope: null,
    draft: value,
  });
});

it("照合失敗で保持した下書きも単調時計の期限丁度で破棄する", async () => {
  for (const payloadExpiry of [false, true]) {
    const value = payloadExpiry ? observationEnvelope() : envelope();
    const deadline = payloadExpiry ? 4000 : 2000 + 7 * DAY;
    if (payloadExpiry && value.payload && "eventId" in value.payload)
      value.payload.expiresAt = new Date(deadline).toISOString();
    let fail = false;
    const f = fixture(async () => {
      if (fail) throw new Error("unavailable");
      return value;
    });
    await f.view.open(id);
    fail = true;
    await f.view.verify();
    expect(f.state().draft).toEqual(value);
    f.clock(deadline - 1, 10);
    f.view.check();
    expect(f.state().draft).toBeDefined();
    f.clock(3000, 11);
    f.view.check();
    expect(f.state()).toEqual({ status: "hidden", envelope: null });
  }
});

it("権限停止は期限内の下書きだけ保持し、期限後には移さない", async () => {
  const f = fixture();
  await f.view.open(id);
  f.view.suspend();
  expect(f.state().envelope).toBeNull();
  expect(f.state().draft).toEqual(envelope());
  f.view.hide();
  expect(f.state().draft).toBeUndefined();
  await f.view.open(id);
  f.clock(2000 + 7 * DAY);
  f.view.suspend();
  expect(f.state().draft).toBeUndefined();
});

it("閉じた後の照合応答は新しい画面へ作用しない", async () => {
  let resolve: (value: TemporaryEnvelope) => void = () => {};
  let delayed = false;
  const f = fixture(async () => {
    if (!delayed) return envelope();
    return new Promise<TemporaryEnvelope>((done) => {
      resolve = done;
    });
  });
  await f.view.open(id);
  delayed = true;
  const pending = f.view.verify();
  f.view.hide();
  delayed = false;
  await f.view.open(id);
  resolve({ ...envelope(), revision: 1 });
  await pending;
  expect(f.state().status).toBe("ready");
});

it("権限停止後の遅延照合は下書きを送信可能な表示へ戻さない", async () => {
  for (const rejected of [false, true]) {
    let delayed = false;
    let finish: () => void = () => {};
    const f = fixture(async () => {
      if (delayed) {
        await new Promise<void>((resolve) => {
          finish = resolve;
        });
        if (rejected) throw new Error("unavailable");
      }
      return envelope();
    });
    await f.view.open(id);
    delayed = true;
    const pending = f.view.verify();
    f.view.suspend();
    const suspended = structuredClone(f.state());
    finish();
    await pending;
    expect(f.state()).toEqual(suspended);
    expect(f.state().envelope).toBeNull();
    expect(f.state().draft).toEqual(envelope());
    let writes = 0;
    await f.view.write(id, async () => {
      writes++;
    });
    expect(writes).toBe(0);
  }
});

it("編集入力を固定し、保存後だけ権威を再読取する", async () => {
  const f = fixture(async () => ({ ...envelope(), finishedAt: null }));
  await f.view.open(id);
  const payload = { ...envelope().payload, abilityId: "intimidate" };
  let saved: unknown;
  let baseline: unknown;
  let done: () => void = () => {};
  const pending = f.view.edit(id, payload, async (input, expected) => {
    saved = input;
    baseline = expected;
    await new Promise<void>((resolve) => {
      done = resolve;
    });
  });
  payload.abilityId = "levitate";
  expect(saved).toMatchObject({ abilityId: "intimidate" });
  expect(baseline).toEqual({ ...envelope(), finishedAt: null });
  expect(f.state()).toEqual({
    status: "saving",
    envelope: { ...envelope(), finishedAt: null },
  });
  done();
  await pending;
  expect(f.state().status).toBe("ready");
});

it("編集の不正入力・終了済み・30日期限・別対戦を保存しない", async () => {
  let saves = 0;
  const save = async () => {
    saves++;
  };
  for (const payload of [
    null,
    {},
    { ...envelope().payload, abilityId: "INVALID!" },
  ]) {
    const f = fixture(async () => ({ ...envelope(), finishedAt: null }));
    await f.view.open(id);
    await f.view.edit(id, payload, save);
    expect(f.state().status).toBe("ready");
  }
  const finished = fixture();
  await finished.view.open(id);
  await finished.view.edit(id, envelope().payload, save);
  const expired = fixture(async () => ({ ...envelope(), finishedAt: null }));
  await expired.view.open(id);
  expired.clock(1000 + 30 * DAY);
  await expired.view.edit(id, envelope().payload, save);
  const other = fixture(async () => ({ ...envelope(), finishedAt: null }));
  await other.view.open(id);
  await other.view.edit(
    "22222222-2222-4222-8222-222222222222",
    envelope().payload,
    save,
  );
  expect(saves).toBe(0);
});

it("不正編集の修正後に保存でき、期限到達後は不正入力でも表示を保持しない", async () => {
  const value = { ...envelope(), finishedAt: null };
  const f = fixture(async () => value);
  await f.view.open(id);
  let saves = 0;
  const save = async () => {
    saves++;
  };
  await f.view.edit(id, {}, save);
  expect(f.state()).toEqual({ status: "ready", envelope: value });
  expect(saves).toBe(0);
  await f.view.edit(id, value.payload, save);
  expect(saves).toBe(1);
  expect(f.state().status).toBe("ready");
  f.clock(value.lastAcceptedEditAt + 37 * DAY);
  await f.view.edit(id, {}, save);
  expect(saves).toBe(1);
  expect(f.state()).toEqual({ status: "hidden", envelope: null });
});

it("編集失敗は旧表示を失効し、閉じた後の遅延成功で再表示しない", async () => {
  const f = fixture(async () => ({ ...envelope(), finishedAt: null }));
  await f.view.open(id);
  await f.view.edit(id, envelope().payload, async () => {
    throw new Error("lost");
  });
  expect(f.state()).toEqual({
    status: "unavailable",
    envelope: null,
    draft: { ...envelope(), finishedAt: null },
  });
  await f.view.verify();
  f.view.check();
  expect(f.state()).toMatchObject({
    status: "unavailable",
    envelope: null,
    draft: { ...envelope(), finishedAt: null },
  });
  await f.view.open(id);
  let done: () => void = () => {};
  const pending = f.view.edit(id, envelope().payload, async () => {
    await new Promise<void>((resolve) => {
      done = resolve;
    });
  });
  f.view.hide();
  done();
  await pending;
  expect(f.state()).toEqual({ status: "hidden", envelope: null });
});
function envelope(): TemporaryEnvelope {
  return {
    schemaVersion: 1,
    battleId: id,
    ownerId: "alice",
    revision: 0,
    lastAcceptedEditAt: 1000,
    finishedAt: 2000,
    deletedAt: null,
    payload: {
      schemaVersion: 1,
      revision: 0,
      pokemonId: id,
      moves: [],
      abilityId: null,
      itemId: null,
    },
  };
}
function fixture(load = async () => envelope()) {
  let wall = 3000;
  let elapsed = 0;
  let state: TemporaryViewState = { status: "hidden", envelope: null };
  const view = new TemporaryView(
    load,
    (value) => {
      state = value;
    },
    () => wall,
    () => elapsed,
  );
  return {
    view,
    state: () => state,
    clock: (w: number, e = elapsed) => {
      wall = w;
      elapsed = e;
    },
  };
}

function conflictComparison(): TemporaryConflictComparison {
  const baseline = { ...envelope(), finishedAt: null };
  return {
    token: "comparison-token",
    baseline,
    current: { ...baseline, revision: 1 },
    operation: "edit",
    payload: {
      ...newRevealedInfo(id),
      moves: [showdownIdSchema.parse("protect")],
    },
  };
}

it("新規作成の競合比較は端末保持期限の直前だけ表示し期限丁度で閉じる", async () => {
  for (const offset of [-1, 0, 1]) {
    const comparison = conflictComparison();
    comparison.operation = "create";
    const f = fixture();
    f.clock(1000 + 30 * DAY + offset);
    await f.view.compare(id, async () => comparison);
    if (offset < 0) {
      expect(f.state().conflict?.operation).toBe("create");
      f.clock(1000 + 30 * DAY);
      f.view.check();
      expect(f.state()).toEqual({ status: "hidden", envelope: null });
    } else {
      expect(f.state()).toEqual({ status: "unavailable", envelope: null });
    }
  }
});

it("競合比較は編集元・端末要求・最新版を分離し期限と権威変更で閉じる", async () => {
  for (const reason of ["expiry", "changed", "offline"] as const) {
    const comparison = conflictComparison();
    let current = comparison.current;
    const f = fixture(async () => {
      if (reason === "offline") throw new Error("offline");
      return current;
    });
    await f.view.compare(id, async () => comparison);
    expect(f.state().conflict?.operation).toBe("edit");
    const display = f.state().conflict;
    if (!display) throw new Error("missing comparison");
    // Changing caller/UI snapshots cannot change private authority or expiry.
    comparison.baseline.lastAcceptedEditAt = 9000;
    display.baseline.lastAcceptedEditAt = 9000;
    if (reason === "expiry") {
      f.clock(1000 + 37 * DAY);
      f.view.check();
    } else {
      current = { ...current, revision: 2 };
      await f.view.verify();
    }
    expect(f.state()).toEqual({ status: "hidden", envelope: null });
  }
});

it("競合比較の遅延応答・異なる所有者・対戦・期限切れを表示しない", async () => {
  for (const change of [
    (value: TemporaryConflictComparison) => {
      value.baseline.ownerId = "other";
    },
    (value: TemporaryConflictComparison) => {
      value.current.battleId = uuidSchema.parse(
        "22222222-2222-4222-8222-222222222222",
      );
    },
    (value: TemporaryConflictComparison) => {
      value.current.finishedAt = 2000;
    },
  ]) {
    const comparison = conflictComparison();
    change(comparison);
    const f = fixture();
    if (comparison.current.finishedAt !== null) f.clock(2000 + 7 * DAY);
    await f.view.compare(id, async () => comparison);
    expect(f.state()).toEqual({ status: "unavailable", envelope: null });
  }
  let finish: (value: TemporaryConflictComparison) => void = () => {};
  const f = fixture();
  const pending = f.view.compare(
    id,
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  f.view.hide();
  finish(conflictComparison());
  await pending;
  expect(f.state()).toEqual({ status: "hidden", envelope: null });
});

it("受理済み再送の競合比較は通常表示へ戻り、比較失敗は表示しない", async () => {
  const f = fixture();
  await f.view.compare(id, async () => null);
  expect(f.state().status).toBe("ready");
  await f.view.compare(id, async () => {
    throw new Error("unknown outcome");
  });
  expect(f.state()).toEqual({ status: "unavailable", envelope: null });
});

it("競合した端末payloadの独自期限でも比較表示を破棄する", async () => {
  const observation = observationEnvelope().payload;
  if (!observation || !("eventId" in observation))
    throw new Error("missing observation");
  const comparison = conflictComparison();
  comparison.payload = {
    ...observation,
    expiresAt: new Date(4000).toISOString(),
  };
  const f = fixture();
  await f.view.compare(id, async () => comparison);
  expect(f.state().conflict).toBeDefined();
  f.clock(3999);
  f.view.check();
  expect(f.state().status).toBe("ready");
  f.clock(4000);
  f.view.check();
  expect(f.state()).toEqual({ status: "hidden", envelope: null });
});

it("表示側の変更は編集元のrevisionと入れ子payloadを変更しない", async () => {
  const original = { ...envelope(), finishedAt: null };
  const f = fixture(async () => original);
  await f.view.open(id);
  const displayed = f.state().envelope;
  if (!displayed?.payload || !("moves" in displayed.payload))
    throw new Error("fixture");
  displayed.revision = 42;
  displayed.payload.moves.push(showdownIdSchema.parse("protect"));
  let baseline: unknown;
  await f.view.edit(id, newRevealedInfo(id), async (_payload, expected) => {
    baseline = expected;
  });
  expect(baseline).toEqual(original);
  expect(f.state().status).toBe("ready");
});

it("表示側で終了と期限を書き換えても書込許可や保持期限は変わらない", async () => {
  const f = fixture();
  await f.view.open(id);
  const displayed = f.state().envelope;
  if (!displayed) throw new Error("fixture");
  displayed.finishedAt = null;
  displayed.lastAcceptedEditAt = 3000;
  let writes = 0;
  await f.view.write(id, async () => {
    writes++;
  });
  expect(writes).toBe(0);
  await f.view.open(id);
  const next = f.state().envelope;
  if (!next) throw new Error("fixture");
  next.finishedAt = null;
  next.lastAcceptedEditAt = 3000;
  f.clock(2000 + 7 * DAY);
  f.view.check();
  expect(f.state()).toEqual({ status: "hidden", envelope: null });
});

it("表示済み情報を7日期限丁度で失効し時計後退でも延命しない", async () => {
  const f = fixture();
  await f.view.open(id);
  expect(f.state().status).toBe("ready");
  f.clock(2000 + 7 * DAY - 1);
  f.view.check();
  expect(f.state().status).toBe("ready");
  f.clock(1000, 1);
  f.view.check();
  expect(f.state()).toEqual({ status: "hidden", envelope: null });
  await f.view.open(id);
  expect(f.state().status).toBe("unavailable");
});

it("未終了の37日期限丁度、不正時計とmonotonic後退を拒否する", async () => {
  for (const invalid of [Number.NaN, -1, Number.POSITIVE_INFINITY]) {
    const f = fixture();
    await f.view.open(id);
    f.clock(invalid);
    f.view.check();
    expect(f.state().envelope).toBeNull();
  }
  const f = fixture(async () => ({ ...envelope(), finishedAt: null }));
  f.clock(1000 + 37 * DAY - 1, 10);
  await f.view.open(id);
  expect(f.state().status).toBe("ready");
  f.clock(1000 + 37 * DAY, 11);
  f.view.check();
  expect(f.state().envelope).toBeNull();
  const backwards = fixture();
  backwards.clock(3000, 10);
  await backwards.view.open(id);
  backwards.clock(3000, 9);
  backwards.view.check();
  expect(backwards.state().envelope).toBeNull();
});

it("通信失敗時に旧表示を除去しhide後の遅延応答を無視する", async () => {
  let resolve: (value: TemporaryEnvelope) => void = () => {};
  let fail = false;
  let delayed = false;
  const f = fixture(async () => {
    if (fail) throw new Error("offline");
    if (delayed)
      return new Promise<TemporaryEnvelope>((done) => {
        resolve = done;
      });
    return envelope();
  });
  await f.view.open(id);
  fail = true;
  await f.view.open(id);
  expect(f.state()).toEqual({ status: "unavailable", envelope: null });
  fail = false;
  delayed = true;
  const pending = f.view.open(id);
  expect(f.state().envelope).toBeNull();
  f.view.hide();
  resolve(envelope());
  await pending;
  expect(f.state()).toEqual({ status: "hidden", envelope: null });
});

it("新要求を古い応答で置換せず、応答待ちの期限経過も検査する", async () => {
  const pending: ((value: TemporaryEnvelope) => void)[] = [];
  const f = fixture(
    () => new Promise<TemporaryEnvelope>((resolve) => pending.push(resolve)),
  );
  const first = f.view.open(id);
  const second = f.view.open(id);
  pending[1]?.({ ...envelope(), revision: 1 });
  await second;
  pending[0]?.(envelope());
  await first;
  expect(f.state().envelope?.revision).toBe(1);
  const expired = f.view.open(id);
  f.clock(2000 + 7 * DAY);
  pending[2]?.(envelope());
  await expired;
  expect(f.state()).toEqual({ status: "unavailable", envelope: null });
});

it("閉じて再確認しても単調時計の期限をリセットしない", async () => {
  const f = fixture();
  await f.view.open(id);
  f.clock(2000 + 7 * DAY - 1, 10);
  f.view.check();
  expect(f.state().status).toBe("ready");
  f.view.hide();
  f.clock(3000, 11);
  await f.view.open(id);
  expect(f.state()).toEqual({ status: "unavailable", envelope: null });
});

it("初回sample前の経過を加算せず、端数を保持して期限丁度で隠す", async () => {
  const f = fixture();
  const deadline = 2000 + 7 * DAY;
  // A long-lived document must not expire a newly opened view early.
  const initialElapsed = deadline * 2;
  f.clock(deadline - 1, initialElapsed);
  await f.view.open(id);
  expect(f.state().status).toBe("ready");
  f.clock(3000, initialElapsed + 0.5);
  f.view.check();
  expect(f.state().status).toBe("ready");
  f.clock(3000, initialElapsed + 1);
  f.view.check();
  expect(f.state()).toEqual({ status: "hidden", envelope: null });
});

it("初回の不正な単調時計と累積時刻overflowで表示を拒否する", async () => {
  for (const elapsed of [-1, Number.NaN, Number.POSITIVE_INFINITY]) {
    let loads = 0;
    const f = fixture(async () => {
      loads++;
      return envelope();
    });
    f.clock(3000, elapsed);
    await f.view.open(id);
    expect(loads).toBe(0);
    expect(f.state()).toEqual({ status: "unavailable", envelope: null });
  }
  const f = fixture();
  await f.view.open(id);
  f.clock(3000, Number.MAX_SAFE_INTEGER);
  f.view.check();
  expect(f.state()).toEqual({ status: "hidden", envelope: null });
  await f.view.open(id);
  expect(f.state()).toEqual({ status: "unavailable", envelope: null });
});

it("墓標・別対戦・未知版・不正payloadを表示しない", async () => {
  for (const invalid of [
    { ...envelope(), deletedAt: 2000, payload: null },
    { ...envelope(), battleId: "22222222-2222-4222-8222-222222222222" },
    { ...envelope(), schemaVersion: 99 },
    { ...envelope(), payload: {} },
  ]) {
    const f = fixture(async () => invalid as TemporaryEnvelope);
    await f.view.open(id);
    expect(f.state()).toEqual({ status: "unavailable", envelope: null });
  }
});

it("終了処理中は情報を隠し、重複送信と定期再読取を止め成功後に権威を取得する", async () => {
  let reads = 0;
  let writes = 0;
  let done: () => void = () => {};
  const f = fixture(async () => {
    reads++;
    return { ...envelope(), finishedAt: null };
  });
  await f.view.open(id);
  const pending = f.view.write(id, async () => {
    writes++;
    await new Promise<void>((resolve) => {
      done = resolve;
    });
  });
  expect(f.state()).toEqual({ status: "saving", envelope: null });
  await f.view.open(id);
  await f.view.write(
    id,
    async () => {
      writes++;
    },
    false,
  );
  expect(reads).toBe(1);
  expect(writes).toBe(1);
  done();
  await pending;
  expect(reads).toBe(2);
  expect(f.state().status).toBe("ready");
});

it("未確認・終了済み・期限丁度では終了を送信しない", async () => {
  let writes = 0;
  const action = async () => {
    writes++;
  };
  const hidden = fixture();
  await hidden.view.write(id, action);
  const finished = fixture();
  await finished.view.open(id);
  await finished.view.write(id, action);
  const expired = fixture(async () => ({ ...envelope(), finishedAt: null }));
  await expired.view.open(id);
  expired.clock(1000 + 37 * DAY);
  await expired.view.write(id, action);
  expect(writes).toBe(0);
  expect(expired.state().envelope).toBeNull();
});

it("未終了30日丁度から新規終了を拒否し、保存済み要求の再送は区別する", async () => {
  for (const offset of [-1, 0, 1]) {
    const f = fixture(async () => ({ ...envelope(), finishedAt: null }));
    f.clock(1000 + 30 * DAY + offset);
    await f.view.open(id);
    // Retained for reading until day 37, but new writes stop at day 30.
    expect(f.state().status).toBe("ready");
    let writes = 0;
    await f.view.write(id, async () => {
      writes++;
    });
    expect(writes).toBe(offset < 0 ? 1 : 0);
    if (offset >= 0) {
      expect(f.state()).toEqual({ status: "unavailable", envelope: null });
      await f.view.write(
        id,
        async () => {
          writes++;
        },
        false,
      );
      expect(writes).toBe(1);
      expect(f.state().status).toBe("ready");
    }
  }
});

it("応答消失は非表示とし、保存済み要求の再送後だけ再確認する", async () => {
  const f = fixture(async () => ({ ...envelope(), finishedAt: null }));
  await f.view.open(id);
  await f.view.write(id, async () => {
    throw new Error("response lost");
  });
  expect(f.state()).toEqual({ status: "unavailable", envelope: null });
  let retries = 0;
  await f.view.write(
    id,
    async () => {
      retries++;
    },
    false,
  );
  expect(retries).toBe(1);
  expect(f.state().status).toBe("ready");
  await f.view.write(
    "invalid",
    async () => {
      retries++;
    },
    false,
  );
  expect(retries).toBe(1);
});

it("終了待機中に閉じた画面を成功・失敗の遅延応答で再表示しない", async () => {
  for (const fail of [false, true]) {
    let done: () => void = () => {};
    const f = fixture(async () => ({ ...envelope(), finishedAt: null }));
    await f.view.open(id);
    const pending = f.view.write(id, async () => {
      await new Promise<void>((resolve) => {
        done = resolve;
      });
      if (fail) throw new Error("offline");
    });
    f.view.hide();
    done();
    await pending;
    expect(f.state()).toEqual({ status: "hidden", envelope: null });
  }
});

it("outbox永続化前の失敗だけ下書きを残し、権威を失効する", async () => {
  for (const persisted of [false, true]) {
    const value = { ...envelope(), finishedAt: null };
    const f = fixture(async () => value);
    await f.view.open(id);
    await f.view.edit(
      id,
      value.payload,
      async (_input, _expected, onPersisted) => {
        if (persisted) onPersisted();
        throw new Error(persisted ? "network" : "storage");
      },
    );
    expect(f.state().envelope).toBeNull();
    expect(f.state().draft).toEqual(persisted ? undefined : value);
    let writes = 0;
    await f.view.edit(id, value.payload, async () => {
      writes++;
    });
    expect(writes).toBe(0);
    await f.view.open(id);
    expect(f.state()).toEqual({ status: "ready", envelope: value });
  }
});
