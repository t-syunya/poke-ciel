import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { expect, it, vi } from "vitest";
import { calculateDamage } from "../packages/battle-engine/src/calculation";
import { createEngineRegistry } from "../packages/battle-engine/src/engine-registry";
import { bindPinnedEngine as bindCurrentEngine } from "../packages/battle-engine/src/pinned-engine";
import { workerEngineFactory } from "../packages/battle-engine/src/worker-engine";
import { installCalculationWorker } from "../packages/battle-engine/src/worker-install";
import { calculateDamage as calculateV1Damage } from "../packages/battle-engine/versions/v1/battle-engine/src/damage";
import { bindPinnedEngine } from "../packages/battle-engine/versions/v1/battle-engine/src/pinned-engine";
import manifest from "../packages/battle-engine/versions/v1/manifest.json";
import { generate } from "../scripts/master/catalog.mjs";
import cases from "./fixtures/engine-v1/cases.json";

const masterJson = readFileSync(
  new URL("./fixtures/engine-v1/master.json", import.meta.url),
  "utf8",
);
const sha256 = (bytes: string | Buffer) =>
  createHash("sha256").update(bytes).digest("hex");

it("damage-only Worker bindings preserve both versions and isolate caller mutations", () => {
  for (const [engineVersion, calculate, bind] of [
    ["m02-v1", calculateV1Damage, bindPinnedEngine],
    ["m02-v2", calculateDamage, bindCurrentEngine],
  ] as const) {
    const master = decode(masterJson);
    const versions = { ...cases.versions, engineVersion };
    const factory = workerEngineFactory(calculate);
    const worker = factory(master, versions);
    const full = bind(master, versions);
    master.moves.length = 0;
    versions.dataVersion = "changed-after-binding";
    const exposed = worker.versions;
    exposed.dataVersion = "changed-getter";
    expect(worker.versions).toEqual(full.versions);
    for (const weather of [null, "snow", "unknown"]) {
      const context = { ...cases.context, versions: full.versions, weather };
      expect(worker.calculateDamage(context)).toEqual(
        full.calculateDamage(context),
      );
    }
    const context = { ...cases.context, versions: full.versions };
    const result = worker.calculateDamage(context);
    expect(result.status).toBe("partial");
    if (result.status === "partial")
      expect(result.distribution?.outcomes[0]?.damage).toBe(24);
    if (engineVersion === "m02-v2")
      expect(
        worker.calculateDamage(context, { distribution: "unconditional" }),
      ).toEqual(
        calculateDamage(decode(masterJson), full.versions, context, {
          distribution: "unconditional",
        }),
      );
    expect(() => factory(decode(masterJson), versions)).toThrow(
      "Master version mismatch",
    );
    expect(() =>
      factory(decode(masterJson), { ...full.versions, rulesetId: "missing" }),
    ).toThrow("Ruleset unavailable");
    expect(() => factory(decode(masterJson), {})).toThrow();
  }
});

it("replays saved damage through the Worker and refuses unknown engine versions", async () => {
  try {
    const engine = await registry().select(cases.versions);
    for (const engineVersion of ["m02-v1", "unknown", "toString"]) {
      let receive: (event: MessageEvent) => void = () => {};
      const post = vi.fn();
      const close = vi.fn();
      installCalculationWorker({
        addEventListener: (_type, listener) => {
          receive = listener;
        },
        postMessage: post,
        close,
      });
      const send = (data: unknown) =>
        receive(new MessageEvent("message", { data }));
      send({
        kind: "initialize-calculation",
        master: decode(masterJson),
        versions: { ...cases.versions, engineVersion },
      });
      if (engineVersion !== "m02-v1") {
        send({
          kind: "initialize-calculation",
          master: decode(masterJson),
          versions: cases.versions,
        });
        expect(post).toHaveBeenCalledExactlyOnceWith({
          kind: "calculation-initialization-failed",
        });
        expect(close).toHaveBeenCalledTimes(1);
        continue;
      }
      expect(post).toHaveBeenLastCalledWith({
        kind: "calculation-ready",
        versions: cases.versions,
      });
      for (const weather of [cases.context.weather, "snow"]) {
        const context = { ...cases.context, weather };
        const expected = engine.calculateDamage(context);
        if (weather === "snow") {
          expect(expected.status).toBe("unsupported");
          expect(
            bindCurrentEngine(
              decode(masterJson),
              cases.versions,
            ).calculateDamage(context).status,
          ).toBe("partial");
        }
        send({
          protocolVersion: 1,
          requestId: "00000000-0000-4000-8000-000000000001",
          revision: 0,
          versions: {
            ...cases.versions,
            inferenceVersion: "fixture",
            metaVersion: null,
          },
          kind: "calculate",
          payload: context,
        });
        await vi.waitFor(() =>
          expect(post).toHaveBeenLastCalledWith(
            expect.objectContaining({ kind: "result", payload: expected }),
          ),
        );
      }
      expect(close).not.toHaveBeenCalled();
    }
  } finally {
    vi.useRealTimers();
  }
});

// Use the actual M01 validator, including provenance, references and rule checks.
// Node-only M01 validation belongs to the offline host, never the browser Worker.
function decode(json: string) {
  return generate(Buffer.from(json), {
    commit: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    sha256: sha256(json),
  });
}

