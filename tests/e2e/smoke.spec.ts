import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { contextSchema } from "../../packages/domain/src/index";
import build from "../fixtures/domain/build-v1.json";
import { routeDomainModules } from "./helpers/domain-modules";

test("観測HP・採用・信頼度は実outboxで再送しofflineで下書きを破棄する", async ({
  page,
}) => {
  const battleId = "11111111-1111-4111-8111-111111111111";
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
  const envelope = {
    schemaVersion: 1,
    battleId,
    ownerId: "observation-edit-ui",
    revision: 0,
    lastAcceptedEditAt: Date.now(),
    finishedAt: null,
    deletedAt: null,
    payload: {
      schemaVersion: 1,
      revision: 0,
      id: battleId,
      battleId,
      targetPokemonId: battleId,
      eventId: battleId,
      type: "damage",
      payload: {
        before: { kind: "exact", value: 100, full: true, fainted: false },
        after: { kind: "exact", value: 50, full: false, fainted: false },
      },
      context: contextSchema.parse({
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
      }),
      enabled: true,
      reliability: "unverified",
      expiresAt: new Date(Date.now() + 7 * 86_400_000).toISOString(),
    },
  };
  const original = structuredClone(envelope.payload);
  const editedContext = contextSchema.parse({
    ...original.context,
    attacker: {
      ...original.context.attacker,
      speciesId: "pikachu",
      level: 1,
      stats: { ...original.context.attacker.stats, hp: 200, atk: 0 },
      statPoints: { hp: 0, atk: 32, def: 0, spa: 0, spd: 0, spe: 0 },
    },
    defender: {
      ...original.context.defender,
      speciesId: "ditto",
      level: 100,
      stats: { ...original.context.defender.stats, def: 150 },
      statPoints: null,
    },
    attackerState: {
      ...original.context.attackerState,
      status: "brn",
      abilityId: "intimidate",
      currentHp: {
        kind: "rounded-percent",
        value: 100,
        full: null,
        fainted: null,
      },
      itemId: { kind: "unknown" },
      ranks: { ...original.context.attackerState.ranks, atk: -6 },
    },
    defenderState: {
      ...original.context.defenderState,
      status: null,
      abilityId: null,
      itemId: "choicescarf",
      ranks: { ...original.context.defenderState.ranks, def: 6 },
    },
    moveId: "protect",
    weather: "sunnyday",
    terrain: "electricterrain",
    critical: false,
    defenderScreens: {
      ...original.context.defenderScreens,
      reflect: true,
    },
  });
  const requests: string[] = [];
  await page.route("**/api/me", (route) =>
    route.fulfill({ json: { id: envelope.ownerId } }),
  );
  await page.route(`**/api/temporary/${battleId}`, (route) =>
    route.fulfill({ json: envelope }),
  );
  await page.route(`**/api/temporary/${battleId}/sync`, async (route) => {
    requests.push(route.request().postData() ?? "");
    envelope.revision = 1;
    envelope.payload.enabled = false;
    envelope.payload.reliability = "verified";
    envelope.payload.context = editedContext;
    envelope.payload.payload.after = {
      kind: "rounded-percent",
      value: 25,
      full: false,
      fainted: false,
    };
    if (requests.length === 1) await route.abort();
    else await route.fulfill({ json: { id: battleId, revision: 1 } });
  });
  await page.goto("/");
  await page
    .getByRole("navigation", { name: "機能切り替え" })
    .getByRole("button", { name: "データ管理", exact: true })
    .click();
  await page
    .getByRole("region", { name: "対戦の一時情報", exact: true })
    .getByLabel("対戦ID", { exact: true })
    .fill(battleId);
  await page
    .getByRole("button", { name: "一時情報を確認", exact: true })
    .click();
  await page.getByLabel("この観測を推定に採用する").uncheck();
  await page.getByLabel("観測の信頼度").selectOption("verified");
  await page.getByLabel("観測した技ID").fill("protect");
  await page.getByLabel("天候ID（空欄は未確認）").fill("sunnyday");
  await page.getByLabel("フィールドID（空欄は未確認）").fill("electricterrain");
  await page.getByLabel("急所の確認").selectOption("false");
  const attackerBuild = page.getByRole("group", {
    name: "攻撃側の個体",
    exact: true,
  });
  const defenderBuild = page.getByRole("group", {
    name: "防御側の個体",
    exact: true,
  });
  await attackerBuild.getByLabel("種族ID").fill("pikachu");
  await attackerBuild.getByLabel("レベル", { exact: true }).fill("1");
  await defenderBuild.getByLabel("種族ID").fill("ditto");
  await defenderBuild.getByLabel("レベル", { exact: true }).fill("100");
  await attackerBuild.getByLabel("HP実数値", { exact: true }).fill("200");
  await attackerBuild.getByLabel("攻撃実数値", { exact: true }).fill("");
  await page.getByRole("button", { name: "観測の設定を保存して同期" }).click();
  await expect(
    page.getByLabel("対戦の一時情報", { exact: true }).getByRole("alert"),
  ).toBeVisible();
  expect(requests).toHaveLength(0);
  await attackerBuild.getByLabel("攻撃実数値", { exact: true }).fill("0");
  await attackerBuild.getByLabel("配分を指定する").check();
  await attackerBuild.getByLabel("攻撃配分", { exact: true }).fill("33");
  await page.getByRole("button", { name: "観測の設定を保存して同期" }).click();
  await expect(
    page.getByLabel("対戦の一時情報", { exact: true }).getByRole("alert"),
  ).toBeVisible();
  expect(requests).toHaveLength(0);
  await attackerBuild.getByLabel("攻撃配分", { exact: true }).fill("32");
  await defenderBuild.getByLabel("防御実数値", { exact: true }).fill("150");
  await defenderBuild.getByLabel("配分を指定する").check();
  await defenderBuild.getByLabel("HP配分", { exact: true }).fill("32");
  await defenderBuild.getByLabel("配分を指定する").uncheck();
  const attacker = page.getByRole("group", {
    name: "攻撃側の状態",
    exact: true,
  });
  const defender = page.getByRole("group", {
    name: "防御側の状態",
    exact: true,
  });
  await attacker.getByLabel("攻撃側の現在HPを確認済み").check();
  await attacker
    .getByLabel("攻撃側の現在HPの種類")
    .selectOption("rounded-percent");
  await attacker.getByLabel("攻撃側の現在HPの値（概算は下限）").fill("101");
  await page.getByRole("button", { name: "観測の設定を保存して同期" }).click();
  await expect(attacker.getByRole("alert")).toContainText("現在HPの入力");
  expect(requests).toHaveLength(0);
  await attacker.getByLabel("攻撃側の現在HPの値（概算は下限）").fill("100");
  await attacker.getByLabel("特性ID（空欄は未確認）").fill("intimidate");
  await attacker.getByLabel("持ち物の確認状態").selectOption("unknown");
  await expect(attacker.getByLabel("観測時の持ち物ID")).toBeDisabled();
  await defender.getByLabel("特性ID（空欄は未確認）").fill("");
  await defender.getByLabel("持ち物の確認状態").selectOption("known");
  await defender.getByLabel("観測時の持ち物ID").fill("choicescarf");
  await attacker
    .getByRole("combobox", { name: "状態異常", exact: true })
    .selectOption("brn");
  await attacker
    .getByRole("combobox", { name: "攻撃ランク", exact: true })
    .selectOption("-6");
  await defender
    .getByRole("combobox", { name: "状態異常", exact: true })
    .selectOption("unknown");
  await defender
    .getByRole("combobox", { name: "防御ランク", exact: true })
    .selectOption("6");
  await page
    .getByRole("group", { name: "防御側の壁", exact: true })
    .getByLabel("リフレクター")
    .selectOption("true");
  await page.getByLabel("変化後HPの種類").selectOption("rounded-percent");
  await page.getByLabel("変化後HPの値（概算は下限）").fill("101");
  await page.getByRole("button", { name: "観測の設定を保存して同期" }).click();
  await expect(
    page.getByLabel("対戦の一時情報", { exact: true }).getByRole("alert"),
  ).toContainText("表示割合は0〜100");
  expect(requests).toHaveLength(0);
  await page.getByLabel("変化後HPの値（概算は下限）").fill("25");
  await page.getByLabel("観測した技ID").fill("Bad Move");
  await page.getByRole("button", { name: "観測の設定を保存して同期" }).click();
  await expect(
    page.getByLabel("対戦の一時情報", { exact: true }).getByRole("alert"),
  ).toContainText("文脈の入力");
  expect(requests).toHaveLength(0);
  await expect(page.getByLabel("観測した技ID")).toHaveValue("Bad Move");
  await expect(page.getByLabel("変化後HPの値（概算は下限）")).toHaveValue("25");
  await page.getByLabel("観測した技ID").fill("protect");
  await page.getByRole("button", { name: "観測の設定を保存して同期" }).click();
  await expect(
    page.getByLabel("対戦の一時情報", { exact: true }).getByRole("alert"),
  ).toContainText("保存済みの要求がある場合は再送してください。");
  await expect(page.getByLabel("観測の信頼度")).toHaveCount(0);
  await page.getByRole("button", { name: "保存済みの要求を再送" }).click();
  await expect(page.getByLabel("観測の信頼度")).toHaveValue("verified");
  await expect(page.getByLabel("観測した技ID")).toHaveValue("protect");
  await expect(page.getByLabel("急所の確認")).toHaveValue("false");
  await expect(attackerBuild.getByLabel("種族ID")).toHaveValue("pikachu");
  await expect(attackerBuild.getByLabel("レベル", { exact: true })).toHaveValue(
    "1",
  );
  await expect(defenderBuild.getByLabel("種族ID")).toHaveValue("ditto");
  await expect(
    attackerBuild.getByLabel("HP実数値", { exact: true }),
  ).toHaveValue("200");
  await expect(
    attackerBuild.getByLabel("攻撃配分", { exact: true }),
  ).toHaveValue("32");
  await expect(
    defenderBuild.getByLabel("防御実数値", { exact: true }),
  ).toHaveValue("150");
  await expect(defenderBuild.getByLabel("配分を指定する")).not.toBeChecked();
  await expect(defenderBuild.getByLabel("レベル", { exact: true })).toHaveValue(
    "100",
  );
  await expect(page.getByLabel("この観測を推定に採用する")).not.toBeChecked();
  await expect(page.getByLabel("変化後HPの値（概算は下限）")).toHaveValue("25");
  await expect(page.getByLabel("変化後HPの種類")).toHaveValue(
    "rounded-percent",
  );
  await expect(
    attacker.getByRole("combobox", { name: "状態異常", exact: true }),
  ).toHaveValue("brn");
  await expect(
    attacker.getByRole("combobox", { name: "攻撃ランク", exact: true }),
  ).toHaveValue("-6");
  await expect(
    defender.getByRole("combobox", { name: "状態異常", exact: true }),
  ).toHaveValue("unknown");
  await expect(
    defender.getByRole("combobox", { name: "防御ランク", exact: true }),
  ).toHaveValue("6");
  await expect(attacker.getByLabel("特性ID（空欄は未確認）")).toHaveValue(
    "intimidate",
  );
  await expect(attacker.getByLabel("持ち物の確認状態")).toHaveValue("unknown");
  await expect(
    attacker.getByLabel("攻撃側の現在HPの値（概算は下限）"),
  ).toHaveValue("100");
  await expect(
    defender.getByLabel("防御側の現在HPを確認済み"),
  ).not.toBeChecked();
  await expect(defender.getByLabel("観測時の持ち物ID")).toHaveValue(
    "choicescarf",
  );
  expect(requests).toHaveLength(2);
  expect(requests[1]).toBe(requests[0]);
  expect(JSON.parse(requests[0] ?? "{}")).toMatchObject({
    operation: "edit",
    baseRevision: 0,
    payload: {
      ...original,
      context: editedContext,
      payload: {
        ...original.payload,
        after: {
          kind: "rounded-percent",
          value: 25,
          full: false,
          fainted: false,
        },
      },
      enabled: false,
      reliability: "verified",
    },
  });
  await page.getByLabel("観測の信頼度").selectOption("unverified");
  await page.getByLabel("観測した技ID").fill("tackle");
  await page.getByLabel("変化後HPの値（概算は下限）").fill("30");
  await page.evaluate(() => window.dispatchEvent(new Event("offline")));
  await expect(page.getByLabel("観測の信頼度")).toHaveCount(0);
  await expect(page.getByLabel("変化後HPの種類")).toHaveCount(0);
  await expect(page.getByLabel("観測した技ID")).toHaveCount(0);
  expect(requests).toHaveLength(2);
});

