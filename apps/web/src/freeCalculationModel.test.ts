import { describe, expect, it, vi } from "vitest";
import { calculateDamage } from "../../../packages/battle-engine/src/calculation";
import type { DamageMaster } from "../../../packages/battle-engine/src/damage";
import {
  calculateMoveDistribution,
  ordinaryMoveRates,
} from "../../../packages/battle-engine/src/move-distribution";
import { createWorkerBatch } from "../../../packages/battle-engine/src/worker-batch";
import { createCalculationClient } from "../../../packages/battle-engine/src/worker-client";
import { withWorkerKO } from "../../../packages/battle-engine/src/worker-ko";
import { createCalculationHandler } from "../../../packages/battle-engine/src/worker-runtime";
import {
  type Build,
  buildSchema,
  type CalculationResult,
  workerRequestSchema,
} from "../../../packages/domain/src/index";
import rawBuild from "../../../tests/fixtures/domain/build-v1.json";
import {
  calculationContext,
  calculationSide,
  createFreeCalculationRunner,
  type FreeDraft,
  importCalculationIndividual,
  refreshCalculationHp,
  restoreCalculationDraft,
  summarizeCalculation as summarizeDisplay,
  swapCalculation,
} from "./freeCalculationModel";

function required<T>(value: T | undefined | null): T {
  if (value == null) throw new Error("Missing fixture value");
  return value;
}

