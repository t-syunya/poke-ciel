import { expect, it, vi } from "vitest";
import { validatePokemon } from "../../../packages/battle-engine/src/stats";
import {
  individualSchema,
  partySchema,
} from "../../../packages/domain/src/index";
import type { SyncSession } from "../../../packages/sync/src/session.mjs";
import build from "../../../tests/fixtures/domain/build-v1.json";
import fixture from "../../../tests/fixtures/m04-catalog.json";
import {
  type IndividualViolationField,
  individualViolationFields,
  reviewCollection,
} from "./collectionReviewModel";

const individual = individualSchema.parse({
  schemaVersion: 1,
  revision: 0,
  id: build.id,
  kind: "individual",
  build: {
    ...build,
    speciesId: "alpha",
    natureId: "hardy",
    abilityId: "pressure",
    statPoints: { hp: 0, atk: 0, def: 0, spa: 0, spd: 0, spe: 0 },
    moves: ["tackle"],
  },
  boxId: null,
  memo: "原本",
});
const party = partySchema.parse({
  schemaVersion: 1,
  revision: 0,
  id: "00000000-0000-4000-8000-000000000002",
  kind: "party",
  name: "構築",
  dataVersion: fixture.dataVersion,
  rulesetId: "synthetic",
  engineVersion: "m02-v2",
  slots: [null, individual.id, null, null, null, null],
});
const selection = { dataVersion: fixture.dataVersion, rulesetId: "synthetic" };
function session() {
  return {
    loadCatalog: vi.fn<SyncSession["loadCatalog"]>(async () => ({
      ...fixture,
      schemaVersion: 1 as const,
      status: "fresh" as const,
    })),
    loadCollection: vi.fn(async () => ({
      resourceId: individual.id,
      revision: individual.revision,
      payload: structuredClone(individual),
    })),
  };
}

it("版固定のM01検査で合法・未知ルール・非合法技・配分総計を区別する", async () => {
  const api = session();
  const original = structuredClone(individual);
  expect(await reviewCollection(api, individual, selection)).toMatchObject({
    status: "reviewed",
    legality: { status: "legal", reasons: [] },
  });
  expect(api.loadCatalog).toHaveBeenCalledWith(fixture.dataVersion);
  expect(api.loadCollection).not.toHaveBeenCalled();
  expect(
    await reviewCollection(api, individual, { ...selection, rulesetId: "?" }),
  ).toMatchObject({ legality: { status: "unsupported" } });
  for (const patch of [
    { moves: ["unknown"] },
    { statPoints: { hp: 32, atk: 32, def: 32, spa: 0, spd: 0, spe: 0 } },
  ]) {
    const result = await reviewCollection(
      api,
      { ...individual, build: { ...individual.build, ...patch } },
      selection,
    );
    expect(result).toMatchObject({ legality: { status: "illegal" } });
  }
  expect(individual).toEqual(original);
});

it("ルール未指定の個体は形式と配分を必須にし、空ルールをunrestrictedにする", async () => {
  const api = session();
  expect(
    await reviewCollection(api, individual, { ...selection, rulesetId: "" }),
  ).toMatchObject({
    status: "reviewed",
    legality: { status: "unrestricted" },
  });
  expect(
    validatePokemon(fixture.master, "", { ...individual.build, level: 0 }),
  ).toMatchObject({ status: "illegal" });
  expect(
    await reviewCollection(
      api,
      {
        ...individual,
        build: { ...individual.build, statPoints: null },
      },
      { ...selection, rulesetId: "" },
    ),
  ).toMatchObject({ legality: { status: "illegal" } });
});

it("個体の違反理由を対応する項目へ割り当て、未知の理由を無視する", () => {
  const expected: Partial<Record<IndividualViolationField, readonly string[]>> =
    {
      speciesId: ["Species unavailable"],
      natureId: ["Nature unavailable"],
      abilityId: ["Ability unavailable"],
      itemId: ["Item unavailable", "Required form item"],
      level: ["Level"],
      moves: ["Moves unavailable", "Move combination"],
      statPoints: ["Stat points"],
    };
  expect(
    individualViolationFields("synthetic", [
      "Species unavailable",
      "Nature unavailable",
      "Ability unavailable",
      "Item unavailable",
      "Required form item",
      "Level",
      "Moves unavailable",
      "Move combination",
      "Stat points",
      "Future check",
    ]),
  ).toEqual(expected);
});

it("検査ルールが未指定なら、理由があっても個体の項目へ割り当てない", () => {
  const reasons = [
    "Species unavailable",
    "Nature unavailable",
    "Ability unavailable",
    "Item unavailable",
    "Required form item",
    "Level",
    "Moves unavailable",
    "Move combination",
    "Stat points",
  ];
  for (const rulesetId of [undefined, "", "未選択"])
    expect(
      individualViolationFields(rulesetId, reasons),
      String(rulesetId),
    ).toEqual({});
});