test("判明情報編集は実outboxを経由し応答消失後も同じ要求を再送する", async ({
  page,
}) => {
  const battleId = "11111111-1111-4111-8111-111111111111";
  const envelope = {
    schemaVersion: 1,
    battleId,
    ownerId: "temporary-edit-ui",
    revision: 0,
    lastAcceptedEditAt: Date.now(),
    finishedAt: null,
    deletedAt: null,
    payload: {
      schemaVersion: 1,
      revision: 0,
      pokemonId: battleId,
      moves: [] as string[],
      abilityId: null as string | null,
      itemId: null as null | { kind: "unknown" },
    },
  };
  const requests: string[] = [];
  await page.route("**/api/me", (route) =>
    route.fulfill({ json: { id: envelope.ownerId } }),
  );
  await page.route(`**/api/temporary/${battleId}`, (route) =>
    route.fulfill({ json: envelope }),
  );
  await page.route(`**/api/temporary/${battleId}/sync`, async (route) => {
    requests.push(route.request().postData() ?? "");
    envelope.revision = 1;
    envelope.payload.abilityId = "intimidate";
    envelope.payload.moves = ["protect", "tackle"];
    envelope.payload.itemId = { kind: "unknown" };
    if (requests.length === 1) await route.abort();
    else await route.fulfill({ json: { id: battleId, revision: 1 } });
  });
  await page.goto("/");
  await page
    .getByRole("navigation", { name: "機能切り替え" })
    .getByRole("button", { name: "データ管理", exact: true })
    .click();
  await page
    .getByRole("region", { name: "対戦の一時情報", exact: true })
    .getByLabel("対戦ID", { exact: true })
    .fill(battleId);
  await page
    .getByRole("button", { name: "一時情報を確認", exact: true })
    .click();
  await page.getByLabel("特性ID", { exact: true }).fill("intimidate");
  await page
    .getByLabel("判明した技ID（空白または改行区切り）")
    .fill("protect INVALID!");
  await page.getByRole("button", { name: "判明情報を保存して同期" }).click();
  await expect(
    page.getByLabel("対戦の一時情報", { exact: true }).getByRole("alert"),
  ).toContainText("入力を確認してください");
  await expect(page.getByLabel("特性ID", { exact: true })).toHaveValue(
    "intimidate",
  );
  await expect(
    page.getByLabel("判明した技ID（空白または改行区切り）"),
  ).toHaveValue("protect INVALID!");
  expect(requests).toHaveLength(0);
  await page
    .getByLabel("判明した技ID（空白または改行区切り）")
    .fill("protect\n tackle");
  await page.getByLabel("持ち物の判明状態").selectOption("unknown");
  await page.getByRole("button", { name: "判明情報を保存して同期" }).click();
  await expect(
    page.getByLabel("対戦の一時情報", { exact: true }).getByRole("alert"),
  ).toContainText("保存済みの要求がある場合は再送してください。");
  await expect(page.getByLabel("特性ID", { exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "保存済みの要求を再送" }).click();
  await expect(page.getByLabel("特性ID", { exact: true })).toHaveValue(
    "intimidate",
  );
  expect(requests).toHaveLength(2);
  expect(requests[1]).toBe(requests[0]);
  expect(JSON.parse(requests[0] ?? "{}")).toMatchObject({
    operation: "edit",
    baseRevision: 0,
    payload: {
      abilityId: "intimidate",
      itemId: { kind: "unknown" },
      moves: ["protect", "tackle"],
    },
  });
  await expect(
    page.getByLabel("判明した技ID（空白または改行区切り）"),
  ).toHaveValue("protect\ntackle");
  await expect(page.getByLabel("持ち物の判明状態")).toHaveValue("unknown");
  await page.getByLabel("持ち物の判明状態").selectOption("known");
  await page.getByLabel("持ち物ID", { exact: true }).fill("leftovers");
  await page.evaluate(() => window.dispatchEvent(new Event("offline")));
  await expect(page.getByLabel("持ち物ID", { exact: true })).toHaveCount(0);
  expect(requests).toHaveLength(2);
});

test("一時対戦の終了応答消失後に画面から同一要求を再送する", async ({
  page,
}) => {
  const battleId = "11111111-1111-4111-8111-111111111111";
  const now = Date.now();
  const envelope = {
    schemaVersion: 1,
    battleId,
    ownerId: "temporary-finish-ui",
    revision: 0,
    lastAcceptedEditAt: now,
    finishedAt: null as number | null,
    deletedAt: null,
    payload: {
      schemaVersion: 1,
      revision: 0,
      pokemonId: battleId,
      moves: [],
      abilityId: null,
      itemId: null,
    },
  };
  const requests: string[] = [];
  await page.route("**/api/me", (route) =>
    route.fulfill({ json: { id: envelope.ownerId } }),
  );
  await page.route(`**/api/temporary/${battleId}`, (route) =>
    route.fulfill({ json: envelope }),
  );
  await page.route(`**/api/temporary/${battleId}/sync`, async (route) => {
    requests.push(route.request().postData() ?? "");
    envelope.revision = 1;
    envelope.finishedAt = now;
    if (requests.length === 1) await route.abort();
    else await route.fulfill({ json: { id: battleId, revision: 1 } });
  });
  await page.goto("/");
  await page
    .getByRole("navigation", { name: "機能切り替え" })
    .getByRole("button", { name: "データ管理", exact: true })
    .click();
  await page
    .getByRole("region", { name: "対戦の一時情報", exact: true })
    .getByLabel("対戦ID", { exact: true })
    .fill(battleId);
  const finish = page.getByRole("button", { name: "対戦を終了する" });
  await expect(finish).toBeDisabled();
  await page
    .getByRole("button", { name: "一時情報を確認", exact: true })
    .click();
  await expect(page.getByLabel("確認済み一時情報")).toBeVisible();
  await finish.click();
  await expect(
    page.getByLabel("対戦の一時情報", { exact: true }).getByRole("alert"),
  ).toContainText("保存済みの要求がある場合は再送してください。");
  await expect(finish).toBeDisabled();
  await expect(page.getByLabel("確認済み一時情報")).toHaveCount(0);
  await page.getByRole("button", { name: "保存済みの要求を再送" }).click();
  await expect(page.getByLabel("確認済み一時情報")).toBeVisible();
  await expect(finish).toBeDisabled();
  expect(requests).toHaveLength(2);
  expect(requests[1]).toBe(requests[0]);
  expect(JSON.parse(requests[0] ?? "{}")).toMatchObject({
    operation: "finish",
    baseRevision: 0,
  });
});

test("再接続後の起動は一時outboxを自動再送し同じ要求で終了を確認する", async ({
  page,
}) => {
  const battleId = "11111111-1111-4111-8111-111111111111";
  const now = Date.now();
  const envelope = {
    schemaVersion: 1,
    battleId,
    ownerId: "temporary-auto-replay-ui",
    revision: 0,
    lastAcceptedEditAt: now,
    finishedAt: null as number | null,
    deletedAt: null,
    payload: {
      schemaVersion: 1,
      revision: 0,
      pokemonId: battleId,
      moves: [],
      abilityId: null,
      itemId: null,
    },
  };
  let connected = false;
  const requests: string[] = [];
  await page.route("**/api/me", (route) =>
    route.fulfill({ json: { id: envelope.ownerId } }),
  );
  await page.route(`**/api/temporary/${battleId}`, (route) =>
    route.fulfill({ json: envelope }),
  );
  await page.route(`**/api/temporary/${battleId}/sync`, async (route) => {
    requests.push(route.request().postData() ?? "");
    envelope.revision = 1;
    envelope.finishedAt = now;
    if (!connected) await route.abort();
    else await route.fulfill({ json: { id: battleId, revision: 1 } });
  });
  const pendingCount = () =>
    page.evaluate(async (owner) => {
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const opening = indexedDB.open(`poke-ciel-temporary-v1:${owner}`, 2);
        opening.onsuccess = () => resolve(opening.result);
        opening.onerror = () => reject(opening.error);
      });
      try {
        return await new Promise<number>((resolve, reject) => {
          const tx = db.transaction("outbox", "readonly");
          const count = tx.objectStore("outbox").count();
          tx.oncomplete = () => resolve(count.result);
          tx.onabort = tx.onerror = () => reject(tx.error);
        });
      } finally {
        db.close();
      }
    }, envelope.ownerId);
  await page.goto("/");
  await page
    .getByRole("navigation", { name: "機能切り替え" })
    .getByRole("button", { name: "データ管理", exact: true })
    .click();
  await page
    .getByRole("region", { name: "対戦の一時情報", exact: true })
    .getByLabel("対戦ID", { exact: true })
    .fill(battleId);
  await page
    .getByRole("button", { name: "一時情報を確認", exact: true })
    .click();
  await expect(page.getByLabel("確認済み一時情報")).toBeVisible();
  await page.getByRole("button", { name: "対戦を終了する" }).click();
  await expect(
    page.getByLabel("対戦の一時情報", { exact: true }).getByRole("alert"),
  ).toContainText("保存済みの要求がある場合は再送してください。");
  await expect.poll(pendingCount).toBe(1);
  connected = true;
  await page.reload();
  await page
    .getByRole("navigation", { name: "機能切り替え" })
    .getByRole("button", { name: "データ管理", exact: true })
    .click();
  await expect.poll(pendingCount).toBe(0);
  await expect(page.getByText("未同期 0 件", { exact: true })).toBeVisible();
  expect(requests.length).toBeGreaterThanOrEqual(2);
  expect(requests.every((body) => body === requests[0])).toBe(true);
  expect(envelope.revision).toBe(1);
  await page
    .getByRole("region", { name: "対戦の一時情報", exact: true })
    .getByLabel("対戦ID", { exact: true })
    .fill(battleId);
  await page
    .getByRole("button", { name: "一時情報を確認", exact: true })
    .click();
  await expect(page.getByLabel("確認済み一時情報")).toBeVisible();
  await expect(
    page.getByRole("button", { name: "対戦を終了する" }),
  ).toBeDisabled();
});