function registry(json = masterJson, digest = manifest.masterSha256) {
  return createEngineRegistry(
    [
      {
        versions: manifest.versions,
        sha256: digest,
        masterJson: json,
        create: bindPinnedEngine,
      },
    ],
    decode,
  );
}

it("keeps the initial engine and its domain contract byte-for-byte", () => {
  for (const [path, hash] of Object.entries(manifest.sourceSha256)) {
    const bytes = readFileSync(
      new URL(`../packages/battle-engine/versions/v1/${path}`, import.meta.url),
    );
    expect(sha256(bytes), path).toBe(hash);
  }
  expect(sha256(masterJson)).toBe(manifest.masterSha256);
  expect(cases.versions).toEqual(manifest.versions);
});

it("replays all eight initial APIs through M01 validation and exact version selection", async () => {
  const engine = await registry().select(cases.versions);
  const c = structuredClone(cases.context);
  const damage = engine.calculateDamage(c);
  if (damage.status === "unsupported")
    throw new Error("Missing baseline damage");
  // Independent integer arithmetic for level 50, base 50, zero points, Tackle:
  // stats = floor((2 * 50 + 31) / 2) + 5 = 70;
  // base damage = floor(floor(22 * 40 * 70 / 70) / 50) + 2 = 19.
  expect(damage.distribution.outcomes).toEqual([
    { damage: 24, probability: 5 / 16 },
    { damage: 25, probability: 5 / 16 },
    { damage: 27, probability: 5 / 16 },
    { damage: 28, probability: 1 / 16 },
  ]);
  expect(engine.calculateStats(c.attacker)).toMatchObject({
    status: "success",
    stats: { hp: 125, atk: 70, def: 70, spa: 70, spd: 70, spe: 70 },
  });
  const moves = ["tackle", "sonicboom", "bulletseed"];
  const fixed = engine.calculateDamage({ ...c, moveId: "sonicboom" });
  if (fixed.status === "unsupported") throw new Error("Missing fixed damage");
  expect(fixed.distribution.outcomes).toEqual([{ damage: 20, probability: 1 }]);
  // Snapshots freeze the full output, including warnings, assumptions and versions.
  // They are a regression baseline, not evidence of hardware accuracy.
  expect({
    versions: engine.versions,
    legality: engine.validatePokemon(c.attacker),
    stats: engine.calculateStats(c.attacker),
    damage,
    moves: engine.calculateMoves(c, moves),
    matchups: engine.calculateMatchups([c, { ...c, moveId: "sonicboom" }]),
    speed: engine.calculateSpeed(c.attacker, c.attackerState, {
      weather: "none",
      tailwind: false,
    }),
    ko: engine.calculateKOChance(damage.distribution, 110, 4),
    bulk: engine.calculateBulk(c),
  }).toMatchSnapshot();
  expect(engine.calculateDamage({ ...c, moveId: "bulletseed" }).status).toBe(
    "unsupported",
  );
  expect(engine.calculateDamage({ ...c, critical: true })).toMatchSnapshot();
  expect(
    engine.calculateDamage({
      ...c,
      versions: { ...c.versions, engineVersion: "latest" },
    }).status,
  ).toBe("unsupported");
});

it("refuses unknown history, changed bytes and M01-invalid masters without fallback", async () => {
  for (const key of ["engineVersion", "dataVersion", "rulesetId"] as const) {
    await expect(
      registry().select({ ...cases.versions, [key]: "unknown" }),
    ).rejects.toThrow("Exact engine version unavailable");
  }
  await expect(
    registry(`${masterJson} `).select(cases.versions),
  ).rejects.toThrow("Master hash mismatch");
  const invalid = JSON.parse(masterJson);
  invalid.species[0].abilities = ["missing"];
  const invalidJson = JSON.stringify(invalid);
  await expect(
    registry(invalidJson, sha256(invalidJson)).select(cases.versions),
  ).rejects.toThrow("Invalid abilities reference");
  expect(() => decode("{bad json")).toThrow();
});

it("keeps the saved initial results when another local engine and master are registered", async () => {
  const nextVersions = {
    ...cases.versions,
    engineVersion: "future-test",
    dataVersion: "future-test",
  };
  const nextMaster = JSON.parse(masterJson);
  nextMaster.dataVersion = nextVersions.dataVersion;
  nextMaster.species[0].baseStats.atk = 100;
  const nextJson = JSON.stringify(nextMaster);
  const engines = createEngineRegistry(
    [
      {
        versions: cases.versions,
        sha256: manifest.masterSha256,
        masterJson,
        create: bindPinnedEngine,
      },
      {
        versions: nextVersions,
        sha256: sha256(nextJson),
        masterJson: nextJson,
        create: bindCurrentEngine,
      },
    ],
    decode,
  );
  const initial = await engines.select(cases.versions);
  const before = initial.calculateDamage(cases.context);
  const next = await engines.select(nextVersions);
  expect(
    next.calculateDamage({ ...cases.context, versions: nextVersions }),
  ).not.toEqual(before);
  expect(
    (await engines.select(cases.versions)).calculateDamage(cases.context),
  ).toEqual(before);
  expect(initial.calculateDamage(cases.context)).toEqual(before);
  expect(next.calculateDamage(cases.context).status).toBe("unsupported");
});