it("種族外の特性・ルール外の持ち物・未習得の技の組合せを、ルール未指定ではunrestricted、指定ルールでは理由を付けてillegalにする", async () => {
  const api = session();
  const master = structuredClone(fixture.master);
  master.abilities.push({
    aliases: [],
    id: "roughskin",
    nameEvidence: "synthetic TASK-80 test",
    nameJa: "試験粗皮",
  });
  master.items.push({
    aliases: [],
    id: "toxicorb",
    nameEvidence: "synthetic TASK-80 test",
    nameJa: "試験第二道具",
  });
  const move = master.moves[0];
  if (!move) throw new Error("fixture move missing");
  master.moves.push({
    ...move,
    id: "splash",
    nameJa: "試験技三",
  });
  api.loadCatalog.mockResolvedValue({
    ...fixture,
    schemaVersion: 1,
    status: "fresh",
    master,
  });
  const combined = individualSchema.parse({
    ...individual,
    build: {
      ...individual.build,
      abilityId: "roughskin",
      itemId: "toxicorb",
      moves: ["splash"],
    },
  });
  expect(
    await reviewCollection(api, combined, { ...selection, rulesetId: "" }),
  ).toMatchObject({
    status: "reviewed",
    legality: { status: "unrestricted", reasons: [] },
  });
  expect(await reviewCollection(api, combined, selection)).toMatchObject({
    status: "reviewed",
    legality: {
      status: "illegal",
      reasons: ["Ability unavailable", "Item unavailable", "Moves unavailable"],
    },
  });
});

it("ルール未選択のパーティはunrestrictedでも開始時コピーを作らない", async () => {
  const api = session();
  const result = await reviewCollection(
    api,
    { ...party, rulesetId: "未選択" },
    selection,
  );
  expect(result).toMatchObject({
    status: "rejected",
    legality: { status: "unrestricted" },
  });
  expect(result).not.toHaveProperty("snapshot");
});

it("単体検査にチーム人数制約を適用せず、保存版利用を表示用に伝える", async () => {
  const api = session();
  const master = structuredClone(fixture.master);
  const rule = master.rulesets[0];
  if (!rule) throw new Error("fixture rule missing");
  rule.minTeam = 6;
  api.loadCatalog.mockResolvedValue({
    ...fixture,
    schemaVersion: 1,
    master,
    status: "stale",
  });
  expect(await reviewCollection(api, individual, selection)).toMatchObject({
    status: "reviewed",
    stale: true,
    legality: { status: "legal" },
  });
  expect(await reviewCollection(api, party, selection)).toMatchObject({
    status: "rejected",
    stale: true,
    legality: { reasons: ["Team size"] },
  });
});

it("所有者検査付き読取で参照解決し、空枠順序・全版・原本独立性を保持する", async () => {
  const api = session();
  const result = await reviewCollection(api, party, {
    dataVersion: "ignored",
    rulesetId: "ignored",
  });
  expect(api.loadCollection).toHaveBeenCalledExactlyOnceWith(individual.id);
  expect(result.status).toBe("ready");
  if (result.status !== "ready") throw new Error("snapshot missing");
  expect(result.snapshot.slots.map((slot) => slot?.id ?? null)).toEqual(
    party.slots,
  );
  expect(result.snapshot.versions).toEqual({
    dataVersion: fixture.dataVersion,
    rulesetId: "synthetic",
    engineVersion: "m02-v2",
  });
  const loaded = await api.loadCollection.mock.results[0]?.value;
  if (!loaded) throw new Error("resource missing");
  loaded.payload.build.level = 100;
  expect(result.snapshot.slots[1]?.level).toBe(50);
  expect(individual.build.level).toBe(50);
});

it("重複参照は一度だけ読み、M01チーム制約で開始時コピーを拒否する", async () => {
  const api = session();
  const duplicate = {
    ...party,
    slots: [individual.id, individual.id, null, null, null, null],
  };
  const result = await reviewCollection(api, duplicate, selection);
  expect(api.loadCollection).toHaveBeenCalledTimes(1);
  expect(result).toMatchObject({
    status: "rejected",
    legality: {
      status: "illegal",
      reasons: expect.arrayContaining([
        "Duplicate individual",
        "Species clause",
      ]),
    },
  });
  expect(result).not.toHaveProperty("snapshot");
  expect(
    await reviewCollection(
      api,
      { ...party, slots: Array(6).fill(null) },
      selection,
    ),
  ).toMatchObject({ status: "rejected" });
});

it("未知版・エンジン・欠落/他者参照・応答ID/revision不一致でコピーを生成しない", async () => {
  const api = session();
  await expect(
    reviewCollection(api, individual, { ...selection, dataVersion: "" }),
  ).resolves.toHaveProperty("status", "reviewed");
  expect(api.loadCatalog).toHaveBeenCalledWith(null);
  await expect(
    reviewCollection(api, party, { ...selection, dataVersion: "?" }),
  ).resolves.toHaveProperty("status", "ready");
  await expect(
    reviewCollection(api, { ...party, dataVersion: "?" }, selection),
  ).rejects.toThrow("version");
  await expect(
    reviewCollection(api, { ...party, engineVersion: "unknown" }, selection),
  ).rejects.toThrow("Engine");
  api.loadCollection.mockRejectedValueOnce(new Error("403"));
  await expect(reviewCollection(api, party, selection)).rejects.toThrow("403");
  api.loadCollection.mockResolvedValueOnce({
    resourceId: party.id,
    revision: 0,
    payload: individual,
  });
  await expect(reviewCollection(api, party, selection)).rejects.toThrow(
    "reference",
  );
  api.loadCollection.mockResolvedValueOnce({
    resourceId: individual.id,
    revision: 1,
    payload: individual,
  });
  await expect(reviewCollection(api, party, selection)).rejects.toThrow(
    "reference",
  );
});