test("新規一時情報の応答不明原本は再起動後も隔離し明示破棄まで保持する", async ({
  page,
}) => {
  const battleId = "11111111-1111-4111-8111-111111111111";
  const ownerId = "temporary-create-ui";
  let created = false;
  let connected = false;
  const requests: string[] = [];
  const payload = {
    schemaVersion: 1,
    revision: 0,
    pokemonId: battleId,
    moves: [],
    abilityId: null,
    itemId: { kind: "unknown" },
  };
  const envelope = {
    schemaVersion: 1,
    battleId,
    ownerId,
    revision: 0,
    lastAcceptedEditAt: Date.now(),
    finishedAt: null,
    deletedAt: null,
    payload,
  };
  await page.route("**/api/me", (route) =>
    route.fulfill({ json: { id: ownerId } }),
  );
  await page.route(`**/api/temporary/${battleId}`, (route) =>
    route.fulfill({
      status: created ? 200 : 404,
      json: created ? envelope : {},
    }),
  );
  await page.route(`**/api/temporary/${battleId}/sync`, async (route) => {
    requests.push(route.request().postData() ?? "");
    expect(JSON.parse(requests.at(-1) ?? "")).toMatchObject({
      operation: "create",
      baseRevision: 0,
      payload,
    });
    created = true;
    if (!connected) await route.abort();
    else await route.fulfill({ json: { id: battleId, revision: 0 } });
  });
  await page.goto("/");
  await page
    .getByRole("navigation", { name: "機能切り替え" })
    .getByRole("button", { name: "データ管理", exact: true })
    .click();
  await expect(page.getByText("未同期 0 件", { exact: true })).toBeVisible();
  await page
    .getByRole("region", { name: "対戦の一時情報", exact: true })
    .getByLabel("対戦ID", { exact: true })
    .fill(battleId);
  await page.getByLabel("新規一時情報の個体ID").fill("invalid");
  await page.getByRole("button", { name: "一時情報を新規作成" }).click();
  await expect(
    page.getByLabel("対戦の一時情報", { exact: true }).getByRole("alert"),
  ).toBeVisible();
  expect(requests).toHaveLength(0);
  await page.getByLabel("新規一時情報の個体ID").fill(battleId);
  await page.getByRole("button", { name: "一時情報を新規作成" }).click();
  await expect.poll(() => requests.length).toBeGreaterThan(0);
  await expect(page.getByText("未同期 1 件", { exact: true })).toBeVisible();
  connected = true;
  await page.reload();
  await page
    .getByRole("navigation", { name: "機能切り替え" })
    .getByRole("button", { name: "データ管理", exact: true })
    .click();
  await expect(page.getByText("未同期 1 件", { exact: true })).toBeVisible();
  expect(requests).toHaveLength(1);
  await page
    .getByRole("region", { name: "対戦の一時情報", exact: true })
    .getByLabel("対戦ID", { exact: true })
    .fill(battleId);
  await page
    .getByRole("button", { name: "一時情報を確認", exact: true })
    .click();
  await expect(
    page.getByLabel("対戦の一時情報", { exact: true }).getByRole("alert"),
  ).toBeVisible();
  await expect(page.getByLabel("確認済み一時情報")).toHaveCount(0);
  await page.getByLabel("破棄する保留要求の対戦ID").fill(battleId);
  await page
    .getByRole("button", { name: "保留要求の破棄を確認", exact: true })
    .click();
  await page
    .getByRole("button", { name: "確認した保留要求をこの端末から破棄" })
    .click();
  await expect(
    page.getByText("この端末の保留要求を破棄しました", { exact: false }),
  ).toBeVisible();
  // The pending count refreshes on a five-second poll after local discard.
  await expect(page.getByText("未同期 0 件", { exact: true })).toBeVisible({
    timeout: 10_000,
  });
  expect(requests).toHaveLength(1);
});