const master: DamageMaster = {
  dataVersion: "synthetic",
  species: [
    {
      id: "fixture",
      baseStats: { hp: 80, atk: 80, def: 80, spa: 80, spd: 80, spe: 80 },
      abilities: ["pressure"],
      learnset: ["tackle", "bodyslam"],
      types: ["normal"],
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
  ],
  types: [{ id: "normal", effectiveness: { normal: 1 } }],
  rulesets: [
    {
      id: "synthetic",
      verified: true,
      unsupported: [],
      species: ["fixture"],
      items: [],
      minLevel: 50,
      maxLevel: 50,
      maxMoves: 4,
      maxPoints: 66,
      bannedCombinations: [],
    },
  ],
};
function draft(): FreeDraft {
  const build = buildSchema.parse({
    ...rawBuild,
    speciesId: "fixture",
    moves: ["tackle"],
    level: 50,
    natureId: "hardy",
    abilityId: "pressure",
    itemId: null,
    statPoints: { hp: 0, atk: 0, def: 0, spa: 0, spd: 0, spe: 0 },
  });
  return {
    versions: {
      rulesetId: "synthetic",
      dataVersion: "synthetic",
      engineVersion: "m02-v2",
    },
    attacker: calculationSide(build),
    defender: calculationSide(build),
    weather: "none",
    terrain: "none",
  };
}
const calculate = (value: FreeDraft) =>
  calculateDamage(master, value.versions, calculationContext(value, false));

describe("自由計算の仮想下書き", () => {
  it.each([
    "attacker",
    "defender",
  ] as const)("%sの最大HP超過はWorker送信前に拒否する", async (side) => {
    const value = draft();
    value[side].state.currentHp = {
      kind: "exact",
      value: 9999,
      full: false,
      fainted: false,
    };
    const launch = vi.fn();
    const publish = vi.fn();
    await createFreeCalculationRunner(launch, publish, master).run(value);
    expect(launch).not.toHaveBeenCalled();
    expect(publish).toHaveBeenLastCalledWith(null, true);
    value[side].state.currentHp.value = 155;
    expect(() => calculationContext(value, false, master)).not.toThrow();
  });
  it("明示HPの満タン判定は配分変更・復帰・計算不能を反映し空欄を保つ", () => {
    const side = draft().attacker;
    expect(refreshCalculationHp(master, "synthetic", side)).toBe(side);
    side.state.currentHp = {
      kind: "exact",
      value: 155,
      full: true,
      fainted: false,
    };
    const changed = refreshCalculationHp(master, "synthetic", {
      ...side,
      build: {
        ...side.build,
        statPoints: { ...required(side.build.statPoints), hp: 1 },
      },
    });
    expect(changed.state.currentHp).toEqual({
      kind: "exact",
      value: 155,
      full: false,
      fainted: false,
    });
    expect(side.state.currentHp.full).toBe(true);
    expect(
      refreshCalculationHp(master, "synthetic", {
        ...changed,
        build: side.build,
      }).state.currentHp?.full,
    ).toBe(true);
    expect(
      refreshCalculationHp(master, "unknown", side).state.currentHp?.full,
    ).toBeNull();
    expect(
      refreshCalculationHp(master, "synthetic", {
        ...side,
        state: {
          ...side.state,
          currentHp: { kind: "exact", value: 0, full: true, fainted: true },
        },
      }).state.currentHp,
    ).toEqual({ kind: "exact", value: 0, full: false, fainted: true });
  });

  it("HP空欄は選択したルールの満タン実数値として計算し、下書きは空欄を保つ", () => {
    const value = draft();
    const context = calculationContext(value, false, master);
    expect(context.attackerState.currentHp).toEqual({
      kind: "exact",
      value: 155,
      full: true,
      fainted: false,
    });
    expect(context.defenderState.currentHp).toEqual({
      kind: "exact",
      value: 155,
      full: true,
      fainted: false,
    });
    expect(value.attacker.state.currentHp).toBeNull();
    const eruptionMaster = structuredClone(master);
    eruptionMaster.moves.push({
      id: "eruption",
      type: "fire",
      category: "special",
      basePower: 150,
    });
    eruptionMaster.types.push({ id: "fire", effectiveness: { normal: 1 } });
    required(eruptionMaster.species[0]).learnset.push("eruption");
    value.attacker.build.moves = ["eruption"] as Build["moves"];
    value.attacker.moveId = "eruption";
    const full = calculateDamage(
      eruptionMaster,
      value.versions,
      calculationContext(value, false, eruptionMaster),
    );
    expect(full.status).toBe("partial");
    value.attacker.state.currentHp = context.attackerState.currentHp;
    expect(
      calculateDamage(
        eruptionMaster,
        value.versions,
        calculationContext(value, false, eruptionMaster),
      ),
    ).toEqual(full);
    value.attacker.state.currentHp = {
      kind: "exact",
      value: 0,
      full: false,
      fainted: true,
    };
    expect(
      calculationContext(value, false, master).attackerState.currentHp,
    ).toEqual(value.attacker.state.currentHp);
    value.versions.rulesetId = "unknown";
    expect(
      calculationContext(value, false, master).defenderState.currentHp,
    ).toBeNull();
  });
  it("保存用Contextから攻守両側の全入力を独立して復元する", () => {
    const original = swapCalculation(draft());
    original.attacker.state.ranks.atk = 6;
    original.defender.state.status = "brn";
    original.defender.screens.reflect = true;
    original.defender.moveId = "bodyslam";
    original.weather = "rain";
    const saved = {
      context: calculationContext(original, false),
      defenderMoveId: original.defender.moveId,
    };
    const restored = restoreCalculationDraft(saved);
    expect(restored).toEqual(original);
    restored.defender.build.moves.length = 0;
    restored.attacker.state.ranks.atk = -6;
    expect(saved.context.defender.moves).toEqual(["tackle"]);
    expect(original.attacker.state.ranks.atk).toBe(6);
  });
  it("登録個体は指定側だけへ独立コピーし、状態を初期化して原本を維持する", () => {
    const value = draft();
    const build = structuredClone(value.attacker.build);
    const individual = {
      schemaVersion: 1,
      revision: build.revision,
      id: build.id,
      kind: "individual",
      build,
      memo: "原本",
      boxId: null,
    };
    const original = structuredClone(individual);
    for (const side of ["attacker", "defender"] as const) {
      const loaded = importCalculationIndividual(value, side, individual);
      expect(loaded[side]).toEqual(calculationSide(build));
      expect(loaded[side].build).not.toBe(build);
      expect(loaded.versions).toEqual(value.versions);
      const other = side === "attacker" ? "defender" : "attacker";
      expect(loaded[other]).toEqual(value[other]);
      loaded[side].build.level = 51;
      loaded[other].build.moves.length = 0;
      expect(individual).toEqual(original);
      expect(value[other].build.moves.length).toBeGreaterThan(0);
    }
    expect(() =>
      importCalculationIndividual(value, "attacker", {
        ...individual,
        kind: "box",
      }),
    ).toThrow();
    expect(() =>
      importCalculationIndividual(value, "attacker", {
        ...individual,
        revision: build.revision + 1,
      }),
    ).toThrow();
  });
  it("登録個体と両側の配分・技を深く分離し、交換を往復して全入力を保持する", () => {
    const value = draft();
    const original = structuredClone(value);
    value.attacker.state.ranks.atk = 6;
    value.attacker.state.currentHp = {
      kind: "exact",
      value: 0,
      full: false,
      fainted: true,
    };
    value.defender.state.status = "brn";
    value.defender.screens.reflect = true;
    value.defender.moveId = "bodyslam";
    value.weather = "sun";
    value.terrain = "grassyterrain";
    const swapped = swapCalculation(value);
    expect(swapped.defender).toEqual(value.attacker);
    expect(swapped.attacker).toEqual(value.defender);
    expect(swapCalculation(swapped)).toEqual(value);
    required(swapped.attacker.build.statPoints).atk = 32;
    expect(required(value.defender.build.statPoints).atk).toBe(0);
    value.attacker.build.moves.push(
      buildSchema.parse({ ...rawBuild, moves: ["bodyslam"] })
        .moves[0] as Build["moves"][number],
    );
    expect(original.attacker.build.moves).toEqual(["tackle"]);
    expect(value.defender.build.moves).toEqual(["tackle"]);
  });

  it("ランク±6を受理し、範囲外・不正HPをWorkerへ送らない", () => {
    const value = draft();
    value.attacker.state.ranks.atk = -6;
    value.defender.state.ranks.def = 6;
    expect(calculationContext(value, false).attackerState.ranks.atk).toBe(-6);
    value.attacker.state.ranks.atk = 7;
    expect(() => calculationContext(value, false)).toThrow();
    value.attacker.state.ranks.atk = 0;
    value.defender.state.currentHp = {
      kind: "exact",
      value: -1,
      full: false,
      fainted: false,
    };
    expect(() => calculationContext(value, false)).toThrow();
  });

  it("M02実装と接続し、満タン・HP0・過大HP・未知版・未知条件を区別する", () => {
    const value = draft();
    const result = calculate(value);
    expect(result.status).toBe("partial");
    const summary = required(summarizeCalculation(master, value, result));
    expect(summary.maxHp).toBe(155);
    expect(summary.remainingHp).toBe(155);
    expect(summary.max).toBeGreaterThanOrEqual(summary.min);
    expect(summary.ko).toHaveLength(4);
    value.defender.state.currentHp = {
      kind: "exact",
      value: 0,
      full: false,
      fainted: true,
    };
    expect(
      summarizeCalculation(master, value, result)?.ko[0]?.probability,
    ).toBe(1);
    value.defender.state.currentHp.value = 156;
    expect(summarizeCalculation(master, value, result)).toBeNull();
    expect(
      summarizeCalculation(master, draft(), {
        ...result,
        versions: { ...value.versions, dataVersion: "unknown" },
      }),
    ).toBeNull();
    const unknown = draft();
    unknown.terrain = "grassyterrain";
    const unsupported = calculate(unknown);
    expect(unsupported.status).toBe("unsupported");
    expect(summarizeCalculation(master, unknown, unsupported)).toBeNull();
  });

  it("4回を超える確定数、ミス、無効化、HP0を確率の丸めに頼らず区別する", () => {
    const value = draft();
    const result = calculate(value);
    if (result.status === "unsupported") throw new Error(result.reason);
    const summarize = (outcomes: { damage: number; probability: number }[]) =>
      required(
        summarizeCalculation(master, value, {
          ...result,
          distribution: { condition: "unconditional", outcomes },
        }),
      );
    expect(summarize([{ damage: 10, probability: 1 }])).toMatchObject({
      possibleHits: 16,
      guaranteedHits: 16,
    });
    expect(
      summarize([
        { damage: 10, probability: 0.9999999999999999 },
        { damage: 0, probability: 0.0000000000000001 },
      ]),
    ).toMatchObject({ possibleHits: 16, guaranteedHits: null });
    expect(summarize([{ damage: 0, probability: 1 }])).toMatchObject({
      possibleHits: null,
      guaranteedHits: null,
    });
    value.defender.state.currentHp = {
      kind: "exact",
      value: 0,
      full: false,
      fainted: true,
    };
    expect(summarize([{ damage: 0, probability: 1 }])).toMatchObject({
      possibleHits: 0,
      guaranteedHits: 0,
    });
  });

  it("表示する最終命中率とWorkerの無条件分布が同じランク補正・丸めを使う", () => {
    const value = draft();
    const data = structuredClone(master);
    const move = required(data.moves[0]);
    move.accuracy = 95;
    value.attacker.state.ranks.accuracy = -1;
    const context = calculationContext(value, false);
    const rates = required(ordinaryMoveRates(data, context));
    expect(rates).toEqual({ hitProbability: 0.71, criticalGivenHit: 1 / 24 });
    const result = calculateMoveDistribution(data, value.versions, context);
    if (result.status === "unsupported") throw new Error(result.reason);
    expect(
      result.distribution.outcomes.find((row) => row.damage === 0)?.probability,
    ).toBeCloseTo(0.29);
    context.attackerState.ranks.accuracy = 6;
    context.defenderState.ranks.evasion = -6;
    expect(ordinaryMoveRates(data, context)?.hitProbability).toBe(1);
    context.attackerState.ranks.accuracy = -6;
    context.defenderState.ranks.evasion = 6;
    expect(ordinaryMoveRates(data, context)?.hitProbability).toBe(0.31);
    context.attackerState.ranks.accuracy = null;
    expect(ordinaryMoveRates(data, context)).toBeNull();
    move.accuracy = true;
    move.willCrit = false;
    expect(ordinaryMoveRates(data, context)).toEqual({
      hitProbability: 1,
      criticalGivenHit: 0,
    });
    move.willCrit = true;
    expect(ordinaryMoveRates(data, context)?.criticalGivenHit).toBe(1);
    delete move.critRatio;
    expect(ordinaryMoveRates(data, context)).toBeNull();
  });
});

describe("自由計算のWorker寿命", () => {
  it("3要求を版固定・別IDで送り、再編集後の旧応答とunmount後応答を破棄する", async () => {
    const tasks: {
      resolve: (value: {
        status: string;
        results: CalculationResult[];
      }) => void;
      dispose: ReturnType<typeof vi.fn>;
      requests: unknown[];
    }[] = [];
    const publish = vi.fn();
    const runner = createFreeCalculationRunner(() => {
      const task = {
        resolve: (_value: {
          status: string;
          results: CalculationResult[];
        }) => {},
        dispose: vi.fn(),
        requests: [] as unknown[],
      };
      tasks.push(task);
      return {
        dispose: task.dispose,
        run: (requests) => {
          task.requests = requests;
          return new Promise((resolve) => {
            task.resolve = resolve;
          });
        },
      };
    }, publish);
    const old = runner.run(draft());
    const latest = runner.run({ ...draft(), weather: "rain" });
    expect(tasks[0]?.dispose).toHaveBeenCalledOnce();
    const requests = required(tasks[1]).requests.map((value) =>
      workerRequestSchema.parse(value),
    );
    expect(new Set(requests.map((request) => request.requestId)).size).toBe(3);
    expect(
      requests.map((request) =>
        request.kind === "calculate" ? request.payload.critical : null,
      ),
    ).toEqual([false, true, false]);
    const results = [
      calculate(draft()),
      calculate(draft()),
      calculate(draft()),
    ];
    required(tasks[0]).resolve({ status: "completed", results });
    await old;
    expect(publish).toHaveBeenCalledTimes(2);
    required(tasks[1]).resolve({ status: "completed", results });
    await latest;
    expect(publish).toHaveBeenLastCalledWith(results, false);
    expect(required(tasks[1]).dispose).toHaveBeenCalledOnce();
    const unmounted = runner.run(draft());
    runner.cancel();
    required(tasks[2]).resolve({ status: "completed", results });
    await unmounted;
    expect(publish).toHaveBeenLastCalledWith(null, false);
  });

  it("当時エンジンm02-v1は条件分布だけを送り、無条件分布を未対応と明示する", async () => {
    const publish = vi.fn();
    let requests: unknown[] = [];
    let finish!: (value: {
      status: string;
      results: CalculationResult[];
    }) => void;
    const runner = createFreeCalculationRunner(
      () => ({
        dispose: vi.fn(),
        run: (sent) => {
          requests = sent;
          return new Promise((resolve) => {
            finish = resolve;
          });
        },
      }),
      publish,
    );
    const value = draft();
    value.versions = { ...value.versions, engineVersion: "m02-v1" };
    const running = runner.run(value);
    expect(requests).toHaveLength(2);
    expect(
      requests.map((request) => {
        const parsed = workerRequestSchema.parse(request);
        return parsed.kind === "calculate" ? parsed.payload.critical : null;
      }),
    ).toEqual([false, true]);
    const results = [calculate(value), calculate(value)];
    finish({ status: "completed", results });
    await running;
    expect(publish).toHaveBeenLastCalledWith(
      [
        ...results,
        {
          status: "unsupported",
          versions: value.versions,
          reason: "エンジン m02-v1 では無条件分布は未対応です",
        },
      ],
      false,
    );
  });

  it("起動失敗、入力エラー、失敗・不完全応答で数値を公開しない", async () => {
    const publish = vi.fn();
    const launch = vi.fn(() => {
      throw new Error("Worker crashed");
    });
    const runner = createFreeCalculationRunner(launch, publish);
    await runner.run(draft());
    expect(publish).toHaveBeenLastCalledWith(null, true);
    launch.mockClear();
    const invalid = draft();
    invalid.attacker.state.ranks.atk = 7;
    await runner.run(invalid);
    expect(launch).not.toHaveBeenCalled();
    for (const status of ["failed", "completed"]) {
      const dispose = vi.fn();
      const incomplete = createFreeCalculationRunner(
        () => ({ dispose, run: async () => ({ status, results: [] }) }),
        publish,
      );
      await incomplete.run(draft());
      expect(dispose).toHaveBeenCalledOnce();
      expect(publish).toHaveBeenLastCalledWith(null, true);
    }
  });
});

function summarizeCalculation(
  master: DamageMaster,
  draft: FreeDraft,
  result: CalculationResult,
) {
  return summarizeDisplay(
    master,
    draft,
    withWorkerKO(master, calculationContext(draft, false), result),
  );
}

it("Workerの撃破率集計を通信・バッチ経由で表示し、再計算しない", async () => {
  const value = draft();
  const context = calculationContext(value, false, master);
  const tasks: (() => void)[] = [];
  const handler = createCalculationHandler(
    (ctx) =>
      withWorkerKO(master, ctx, calculateDamage(master, ctx.versions, ctx)),
    (response) => client.message(structuredClone(response)),
    (task) => tasks.push(task),
  );
  const batch = createWorkerBatch(
    (request) => client.submit(request),
    () => {},
  );
  const client = createCalculationClient(
    (request) => {
      handler(request);
    },
    (response) => batch.message(response),
    () => batch.crash(),
  );
  const pending = batch.run([
    {
      protocolVersion: 1,
      requestId: crypto.randomUUID(),
      revision: 0,
      versions: {
        ...context.versions,
        inferenceVersion: "m04",
        metaVersion: null,
      },
      kind: "calculate",
      payload: context,
    },
  ]);
  for (const task of tasks) task();
  const report = await pending;
  expect(report.status).toBe("completed");
  const result = required(report.results[0]);
  expect(summarizeDisplay(master, value, result)?.ko).toHaveLength(4);
  const raw = calculate(value);
  expect(summarizeDisplay(master, value, raw)?.ko).toEqual([]);
});