test("期限情報のない端末一時情報は再送・更新許可を止め原本を保持する", async ({
  page,
}) => {
  await routeDomainModules(page);
  const local = readFileSync("packages/sync/src/index.mjs", "utf8").replace(
    '"../../domain/src/index.ts"',
    '"/__test/domain.js"',
  );
  await page.route("**/__test/sync.js", (route) =>
    route.fulfill({ contentType: "text/javascript", body: local }),
  );
  await page.goto("/");
  await page
    .getByRole("navigation", { name: "機能切り替え" })
    .getByRole("button", { name: "データ管理", exact: true })
    .click();
  const results = await page.evaluate(async (payload) => {
    const modulePath = "/__test/sync.js";
    const { openLocal, flush } = await import(modulePath);
    const results = [];
    for (const status of ["synced", "pending", "conflict", "blocked"]) {
      const store = await openLocal(`temporary-test:${crypto.randomUUID()}`);
      const entry = {
        schemaVersion: 1,
        resourceId: payload.id,
        baseRevision: 0,
        mutationId: crypto.randomUUID(),
        leaseToken: crypto.randomUUID(),
        payload: {
          schemaVersion: 1,
          revision: 0,
          pokemonId: payload.id,
          moves: [],
          abilityId: null,
          itemId: { kind: "unknown" },
        },
        status,
        attempts: 0,
        nextAttemptAt: 0,
      };
      // Seed the old release's exact bytes without calling current validation.
      await new Promise<void>((resolve, reject) => {
        const tx = store.db.transaction(["state", "outbox"], "readwrite");
        tx.objectStore("state").put({
          resourceId: payload.id,
          payload: entry.payload,
          status,
        });
        if (status !== "synced") tx.objectStore("outbox").add(entry);
        tx.oncomplete = () => resolve();
        tx.onabort = () => reject(tx.error);
      });
      const readRaw = () =>
        new Promise<unknown>((resolve, reject) => {
          const tx = store.db.transaction(["state", "outbox"], "readonly");
          const state = tx.objectStore("state").getAll();
          const outbox = tx.objectStore("outbox").getAll();
          tx.oncomplete = () =>
            resolve({ state: state.result, outbox: outbox.result });
          tx.onabort = () => reject(tx.error);
        });
      const before = await readRaw();
      let sends = 0;
      let rejected = 0;
      const buildMutation = {
        schemaVersion: 1,
        resourceId: payload.id,
        baseRevision: 0,
        mutationId: crypto.randomUUID(),
        leaseToken: crypto.randomUUID(),
        payload,
      };
      for (const operation of [
        () => store.entries(),
        () => store.enqueue(buildMutation),
        () => store.settle(entry, { status: "synced", revision: 1 }),
        () => store.replaceConflict(entry.mutationId, buildMutation, entry),
        () =>
          flush(store, async () => {
            sends++;
            return Response.json({ resourceId: payload.id, revision: 1 });
          }),
      ]) {
        try {
          await operation();
        } catch {
          rejected++;
        }
      }
      const after = await readRaw();
      store.close();
      results.push({ status, sends, rejected, before, after });
    }
    return results;
  }, build);
  expect(results).toHaveLength(4);
  for (const result of results) {
    expect(result.sends).toBe(0);
    expect(result.rejected).toBe(5);
    expect(result.after).toEqual(result.before);
  }
});

test("構築編集を端末に保存し通信断でも同じmutationを保持する", async ({
  page,
}) => {
  await page.route("**/api/me", (route) =>
    route.fulfill({ json: { id: "editor" } }),
  );
  await page.route(`**/api/resources/${build.id}`, (route) =>
    route.fulfill({
      json: { resourceId: build.id, revision: build.revision, payload: build },
    }),
  );
  await page.route(`**/api/resources/${build.id}/lease`, (route) =>
    route.fulfill({
      json: { token: "22345678-1234-4123-8123-123456789abc" },
    }),
  );
  await page.route("**/api/sync", (route) => route.abort());
  await page.goto("/");
  await page
    .getByRole("navigation", { name: "機能切り替え" })
    .getByRole("button", { name: "データ管理", exact: true })
    .click();
  await expect(page.getByLabel("保存と同期")).toContainText("未同期 0 件");
  await page.getByLabel("構築ID", { exact: true }).fill(build.id);
  await page.getByRole("button", { name: "構築を開く", exact: true }).click();
  await page.getByLabel("レベル", { exact: true }).fill("51");
  await page.getByRole("button", { name: "端末に保存して同期" }).click();
  await expect(page.getByLabel("保存と同期")).toContainText("未同期 1 件");
  const entries = await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open("poke-ciel-v1:editor", 1);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const items = await new Promise<
      Array<{
        payload: { level: number };
        baseRevision: number;
        status: string;
      }>
    >((resolve, reject) => {
      const tx = db.transaction("outbox", "readonly");
      const request = tx.objectStore("outbox").getAll();
      tx.oncomplete = () => resolve(request.result);
      tx.onabort = () => reject(tx.error);
    });
    db.close();
    return items;
  });
  expect(entries).toHaveLength(1);
  expect(entries[0]?.payload.level).toBe(51);
  expect(entries[0]?.baseRevision).toBe(build.revision);
  expect(entries[0]?.status).toBe("pending");
  await page.reload();
  await page
    .getByRole("navigation", { name: "機能切り替え" })
    .getByRole("button", { name: "データ管理", exact: true })
    .click();
  await expect(page.getByLabel("保存と同期")).toContainText("未同期 1 件");
});

test("IndexedDB saves state/outbox atomically and replaces only a current conflict", async ({
  page,
}) => {
  await routeDomainModules(page);
  const local = readFileSync("packages/sync/src/index.mjs", "utf8").replace(
    '"../../domain/src/index.ts"',
    '"/__test/domain.js"',
  );
  await page.route("**/__test/sync.js", (route) =>
    route.fulfill({ contentType: "text/javascript", body: local }),
  );
  await page.goto("/");
  await page
    .getByRole("navigation", { name: "機能切り替え" })
    .getByRole("button", { name: "データ管理", exact: true })
    .click();
  const result = await page.evaluate(async (payload) => {
    const modulePath = "/__test/sync.js";
    const { openLocal, flush } = await import(modulePath);
    const store = await openLocal("atomicity-test");
    // Read the known legacy format without changing the saved bytes. The
    // acknowledgement revision belongs to the row, not to its v0 payload.
    const legacyStore = await openLocal("legacy-read-test");
    const legacyPayload = {
      schemaVersion: 0,
      id: payload.id,
      speciesId: payload.speciesId,
      level: payload.level,
      stats: payload.stats,
      moves: payload.moves,
    };
    const legacyRow = {
      resourceId: payload.id,
      status: "synced",
      revision: 7,
      payload: legacyPayload,
    };
    await legacyStore.transact("readwrite", (tx: IDBTransaction) => {
      tx.objectStore("state").put(legacyRow);
    });
    const projected = await legacyStore.transact(
      "readonly",
      (
        _tx: IDBTransaction,
        result: (value: unknown) => void,
        states: unknown,
      ) => result(states),
    );
    if (
      projected[0].payload.schemaVersion !== 1 ||
      projected[0].payload.revision !== 7
    )
      throw new Error("legacy acknowledgement was not preserved");
    await legacyStore.entries();
    const rawLegacy = await new Promise((resolve, reject) => {
      const tx = legacyStore.db.transaction("state", "readonly");
      const request = tx.objectStore("state").get(payload.id);
      tx.oncomplete = () => resolve(request.result);
      tx.onabort = () => reject(tx.error);
    });
    if (JSON.stringify(rawLegacy) !== JSON.stringify(legacyRow))
      throw new Error("legacy read rewrote the saved row");
    legacyStore.close();
    const reopenedLegacy = await openLocal("legacy-read-test");
    await reopenedLegacy.entries();
    reopenedLegacy.close();
    const entry = {
      schemaVersion: 1,
      resourceId: payload.id,
      baseRevision: 0,
      mutationId: crypto.randomUUID(),
      leaseToken: crypto.randomUUID(),
      payload,
    };
    // Real IDB rollback at logout, after both writes were submitted. Closing
    // the connection alone would commit these writes instead of aborting them.
    const loggingOut = await openLocal("logout-transaction-test");
    let logoutRejected = false;
    try {
      await loggingOut.transact("readwrite", (tx: IDBTransaction) => {
        tx.objectStore("state").put({
          resourceId: payload.id,
          payload,
          status: "pending",
        });
        tx.objectStore("outbox").add({
          ...entry,
          status: "pending",
          attempts: 0,
          nextAttemptAt: 0,
        });
        loggingOut.close();
      });
    } catch {
      logoutRejected = true;
    }
    if (!logoutRejected) throw new Error("logout transaction committed");
    const afterLogout = await openLocal("logout-transaction-test");
    const remaining = await afterLogout.transact(
      "readonly",
      (tx: IDBTransaction, result: (value: unknown) => void) => {
        const state = tx.objectStore("state").count();
        const outbox = tx.objectStore("outbox").count();
        outbox.onsuccess = () => result(state.result + outbox.result);
      },
    );
    afterLogout.close();
    if (remaining !== 0) throw new Error("logout left partial local writes");
    await store.enqueue(entry);
    let duplicateRejected = false;
    try {
      await store.enqueue({
        ...entry,
        mutationId: crypto.randomUUID(),
        payload: { ...payload, level: 99 },
      });
    } catch {
      duplicateRejected = true;
    }
    const readState = () =>
      store.transact(
        "readonly",
        (tx: IDBTransaction, result: (value: unknown) => void) => {
          const request = tx.objectStore("state").get(payload.id);
          request.onsuccess = () => result(request.result);
        },
      );
    const before = await readState();
    const replacement = {
      ...entry,
      mutationId: crypto.randomUUID(),
      baseRevision: 3,
      payload: { ...payload, revision: 3 },
    };
    let pendingRejected = false;
    try {
      await store.replaceConflict(entry.mutationId, replacement, entry);
    } catch {
      pendingRejected = true;
    }
    await store.settle((await store.entries())[0], {
      status: "conflict",
      httpStatus: 409,
    });
    const conflict = (await store.entries())[0];
    // A second connection models another tab committing after review but
    // before the first tab finishes its lease request.
    const other = await openLocal("atomicity-test");
    const changed = { ...conflict, payload: { ...payload, level: 99 } };
    await other.transact("readwrite", (tx: IDBTransaction) => {
      tx.objectStore("outbox").put(changed);
      tx.objectStore("state").put({
        resourceId: payload.id,
        payload: changed.payload,
        status: "conflict",
      });
    });
    let changedRejected = false;
    try {
      await store.replaceConflict(entry.mutationId, replacement, conflict);
    } catch {
      changedRejected = true;
    }
    const preservedEntries = await other.entries();
    const preservedState = await readState();
    other.close();
    await store.replaceConflict(
      entry.mutationId,
      replacement,
      preservedEntries[0],
    );
    const after = await readState();
    const entries = await store.entries();
    let staleRejected = false;
    try {
      await store.replaceConflict(
        entry.mutationId,
        { ...replacement, mutationId: crypto.randomUUID() },
        conflict,
      );
    } catch {
      staleRejected = true;
    }
    // A newer shell can change only the payload contract while retaining the
    // same IDB and mutation versions. The older shell must leave both stores
    // untouched without interpreting the new payload as corrupt data.
    const future = {
      ...entries[0],
      payload: { ...entries[0].payload, schemaVersion: 2 },
    };
    await store.transact("readwrite", (tx: IDBTransaction) => {
      tx.objectStore("outbox").put(future);
    });
    let futureFlushRejected = false;
    let futureEnqueueRejected = false;
    let futureReadRejected = false;
    let sends = 0;
    try {
      await flush(store, async () => {
        sends++;
        return new Response(null, { status: 503 });
      });
    } catch {
      futureFlushRejected = true;
    }
    try {
      await store.enqueue({ ...entry, mutationId: crypto.randomUUID() });
    } catch {
      futureEnqueueRejected = true;
    }
    try {
      await store.entries();
    } catch {
      futureReadRejected = true;
    }
    // Inspect preserved bytes without asking the old shell to interpret them.
    const futureEntries = await new Promise((resolve, reject) => {
      const tx = store.db.transaction("outbox", "readonly");
      const request = tx.objectStore("outbox").getAll();
      tx.oncomplete = () => resolve(request.result);
      tx.onerror = tx.onabort = () => reject(tx.error);
    });
    const futureState = await readState();
    // A different release can drain the queue but retain its newer state.
    // Recheck under the transaction lock, even on an already-open connection.
    const newer = await openLocal("atomicity-test");
    // A missing queue must not let a later edit replace an unsent state.
    const orphan = { resourceId: payload.id, payload, status: "pending" };
    await newer.transact("readwrite", (tx: IDBTransaction) => {
      tx.objectStore("outbox").clear();
      tx.objectStore("state").put(orphan);
    });
    let orphanEnqueueRejected = false;
    try {
      await store.enqueue({
        ...entry,
        mutationId: crypto.randomUUID(),
        payload: { ...payload, level: 51 },
      });
    } catch {
      orphanEnqueueRejected = true;
    }
    const orphanAfter = await new Promise((resolve, reject) => {
      const tx = newer.db.transaction(["state", "outbox"], "readonly");
      const state = tx.objectStore("state").getAll();
      const outbox = tx.objectStore("outbox").getAll();
      tx.oncomplete = () =>
        resolve({ state: state.result, outbox: outbox.result });
      tx.onerror = tx.onabort = () => reject(tx.error);
    });
    const upgradedState = {
      resourceId: payload.id,
      payload: { ...payload, schemaVersion: 2 },
      status: "synced",
    };
    await newer.transact("readwrite", (tx: IDBTransaction) => {
      tx.objectStore("outbox").clear();
      tx.objectStore("state").put(upgradedState);
    });
    let stateFlushRejected = false;
    let stateEnqueueRejected = false;
    try {
      await flush(store, async () => {
        sends++;
        return new Response(null, { status: 503 });
      });
    } catch {
      stateFlushRejected = true;
    }
    try {
      await store.enqueue({ ...entry, mutationId: crypto.randomUUID() });
    } catch {
      stateEnqueueRejected = true;
    }
    const rawState = await new Promise((resolve, reject) => {
      const tx = newer.db.transaction(["state", "outbox"], "readonly");
      const state = tx.objectStore("state").getAll();
      const outbox = tx.objectStore("outbox").getAll();
      tx.oncomplete = () =>
        resolve({ state: state.result, outbox: outbox.result });
      tx.onerror = tx.onabort = () => reject(tx.error);
    });
    newer.close();
    store.close();
    return {
      orphanEnqueueRejected,
      orphanAfter,
      orphan,
      stateFlushRejected,
      stateEnqueueRejected,
      rawState,
      upgradedState,
      futureFlushRejected,
      futureEnqueueRejected,
      futureReadRejected,
      sends,
      future,
      futureEntries,
      futureState,
      duplicateRejected,
      pendingRejected,
      staleRejected,
      changedRejected,
      preservedEntries,
      preservedState,
      changed,
      before,
      after,
      entries,
      replacement,
    };
  }, build);
  expect(result.duplicateRejected).toBe(true);
  expect(result.pendingRejected).toBe(true);
  expect(result.staleRejected).toBe(true);
  expect(result.changedRejected).toBe(true);
  expect(result.preservedEntries).toEqual([result.changed]);
  expect(result.preservedState).toEqual({
    resourceId: build.id,
    payload: result.changed.payload,
    status: "conflict",
  });
  expect(result.before.payload).toEqual(build);
  expect(result.after.payload.revision).toBe(3);
  expect(result.entries).toHaveLength(1);
  expect(result.entries[0].mutationId).toBe(result.replacement.mutationId);
  expect(result.futureFlushRejected).toBe(true);
  expect(result.futureEnqueueRejected).toBe(true);
  expect(result.futureReadRejected).toBe(true);
  expect(result.sends).toBe(0);
  expect(result.futureEntries).toEqual([result.future]);
  expect(result.futureState).toEqual(result.after);
  expect(result.orphanEnqueueRejected).toBe(true);
  expect(result.orphanAfter).toEqual({ state: [result.orphan], outbox: [] });
  expect(result.stateFlushRejected).toBe(true);
  expect(result.stateEnqueueRejected).toBe(true);
  expect(result.rawState).toEqual({
    state: [result.upgradedState],
    outbox: [],
  });
});

test("ビルドした画面がJavaScriptエラーなく起動する", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const response = await page.goto("/");
  await page
    .getByRole("navigation", { name: "機能切り替え" })
    .getByRole("button", { name: "データ管理", exact: true })
    .click();
  expect(response?.status()).toBe(200);
  await expect(page).toHaveTitle("PokéCiel");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("PokéCiel");
  await expect(
    page.getByText(
      "承認済みアカウントでログインすると自由計算を利用できます。",
      { exact: false },
    ),
  ).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute("lang", "ja");
  await page.reload();
  await page
    .getByRole("navigation", { name: "機能切り替え" })
    .getByRole("button", { name: "データ管理", exact: true })
    .click();
  await expect(page.getByRole("main")).toBeVisible();
  expect(errors).toEqual([]);
});

test("同期競合を表示し利用者切替で未同期情報を隔離する", async ({ page }) => {
  let owner = "alice";
  let sends = 0;
  await page.route("**/api/me", (route) =>
    route.fulfill({ json: { id: owner } }),
  );
  await page.route("**/api/sync", (route) => {
    sends++;
    return route.fulfill({
      status: 409,
      json: { code: "conflict", revision: 1 },
    });
  });
  await page.route(`**/api/resources/${build.id}`, (route) =>
    route.fulfill({
      json: {
        resourceId: build.id,
        revision: 1,
        payload: { ...build, revision: 1 },
      },
    }),
  );
  await page.route(`**/api/resources/${build.id}/lease`, (route) =>
    route.fulfill({ status: 409, json: { code: "conflict" } }),
  );
  await page.goto("/");
  await page
    .getByRole("navigation", { name: "機能切り替え" })
    .getByRole("button", { name: "データ管理", exact: true })
    .click();
  await expect(page.getByLabel("保存と同期")).toContainText("未同期 0 件");
  const mutation = {
    schemaVersion: 1,
    resourceId: build.id,
    baseRevision: 0,
    mutationId: "12345678-1234-4123-8123-123456789abc",
    leaseToken: "22345678-1234-4123-8123-123456789abc",
    payload: build,
    status: "pending",
    attempts: 0,
    nextAttemptAt: 0,
  };
  await page.evaluate(async (entry) => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open("poke-ciel-v1:alice", 1);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(["state", "outbox"], "readwrite");
      tx.objectStore("state").put({
        resourceId: entry.resourceId,
        payload: entry.payload,
        status: "pending",
      });
      tx.objectStore("outbox").add(entry);
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error);
    });
    db.close();
    window.dispatchEvent(new Event("online"));
  }, mutation);
  await expect(page.getByLabel("保存と同期")).toContainText("競合 1 件");
  expect(sends).toBe(1);
  await page.getByRole("button", { name: "最新版と比較" }).click();
  await expect(
    page.getByText("サーバー revision 1 / 保存中", { exact: true }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "修正した内容を比較した版へ再送" })
    .click();
  await expect(page.getByLabel("保存と同期")).toContainText(
    "入力または競合状態を確認し、再比較してください。",
  );
  await expect(page.getByLabel("保存と同期")).toContainText("競合 1 件");
  expect(sends).toBe(1);
  owner = "bob";
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect(page.getByLabel("保存と同期")).not.toContainText("競合 1 件");
  await expect(
    page.getByText("サーバー revision 1 / 保存中", { exact: true }),
  ).not.toBeVisible();
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect(page.getByLabel("保存と同期")).toContainText("未同期 0 件");
  expect(sends).toBe(1);
});

test("認証UIは招待を案内し不正なOAuth遷移先を拒否する", async ({ page }) => {
  await page.route("**/api/me", (route) =>
    route.fulfill({ status: 401, json: { code: "unauthenticated" } }),
  );
  await page.route("**/api/auth/sign-in/social", async (route) => {
    expect(route.request().postDataJSON()).toEqual({
      provider: "discord",
      callbackURL: "/",
    });
    await route.fulfill({ json: { url: "https://untrusted.invalid/" } });
  });
  await page.goto("/");
  await page
    .getByRole("navigation", { name: "機能切り替え" })
    .getByRole("button", { name: "データ管理", exact: true })
    .click();
  await expect(page.getByText("招待と管理者の承認が必要です。")).toBeVisible();
  await page.getByRole("button", { name: "Discordでログイン" }).click();
  await expect(page.getByRole("alert")).toContainText(
    "認証操作を完了できませんでした",
  );
  await expect(page).toHaveURL("http://127.0.0.1:45173/");
});

test("ログアウトはサーバー応答前に端末を隔離し再接続で再開しない", async ({
  page,
}) => {
  await page.route("**/api/me", (route) =>
    route.fulfill({ json: { id: "alice" } }),
  );
  await page.route("**/api/auth/sign-out", (route) =>
    route.fulfill({ status: 503, json: { code: "unavailable" } }),
  );
  await page.goto("/");
  await page
    .getByRole("navigation", { name: "機能切り替え" })
    .getByRole("button", { name: "データ管理", exact: true })
    .click();
  await expect(page.getByLabel("保存と同期")).toContainText("未同期 0 件");
  await page.getByRole("button", { name: "ログアウト" }).click();
  await expect(page.getByRole("alert")).toContainText(
    "認証操作を完了できませんでした",
  );
  await expect(page.getByLabel("保存と同期")).not.toContainText("未同期 0 件");
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect(page.getByLabel("保存と同期")).toContainText(
    "同期には承認済みアカウント",
  );
});

test("PWA keeps the cached shell offline and never caches authenticated API responses", async ({
  page,
  context,
}) => {
  await page.goto("/");
  await page
    .getByRole("navigation", { name: "機能切り替え" })
    .getByRole("button", { name: "データ管理", exact: true })
    .click();
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null);
  const cacheKeys = await page.evaluate(async () => {
    const keys = await caches.keys();
    const paths = [];
    for (const key of keys) {
      const cache = await caches.open(key);
      for (const request of await cache.keys())
        paths.push(new URL(request.url).pathname);
    }
    return paths;
  });
  expect(cacheKeys).toContain("/");
  expect(cacheKeys.some((path) => path.startsWith("/api/"))).toBe(false);
  await context.setOffline(true);
  await page.reload();
  await page
    .getByRole("navigation", { name: "機能切り替え" })
    .getByRole("button", { name: "データ管理", exact: true })
    .click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("PokéCiel");
  await expect(page.getByRole("status")).toContainText("オフラインです");
  await context.setOffline(false);
  await expect(page.getByRole("status")).toContainText("オンラインです");
});

test("同期確認の待機と失敗中は前回の更新許可を再利用しない", async ({
  page,
}) => {
  let checking = false;
  let release: () => void = () => {};
  const response = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/api/me", async (route) => {
    if (checking) {
      await response;
      await route.fulfill({ status: 503, json: { code: "unavailable" } });
    } else await route.fulfill({ json: { id: "alice" } });
  });
  await page.addInitScript(() => {
    const container = Object.assign(new EventTarget(), {
      controller: {},
      register: async () =>
        Object.assign(new EventTarget(), {
          waiting: Object.assign(new EventTarget(), { postMessage() {} }),
        }),
    });
    Object.defineProperty(navigator, "serviceWorker", { value: container });
  });
  await page.goto("/");
  await page
    .getByRole("navigation", { name: "機能切り替え" })
    .getByRole("button", { name: "データ管理", exact: true })
    .click();
  const apply = page.getByRole("button", { name: "保存を終えて更新を適用" });
  await expect(apply).toBeEnabled();
  checking = true;
  await Promise.all([
    page.waitForRequest("**/api/me"),
    page.evaluate(() => window.dispatchEvent(new Event("online"))),
  ]);
  await expect(apply).toBeDisabled();
  release();
  await expect(page.getByLabel("保存と同期")).toContainText(
    "同期の接続を確認できません。",
  );
  await expect(apply).toBeDisabled();
  checking = false;
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect(apply).toBeEnabled();
});

test("PWA更新lockは既存タブを保護し更新中の新規タブの同期を待たせる", async ({
  page,
  context,
}) => {
  await context.route("**/api/me", (route) =>
    route.fulfill({ json: { id: "update-lock-test" } }),
  );
  await context.addInitScript(() => {
    const container = new EventTarget();
    const waiting = Object.assign(new EventTarget(), {
      postMessage() {
        const { dataset } = document.documentElement;
        dataset.activationRequested = String(
          Number(dataset.activationRequested ?? 0) + 1,
        );
      },
    });
    window.addEventListener("test-update-failure", () => {
      const event = new Event("message");
      Object.defineProperties(event, {
        source: { value: waiting },
        data: { value: { type: "activation-failed" } },
      });
      container.dispatchEvent(event);
    });
    Object.assign(container, {
      controller: {},
      register: async () => Object.assign(new EventTarget(), { waiting }),
    });
    Object.defineProperty(navigator, "serviceWorker", { value: container });
  });
  await page.goto("/");
  await page
    .getByRole("navigation", { name: "機能切り替え" })
    .getByRole("button", { name: "データ管理", exact: true })
    .click();
  const other = await context.newPage();
  await other.goto("/");
  await expect(other.getByRole("heading", { level: 1 })).toBeVisible();
  const apply = page.getByRole("button", { name: "保存を終えて更新を適用" });
  await expect(apply).toBeEnabled();
  await apply.click();
  await expect(page.getByText(/Web Locksが利用できない場合/)).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.dataset.activationRequested,
    ),
  ).toBeUndefined();
  await other.close();
  await expect(apply).toBeEnabled();
  await apply.click();
  await expect(page.locator("html")).toHaveAttribute(
    "data-activation-requested",
    "1",
  );
  await expect(page.getByLabel("保存と同期")).toHaveCount(0);
  const opening = await context.newPage();
  let identityRequests = 0;
  opening.on("request", (request) => {
    if (new URL(request.url()).pathname === "/api/me") identityRequests++;
  });
  await opening.goto("/");
  await expect(opening.getByRole("heading", { level: 1 })).toHaveCount(0);
  expect(identityRequests).toBe(0);
  await page.evaluate(() =>
    window.dispatchEvent(new Event("test-update-failure")),
  );
  await expect(opening.getByRole("heading", { level: 1 })).toBeVisible();
  await expect(page.getByLabel("保存と同期")).toBeVisible();
  await expect(
    page.getByText("更新を適用できませんでした。もう一度お試しください。"),
  ).toBeVisible();
  await opening.close();
  // Once approval was sent, a timeout cannot prove activation was cancelled.
  // Keep both private execution and newly opened tabs stopped until reload.
  await page.clock.install();
  await expect(apply).toBeEnabled();
  await apply.click();
  await expect(page.getByLabel("保存と同期")).toHaveCount(0);
  await expect(page.locator("html")).toHaveAttribute(
    "data-activation-requested",
    "2",
  );
  await page.clock.fastForward(10001);
  await expect(
    page.getByText(
      "更新の応答を確認できませんでした。再読込して確認してください。",
    ),
  ).toBeVisible();
  await expect(apply).toBeDisabled();
  await page.evaluate(() =>
    window.dispatchEvent(new Event("test-update-failure")),
  );
  await expect(page.getByLabel("保存と同期")).toHaveCount(0);
  const afterTimeout = await context.newPage();
  await afterTimeout.goto("/");
  await expect(afterTimeout.getByRole("heading", { level: 1 })).toHaveCount(0);
  await page.close();
  await expect(afterTimeout.getByRole("heading", { level: 1 })).toBeVisible();
  await afterTimeout.close();
});

test("PWA更新拒否を表示し他タブを閉じた後に再試行できる", async ({ page }) => {
  await page.route("**/api/me", (route) =>
    route.fulfill({ json: { id: "alice" } }),
  );
  await page.addInitScript(() => {
    const container = new EventTarget();
    let attempts = 0;
    const waiting = Object.assign(new EventTarget(), {
      postMessage() {
        attempts++;
        // The second attempt simulates a worker-side failure after the other
        // tab closed. Both replies must release the pending UI state.
        const event = new Event("message");
        Object.defineProperties(event, {
          source: { value: waiting },
          data: {
            value: {
              type: attempts === 1 ? "activation-blocked" : "activation-failed",
            },
          },
        });
        container.dispatchEvent(event);
      },
    });
    const registration = Object.assign(new EventTarget(), { waiting });
    Object.assign(container, {
      controller: {},
      register: async () => registration,
    });
    Object.defineProperty(navigator, "serviceWorker", { value: container });
  });
  await page.goto("/");
  await page
    .getByRole("navigation", { name: "機能切り替え" })
    .getByRole("button", { name: "データ管理", exact: true })
    .click();
  const apply = page.getByRole("button", { name: "保存を終えて更新を適用" });
  await expect(apply).toBeEnabled();
  await apply.click();
  await expect(
    page.getByText("他のタブを閉じてから、もう一度更新を適用してください。"),
  ).toBeVisible();
  await expect(apply).toBeEnabled();
  await apply.click();
  await expect(
    page.getByText("更新を適用できませんでした。もう一度お試しください。"),
  ).toBeVisible();
  await expect(apply).toBeEnabled();
});
