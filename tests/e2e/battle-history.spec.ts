import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { expect, type Page, type Route, test } from "@playwright/test";
import {
  finishBattle,
  prepareBattle,
  setOpponent,
} from "../../packages/domain/src/battle";
import {
  buildSchema,
  individualSchema,
  partySchema,
  uuidSchema,
} from "../../packages/domain/src/index";
import { encode } from "../../packages/master/src/catalog.mjs";
import { normalizeSynthetic } from "../../packages/meta/src/index";
import { battleResource } from "../fixtures/battle-resource.mjs";
import { historyAnalysisBattles } from "../fixtures/history-analysis.mjs";
import rawCatalog from "../fixtures/m04-catalog.json";
import { mockOwner, switchWorkspace } from "./helpers/workspace";

const owner = "poke-ciel-private-trial";
const url = String(process.env.PC_TRIAL_URL);
const payload = finishBattle(
  setOpponent(battleResource(), 5, "ditto", crypto.randomUUID()),
  {
    outcome: "win",
    reason: "",
    tags: ["初戦"],
    memo: "本人メモ",
    finishedAt: "2026-12-06T01:00:00.000Z",
  },
);
const items = [{ resourceId: payload.id, revision: payload.revision, payload }];

function catalogAt(version: string) {
  const value = structuredClone(rawCatalog);
  value.dataVersion = version;
  value.master.dataVersion = version;
  value.sha256 = createHash("sha256")
    .update(encode(value.master))
    .digest("hex");
  return value;
}

function historyBattle(version: string, engineVersion = "m02-v2") {
  const versions = {
    rulesetId: "synthetic",
    dataVersion: version,
    engineVersion,
  };
  const build = buildSchema.parse({
    schemaVersion: 1,
    revision: 0,
    id: crypto.randomUUID(),
    speciesId: "alpha",
    level: 50,
    stats: { hp: 0, atk: 0, def: 0, spa: 0, spd: 0, spe: 0 },
    statPoints: { hp: 0, atk: 0, def: 0, spa: 0, spd: 0, spe: 0 },
    natureId: "hardy",
    abilityId: "pressure",
    itemId: null,
    moves: ["tackle"],
  });
  const party = partySchema.parse({
    schemaVersion: 1,
    revision: 0,
    kind: "party",
    id: crypto.randomUUID(),
    name: "履歴比較",
    ...versions,
    slots: [build.id, null, null, null, null, null],
  });
  const individual = individualSchema.parse({
    schemaVersion: 1,
    revision: build.revision,
    id: build.id,
    kind: "individual",
    build,
    memo: "",
    boxId: null,
  });
  return finishBattle(
    setOpponent(
      prepareBattle(
        party,
        [individual],
        versions,
        () => ({ status: "legal", reasons: [] }),
        {
          id: crypto.randomUUID(),
          startedAt: "2026-12-06T00:00:00.000Z",
          nextPokemonId: () => crypto.randomUUID(),
        },
      ),
      0,
      "beta",
      crypto.randomUUID(),
    ),
    {
      outcome: "win",
      reason: "",
      tags: ["比較"],
      memo: "版比較メモ",
      finishedAt: "2026-12-06T01:00:00.000Z",
    },
  );
}

function historyFlowFixture() {
  const versions = {
    rulesetId: "synthetic",
    dataVersion: rawCatalog.dataVersion,
    engineVersion: "m02-v2",
  };
  const alphaId = crypto.randomUUID();
  const alpha = individualSchema.parse({
    schemaVersion: 1,
    revision: 0,
    id: alphaId,
    kind: "individual",
    build: {
      schemaVersion: 1,
      revision: 0,
      id: alphaId,
      speciesId: "alpha",
      level: 50,
      stats: { hp: 0, atk: 0, def: 0, spa: 0, spd: 0, spe: 0 },
      statPoints: { hp: 0, atk: 0, def: 0, spa: 0, spd: 0, spe: 0 },
      natureId: "hardy",
      abilityId: "pressure",
      itemId: null,
      moves: ["tackle"],
    },
    memo: "alpha原本",
    boxId: null,
  });
  const betaId = crypto.randomUUID();
  const beta = individualSchema.parse({
    ...alpha,
    id: betaId,
    build: { ...alpha.build, id: betaId, speciesId: "beta" },
    memo: "beta原本",
  });
  const party = partySchema.parse({
    schemaVersion: 1,
    revision: 7,
    kind: "party",
    id: crypto.randomUUID(),
    name: "選出順と履歴の構築",
    ...versions,
    slots: [alpha.id, beta.id, null, null, null, null],
  });
  return { party, individuals: [alpha, beta] };
}

const analysisItems = historyAnalysisBattles().map((payload) => ({
  resourceId: payload.id,
  revision: payload.revision,
  payload,
}));

function staleMeta(speciesId: string) {
  return {
    status: "stale",
    version: "a".repeat(64),
    data: normalizeSynthetic(
      {
        showdownId: speciesId,
        format: "Singles",
        season: "Current",
        date: "2026-12-06",
        rows: [
          {
            category: "move",
            name: "syntheticmove",
            rank: 1,
            percentage: "",
            percentage_value: null,
          },
        ],
      },
      speciesId,
      {
        species: { [speciesId]: speciesId },
        move: { syntheticmove: "合成技" },
        held_item: {},
        ability: {},
        stat_alignment: {},
        teammate: {},
      },
      Date.parse("2026-12-06T00:00:00.000Z"),
    ),
  };
}

async function openHistory(page: Page) {
  await page.goto(url);
  await switchWorkspace(page, "対戦履歴");
  return page.locator("#workspace-history");
}

async function mockWaitingServiceWorker(page: Page) {
  await page.addInitScript(() => {
    const waiting = Object.assign(new EventTarget(), { postMessage() {} });
    const registration = Object.assign(new EventTarget(), { waiting });
    const container = Object.assign(new EventTarget(), {
      controller: {},
      register: async () => registration,
    });
    Object.defineProperty(navigator, "serviceWorker", { value: container });
  });
}

test.beforeEach(async ({ page }) => {
  await mockOwner(page, owner);
});

test("選出順・対戦終了・本人履歴・原本保持を一連で確認する", async ({
  page,
}) => {
  const { party, individuals } = historyFlowFixture();
  const unfinished = battleResource();
  const sources = [party, ...individuals];
  const beforeStart = structuredClone({ party, individuals });
  const source = (id: string) => sources.find((item) => item.id === id);
  const item = (payload: { id: string; revision: number }) => ({
    resourceId: payload.id,
    revision: payload.revision,
    payload,
  });
  const writes: string[] = [];
  let cloudBattle: ReturnType<typeof prepareBattle> | null = null;
  const readBattle = () => cloudBattle;
  let historyGets = 0;

  await page.route(
    "https://raw.githubusercontent.com/PokeAPI/sprites/**",
    (route) => route.fulfill({ status: 404 }),
  );

  page.on("request", (request) => {
    if (["GET", "HEAD", "OPTIONS"].includes(request.method())) return;
    const path = new URL(request.url()).pathname;
    const id = path.startsWith("/api/resources/")
      ? (path.split("/")[3] ?? "")
      : "";
    const syncId =
      path === "/api/sync" ? request.postDataJSON()?.resourceId : "";
    const createdId =
      path === "/api/resources" ? request.postDataJSON()?.id : "";
    if (source(id) || source(syncId) || source(createdId))
      writes.push(`${request.method()} ${path}`);
  });

  await page.route("**/api/catalog**", (route) =>
    route.fulfill({ json: rawCatalog }),
  );
  await page.route("**/api/resources**", (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname;
    const id = path.split("/")[3] ?? "";
    if (request.method() === "POST" && path.endsWith("/lease"))
      return route.fulfill({
        json: { token: "10000000-0000-4000-8000-000000000002" },
      });
    if (request.method() === "POST" && path === "/api/resources") {
      const payload = request.postDataJSON() as ReturnType<
        typeof prepareBattle
      >;
      cloudBattle = structuredClone(payload);
      return route.fulfill({
        status: 201,
        json: { resourceId: payload.id, revision: payload.revision },
      });
    }
    if (request.method() === "GET" && path === "/api/resources") {
      expect(request.headers()["x-expected-owner"]).toBe(owner);
      if (url.searchParams.get("kind") === "party")
        return route.fulfill({
          json: { items: [item(party)], nextCursor: null },
        });
      if (url.searchParams.get("kind") === "battle") {
        historyGets++;
        if (historyGets === 1) return route.fulfill({ status: 503, json: {} });
        return route.fulfill({
          json: {
            items: cloudBattle ? [item(unfinished), item(cloudBattle)] : [],
            nextCursor: null,
          },
        });
      }
      return route.fulfill({ status: 404, json: {} });
    }
    const payload = id === cloudBattle?.id ? cloudBattle : source(id);
    if (request.method() === "GET" && payload)
      return route.fulfill({ json: item(payload) });
    return route.fulfill({ status: 404, json: {} });
  });
  await page.route("**/api/temporary/**", (route) =>
    route.fulfill({ status: 404 }),
  );
  await page.route("**/api/sync", (route) => {
    const input = route.request().postDataJSON() as {
      resourceId: string;
      baseRevision: number;
      payload: ReturnType<typeof prepareBattle>;
    };
    if (!cloudBattle) throw new Error("Missing battle before sync");
    expect(input.resourceId).toBe(cloudBattle.id);
    expect(input.payload.id).toBe(cloudBattle.id);
    cloudBattle = { ...input.payload, revision: input.baseRevision + 1 };
    return route.fulfill({
      json: { resourceId: cloudBattle.id, revision: cloudBattle.revision },
    });
  });

  await page.goto(url);
  const workspace = page.getByRole("region", { name: "対戦ワークスペース" });
  await workspace
    .getByRole("button", { name: "構築一覧を更新", exact: true })
    .click();
  await workspace
    .getByRole("combobox", {
      name: "保存済み構築",
      exact: true,
    })
    .selectOption(party.id);
  await workspace.getByRole("button", { name: "開く", exact: true }).click();
  const editor = workspace.getByRole("region", {
    name: "対戦編集",
    exact: true,
  });

  const own = workspace.getByRole("region", { name: "自分の6枠" });
  const selections = own.getByRole("combobox", {
    name: "選出",
    exact: true,
  });
  const orders = own.getByRole("combobox", {
    name: "選出順",
    exact: true,
  });
  await selections.nth(0).selectOption("selected");
  await orders.nth(0).selectOption("2");
  await selections.nth(1).selectOption("selected");
  await orders.nth(1).selectOption("1");
  const opponent = workspace.getByRole("region", {
    name: "相手の6枠",
    exact: true,
  });
  await opponent
    .getByRole("combobox", { name: "相手枠1", exact: true })
    .first()
    .selectOption("beta");

  const selectionSummary = workspace.getByText(
    "先発: 試験乙 / 選出順: 1. 試験乙、2. 試験甲",
    { exact: true },
  );
  await expect(editor).toHaveAttribute("data-phase", "preparing");
  await expect(selectionSummary).toBeVisible();

  await workspace
    .getByRole("button", { name: "対戦開始", exact: true })
    .click();
  await expect(editor).toHaveAttribute("data-phase", "active");
  await expect(selectionSummary).toBeVisible();

  const reason = "選出順の境界確認";
  const tags = ["回帰試験", "選出順"];
  const memo = "本人履歴で保持するメモ";
  await workspace
    .getByRole("combobox", { name: "勝敗", exact: true })
    .selectOption("win");
  await workspace.getByLabel("理由", { exact: true }).fill(reason);
  await workspace
    .getByLabel("タグ（カンマ区切り）", { exact: true })
    .fill(tags.join(","));
  await workspace
    .getByRole("textbox", { name: "メモ", exact: true })
    .fill(memo);
  page.once("dialog", (dialog) => void dialog.accept());
  await workspace
    .getByRole("button", { name: "結果を保存して終了", exact: true })
    .click();
  await expect(editor).toHaveAttribute("data-phase", "finished");
  const savedOwn = workspace.getByRole("region", {
    name: "保存した自分の構築",
    exact: true,
  });
  await expect(savedOwn.locator("p")).toContainText([
    "試験甲",
    "選出: 選出（2番目）",
    "試験乙",
    "選出: 選出（1番目）",
  ]);
  await expect(workspace).toContainText(`終了: 勝ち / ${reason} / ${memo}`);
  await expect(workspace).toContainText("タグ: 回帰試験、選出順");
  await expect
    .poll(() => cloudBattle?.status, { timeout: 20000 })
    .toBe("finished");
  const finishedBeforeHistory = structuredClone(cloudBattle);

  await switchWorkspace(page, "対戦履歴");
  const history = page.locator("#workspace-history");
  await expect(history.getByRole("alert")).toHaveText(
    "対戦履歴を取得できません。画面を開き直してください。",
  );
  expect(historyGets).toBe(1);
  expect(writes).toEqual([]);
  expect(cloudBattle).toEqual(finishedBeforeHistory);

  await history.getByRole("button", { name: "履歴を検索" }).click();
  const finished = readBattle();
  if (!finished) throw new Error("Missing history battle");
  expect(finished).toMatchObject({
    status: "finished",
    partyId: party.id,
    partyRevision: 7,
    result: { outcome: "win", reason, tags, memo },
  });
  expect(finished.own.slice(0, 2).map((member) => member?.selection)).toEqual([
    { status: "selected", order: 2 },
    { status: "selected", order: 1 },
  ]);
  expect(finished.own[0]?.startBuild).toEqual(
    beforeStart.individuals[0]?.build,
  );
  expect(finished.own[1]?.startBuild).toEqual(
    beforeStart.individuals[1]?.build,
  );

  const details = history.locator("details");
  await expect(details).toHaveCount(1);
  await expect(details.locator("summary")).toHaveText(
    `${finished.startedAt} ・ 勝ち`,
  );
  await details.locator("summary").click();
  await expect(details.locator("p")).toHaveText([
    `終了：${finished.result?.finishedAt}（${reason}）`,
    `ルール：synthetic / 構築：${party.id}`,
    "自分：alpha・beta・不明・不明・不明・不明",
    "相手：beta・不明・不明・不明・不明・不明",
    "タグ：回帰試験、選出順",
    `メモ：${memo}`,
  ]);
  expect(historyGets).toBe(2);

  expect(writes).toEqual([]);
});

test("本人一覧を開始日時の両端と全条件で検索し詳細・空・入力エラーを区別する", async ({
  page,
}) => {
  let requests = 0;
  const writes: string[] = [];
  const importBodies: string[] = [];
  const importStatuses = [400, 503];
  const importedId = uuidSchema.parse(crypto.randomUUID());
  let holdImport = false;
  let releaseImport = () => {};
  let listed = items;
  page.on("request", (request) => {
    if (
      !["GET", "HEAD"].includes(request.method()) &&
      new URL(request.url()).pathname.startsWith("/api/")
    )
      writes.push(`${request.method()} ${request.url()}`);
  });
  await page.route("**/api/resources?kind=battle", (route) => {
    expect(route.request().headers()["x-expected-owner"]).toBe(owner);
    requests++;
    return route.fulfill({ json: { items: listed, nextCursor: null } });
  });
  await page.route("**/api/history/import", async (route) => {
    importBodies.push(route.request().postData() ?? "");
    if (holdImport) {
      holdImport = false;
      await new Promise<void>((resolve) => {
        releaseImport = () => resolve();
      });
    }
    const status = importStatuses.shift();
    if (status) return route.fulfill({ status, json: {} });
    expect(route.request().headers()["x-expected-owner"]).toBe(owner);
    listed = [
      ...items,
      {
        revision: payload.revision,
        resourceId: importedId,
        payload: { ...payload, id: importedId },
      },
    ];
    return route.fulfill({ json: { imported: 1, resourceIds: [importedId] } });
  });
  await mockWaitingServiceWorker(page);
  const view = await openHistory(page);
  const applyUpdate = page.getByRole("button", {
    name: "保存を終えて更新を適用",
  });
  await expect(applyUpdate).toBeEnabled();
  const search = view.getByText("履歴を検索");
  const summary = view.locator("summary");
  await expect(summary).toContainText(payload.startedAt);
  await view.getByLabel("下限").fill("2026-12-06T09:00:00+09:00");
  await view.getByLabel("上限").fill(payload.startedAt);
  await view.getByLabel("勝敗").selectOption("win");
  await view.getByLabel("構築UUID").fill(payload.partyId.toUpperCase());
  await view.getByLabel("相手の種族ID").fill("ditto");
  await view.getByLabel("ルールID").fill("test");
  await view.getByLabel("タグ").fill("初戦");
  await search.click();
  await summary.click();
  await expect(view.getByText("メモ：本人メモ")).toBeVisible();
  const downloadPromise = page.waitForEvent("download");
  await view.getByRole("button", { name: "CSVをダウンロード" }).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toBe("battle-history.csv");
  expect(await download.failure()).toBeNull();
  const jsonDownloadPromise = page.waitForEvent("download");
  await view.getByRole("button", { name: "JSONをダウンロード" }).click();
  const jsonDownload = await jsonDownloadPromise;
  expect(jsonDownload.suggestedFilename()).toBe("battle-history.json");
  expect(await jsonDownload.failure()).toBeNull();
  const jsonPath = await jsonDownload.path();
  if (jsonPath === null) throw new Error("JSON download path is unavailable");
  const downloadedJson = await readFile(jsonPath, "utf8");
  await view.getByLabel("履歴JSONファイル").setInputFiles(jsonPath);
  await expect(view.getByText("取込候補: 1件", { exact: true })).toBeVisible();
  await expect(applyUpdate).toBeDisabled();
  await expect(view.getByRole("button", { name: "取り込む" })).toBeEnabled();
  await view.getByRole("button", { name: "取消" }).click();
  await expect(view.getByText("取込候補: 1件", { exact: true })).toHaveCount(0);
  await expect(applyUpdate).toBeEnabled();
  expect(writes).toEqual([]);
  expect(importBodies).toEqual([]);
  await view.getByLabel("履歴JSONファイル").setInputFiles(jsonPath);
  await expect(view.getByText("取込候補: 1件", { exact: true })).toBeVisible();
  await expect(applyUpdate).toBeDisabled();
  holdImport = true;
  await view.getByRole("button", { name: "取り込む" }).click();
  await expect.poll(() => importBodies.length).toBe(1);
  await expect(view.getByRole("button", { name: "取り込む" })).toBeDisabled();
  await expect(view.getByText("取込候補: 1件", { exact: true })).toBeVisible();
  await expect(applyUpdate).toBeDisabled();
  releaseImport();
  await expect(
    view.getByRole("alert").filter({
      hasText: "履歴JSONを取り込めませんでした。候補は保持しています。",
    }),
  ).toBeVisible();
  await expect(view.getByText("取込候補: 1件", { exact: true })).toBeVisible();
  await expect(view.getByRole("button", { name: "取り込む" })).toBeEnabled();
  await expect(applyUpdate).toBeDisabled();
  expect(requests).toBe(2);
  expect(importBodies).toEqual([downloadedJson]);
  expect(writes).toHaveLength(1);
  expect(writes[0]).toContain("/api/history/import");
  await view.getByRole("button", { name: "取り込む" }).click();
  await expect(
    view.getByRole("alert").filter({
      hasText: "履歴JSONの保存結果を確認できませんでした。",
    }),
  ).toBeVisible();
  await expect(view.getByText("取込候補: 1件", { exact: true })).toBeVisible();
  await expect(view.getByRole("button", { name: "取り込む" })).toBeDisabled();
  await expect(view.getByLabel("履歴JSONファイル")).toBeDisabled();
  await expect(applyUpdate).toBeDisabled();
  await view.getByRole("checkbox").check();
  await expect(view.getByRole("button", { name: "取り込む" })).toBeEnabled();
  await view.getByRole("button", { name: "取り込む" }).click();
  await expect(view.getByText("取込候補: 1件", { exact: true })).toHaveCount(0);
  await expect(view.getByRole("alert")).toHaveCount(0);
  await expect(applyUpdate).toBeEnabled();
  await expect.poll(() => requests).toBe(3);
  await expect(summary).toHaveCount(2);
  expect(importBodies).toEqual([
    downloadedJson,
    downloadedJson,
    downloadedJson,
  ]);
  expect(writes).toHaveLength(3);
  expect(writes.every((value) => value.includes("/api/history/import"))).toBe(
    true,
  );
  await view.getByLabel("下限").clear();
  await view.getByLabel("上限").clear();
  const mismatches = [
    ["下限", "2026-12-06T00:00:00.001Z"],
    ["上限", "2026-12-05T23:59:59.999Z"],
    ["構築UUID", crypto.randomUUID()],
    ["相手の種族ID", "mew"],
    ["ルールID", "other"],
    ["タグ", "初"],
    ["勝敗", "loss"],
  ] as const;
  for (const [label, value] of mismatches) {
    const input = view.getByLabel(label);
    const change = (text: string) =>
      label === "勝敗" ? input.selectOption(text) : input.fill(text);
    const original = await input.inputValue();
    await change(value);
    await search.click();
    await expect(view.getByText(/終了した対戦はありません/)).toBeVisible();
    await change(original);
  }
  await view.getByLabel("下限").fill(payload.startedAt);
  await view.getByLabel("上限").fill("2026-12-05T23:59:59.999Z");
  await search.click();
  await expect(view.getByRole("alert")).toBeVisible();
  await view.getByLabel("履歴JSONファイル").setInputFiles(jsonPath);
  await expect(view.getByRole("button", { name: "取り込む" })).toBeDisabled();
  expect(requests).toBe(3 + mismatches.length);
});

test("本人の対戦分析を構築版で切り替え、記録なしと本人切替後の非表示を確認する", async ({
  page,
}) => {
  let currentOwner = owner;
  await page.route("**/api/me", (route) =>
    route.fulfill({ json: { id: currentOwner } }),
  );
  await page.route("**/api/resources?kind=battle", (route) => {
    const requestOwner = route.request().headers()["x-expected-owner"];
    expect(requestOwner).toBe(currentOwner);
    return route.fulfill({
      json: {
        items: requestOwner === owner ? analysisItems : [],
        nextCursor: null,
      },
    });
  });
  const history = await openHistory(page);
  await history.getByRole("button", { name: "履歴を検索" }).click();
  const analysis = history.getByRole("region", {
    name: "本人の対戦分析",
    exact: true,
  });
  await expect(analysis).toBeVisible();
  const version = analysis.getByLabel("構築版", { exact: true });
  await expect(version.locator("option")).toHaveCount(2);
  await expect(analysis).toContainText(/勝率[\s\S]*50(?:\.0+)?%/);
  await expect(analysis).toContainText(/選出率[\s\S]*50(?:\.0+)?%/);
  const encounters = analysis.getByRole("region", {
    name: "遭遇結果",
    exact: true,
  });
  for (const speciesId of [
    "bulbasaur",
    "charizard",
    "mew",
    "pikachu",
    "snorlax",
    "squirtle",
  ]) {
    await expect(encounters).toContainText(speciesId);
  }
  await expect(encounters).toContainText("2件");
  await expect(encounters).not.toContainText("mewtwo");
  await version.selectOption({ index: 1 });
  await expect(analysis).toContainText(/勝率[\s\S]*記録なし/);
  await expect(analysis).toContainText(/選出率[\s\S]*100(?:\.0+)?%/);
  await expect(encounters).toContainText("2件");
  await expect(encounters).not.toContainText("mewtwo");
  await history.locator("summary").first().click();
  await expect(
    history.locator("details[open]").getByText("メモ：分析メモ"),
  ).toBeVisible();

  currentOwner = "other-analysis-owner";
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect(page.locator("#workspace-history")).toHaveCount(0);
  await expect(
    page.getByRole("region", { name: "本人の対戦分析", exact: true }),
  ).toHaveCount(0);
  await expect(page.getByText("メモ：分析メモ")).toHaveCount(0);
  await expect(
    page.getByText("本人確認ができるまで対戦履歴は表示されません。"),
  ).toBeVisible();
});

test("履歴の本人分析は環境統計の旧版・欠損・利用不可でも保持される", async ({
  page,
}) => {
  const metaRequests: string[] = [];
  await page.route("**/api/meta?*", (route) => {
    const speciesId = new URL(route.request().url()).searchParams.get(
      "speciesId",
    );
    if (!speciesId) return route.fulfill({ status: 400, json: {} });
    metaRequests.push(speciesId);
    if (speciesId === "own2") return route.fulfill({ status: 503, json: {} });
    return route.fulfill({ json: staleMeta(speciesId) });
  });
  await page.route("**/api/resources?kind=battle", (route) =>
    route.fulfill({
      json: { items: analysisItems, nextCursor: null },
    }),
  );
  const history = await openHistory(page);
  await history.getByRole("button", { name: "履歴を検索" }).click();
  const analysis = history.getByRole("region", {
    name: "本人の対戦分析",
    exact: true,
  });
  const environment = history.getByRole("region", {
    name: "最新環境との比較",
    exact: true,
  });
  const candidate = history.getByLabel("環境比較対象", { exact: true });
  await expect(analysis).toBeVisible();
  await expect(environment).toBeVisible();
  await expect(candidate.locator("option:checked")).toHaveText("第1枠: own1");
  await expect(candidate).toContainText("bulbasaur");
  await expect(environment).toContainText("旧正常版");
  await expect(environment).toContainText("欠損あり");
  await expect(environment).toContainText("割合不明");
  await expect(
    environment.locator("section li", { hasText: "0%" }),
  ).toHaveCount(0);
  await expect(environment.locator("section p", { hasText: "0%" })).toHaveCount(
    0,
  );
  await expect(analysis).toContainText(/勝率[\s\S]*50(?:\.0+)?%/);
  await expect(analysis).toContainText(/選出率[\s\S]*50(?:\.0+)?%/);
  const encounters = analysis.getByRole("region", {
    name: "遭遇結果",
    exact: true,
  });
  await expect(encounters).toContainText("bulbasaur");
  await expect(encounters).toContainText("squirtle");
  expect(metaRequests[0]).toBe("own1");

  const own2 = candidate.locator("option").filter({ hasText: "own2" }).first();
  const own2Value = await own2.getAttribute("value");
  if (own2Value === null) throw new Error("Missing own2 environment target");
  await candidate.selectOption(own2Value);
  await expect(environment).toContainText("環境統計は利用できません");
  await expect(environment).not.toContainText("旧正常版");
  await expect(analysis).toContainText(/勝率[\s\S]*50(?:\.0+)?%/);
  await expect(analysis).toContainText(/選出率[\s\S]*50(?:\.0+)?%/);
  await expect(encounters).toContainText("bulbasaur");
  await expect(encounters).toContainText("squirtle");
  expect(metaRequests).toContain("own2");
});

test("履歴の環境統計は取得中の種族切替と画面離脱後に届いた遅延応答を表示しない", async ({
  page,
}) => {
  const metaResponses = Object.fromEntries(
    [
      "own1",
      "own2",
      "bulbasaur",
      "charizard",
      "mew",
      "pikachu",
      "snorlax",
      "squirtle",
    ].map((speciesId) => [speciesId, staleMeta(speciesId)]),
  );
  await page.addInitScript((responses: Record<string, unknown>) => {
    const nativeFetch = window.fetch;
    const heldOnce = new Set<string>();
    const pending = new Map<string, (response: Response) => void>();
    const state = {
      aborted: [] as string[],
      finish(speciesId: string) {
        const resolve = pending.get(speciesId);
        if (!resolve) throw new Error(`No pending meta request: ${speciesId}`);
        pending.delete(speciesId);
        resolve(Response.json(responses[speciesId]));
      },
    };
    Object.assign(window, { metaLookupState: state });
    window.fetch = (input, init) => {
      const requestUrl = input instanceof Request ? input.url : String(input);
      const request = new URL(requestUrl, window.location.href);
      if (request.pathname !== "/api/meta") return nativeFetch(input, init);
      const speciesId = request.searchParams.get("speciesId") ?? "";
      if (
        (speciesId !== "own1" && speciesId !== "own2") ||
        heldOnce.has(speciesId)
      )
        return Promise.resolve(Response.json(responses[speciesId]));
      heldOnce.add(speciesId);
      return new Promise<Response>((resolve) => {
        pending.set(speciesId, resolve);
        init?.signal?.addEventListener(
          "abort",
          () => state.aborted.push(speciesId),
          { once: true },
        );
      });
    };
  }, metaResponses);
  await page.route("**/api/resources?kind=battle", (route) =>
    route.fulfill({ json: { items: analysisItems, nextCursor: null } }),
  );
  const finishMeta = (speciesId: string) =>
    page.evaluate((id) => {
      (
        window as unknown as {
          metaLookupState: { finish: (speciesId: string) => void };
        }
      ).metaLookupState.finish(id);
    }, speciesId);
  const history = await openHistory(page);
  const analysis = history.getByRole("region", {
    name: "本人の対戦分析",
    exact: true,
  });
  const environment = history.getByRole("region", {
    name: "最新環境との比較",
    exact: true,
  });
  const candidate = history.getByLabel("環境比較対象", { exact: true });
  await expect(analysis).toBeVisible();
  await expect(candidate).toHaveValue("own1");
  await expect(environment).toContainText("環境統計を取得中");

  await candidate.selectOption("bulbasaur");
  await expect(candidate).toHaveValue("bulbasaur");
  await expect(environment).toContainText("種族・フォルム: bulbasaur");
  await finishMeta("own1");
  await expect(candidate).toHaveValue("bulbasaur");
  await expect(environment).toContainText("種族・フォルム: bulbasaur");
  await expect(environment).not.toContainText("種族・フォルム: own1");
  await expect(analysis).toContainText(/勝率[\s\S]*50(?:\.0+)?%/);

  await candidate.selectOption("own2");
  await expect(environment).toContainText("環境統計を取得中");
  await page.getByRole("button", { name: "環境統計", exact: true }).click();
  await expect(history).toBeHidden();
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (
            window as unknown as {
              metaLookupState: { aborted: string[] };
            }
          ).metaLookupState.aborted,
      ),
    )
    .toContain("own2");
  await finishMeta("own2");
  await page.getByRole("button", { name: "対戦履歴", exact: true }).click();
  await expect(analysis).toBeVisible();
  await expect(candidate).toHaveValue("own1");
  await expect(environment).toContainText("種族・フォルム: own1");
  await expect(environment).not.toContainText("種族・フォルム: own2");
});

test("履歴の当時版と最新版を独立した仮想下書きで比較する", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const recorded = catalogAt("m04-old");
  const latest = catalogAt("m04-new");
  const battle = historyBattle(recorded.dataVersion);
  const catalogRequests: string[] = [];
  let failHistoryRefresh = false;
  await page.route("**/api/resources?kind=battle", (route) =>
    failHistoryRefresh
      ? route.fulfill({ status: 500, json: {} })
      : route.fulfill({
          json: {
            items: [
              {
                resourceId: battle.id,
                revision: battle.revision,
                payload: battle,
              },
            ],
            nextCursor: null,
          },
        }),
  );
  await page.route("**/api/catalog**", (route) => {
    const path = new URL(route.request().url()).pathname;
    catalogRequests.push(path);
    return route.fulfill({
      json: path === "/api/catalog" ? latest : recorded,
    });
  });
  await mockWaitingServiceWorker(page);
  const history = await openHistory(page);
  await history.locator("summary").click();
  await history.getByRole("button", { name: "当時版と最新版を比較" }).click();
  const comparison = history.getByRole("region", {
    name: "履歴の当時版と最新版の計算比較",
  });
  const recordedView = comparison.getByRole("region", {
    name: "当時版（m04-old）",
    exact: true,
  });
  const latestView = comparison.getByRole("region", {
    name: "最新版",
    exact: true,
  });
  await expect(recordedView).toContainText("データ版 m04-old / エンジン");
  await expect(latestView).toContainText("データ版 m04-new / エンジン");
  const recordedBox = await recordedView.boundingBox();
  const latestBox = await latestView.boundingBox();
  if (!recordedBox || !latestBox) throw new Error("Missing comparison view");
  expect(recordedBox.x + recordedBox.width).toBeLessThanOrEqual(
    latestBox.x + 1,
  );
  expect(Math.abs(recordedBox.y - latestBox.y)).toBeLessThanOrEqual(2);
  for (const view of [recordedView, latestView]) {
    const boxes = await view
      .locator(".free-calculation-layout > .free-calculation-panel")
      .evaluateAll((panels) =>
        panels.map((panel) => {
          const box = panel.getBoundingClientRect();
          return {
            x: box.x,
            y: box.y,
            width: box.width,
            height: box.height,
          };
        }),
      );
    expect(boxes).toHaveLength(4);
    const first = boxes[0];
    if (!first) throw new Error("Missing calculation panel");
    for (const box of boxes) {
      expect(Math.abs(box.x - first.x)).toBeLessThanOrEqual(1);
      expect(Math.abs(box.width - first.width)).toBeLessThanOrEqual(1);
    }
    for (let index = 1; index < boxes.length; index++) {
      const previous = boxes[index - 1];
      const current = boxes[index];
      if (!previous || !current) throw new Error("Missing calculation panel");
      expect(current.y).toBeGreaterThanOrEqual(
        previous.y + previous.height - 1,
      );
    }
  }
  for (const view of [recordedView, latestView]) {
    await expect(view).toContainText(
      "計算用の仮定（履歴の判明情報ではありません）",
    );
    await expect(view).toContainText("相手の特性は未判明のため");
    await expect(view).toContainText("相手の技は未判明のため");
    await expect(view).toContainText(
      "相手の持ち物は未判明のため、計算用に「なし」として補います",
    );
    await expect(
      view
        .getByRole("group", { name: "防御側", exact: true })
        .getByRole("combobox", { name: "持ち物", exact: true }),
    ).toHaveValue("");
    await expect(
      view
        .getByRole("group", { name: "攻撃側", exact: true })
        .getByRole("combobox", { name: "持ち物", exact: true })
        .locator("option:checked"),
    ).toHaveText("なし");
    await expect(
      view
        .getByRole("group", { name: "防御側", exact: true })
        .getByRole("combobox", { name: "持ち物", exact: true })
        .locator("option:checked"),
    ).toHaveText("未判明（計算用になし）");
    await expect(
      view.getByRole("region", { name: "通常（命中時）", exact: true }),
    ).toContainText("ダメージ");
    await expect(
      view.getByRole("region", { name: "急所（命中時）", exact: true }),
    ).toContainText("ダメージ");
  }
  for (const view of [recordedView, latestView]) {
    const swap = view.getByRole("button", { name: "攻守を入れ替え" });
    const itemOption = (side: "攻撃側" | "防御側") =>
      view
        .getByRole("group", { name: side, exact: true })
        .getByRole("combobox", { name: "持ち物", exact: true })
        .locator("option:checked");
    await swap.click();
    await expect(view).not.toContainText("計算用の仮定");
    await expect(itemOption("攻撃側")).toHaveText("未判明（計算用になし）");
    await expect(itemOption("防御側")).toHaveText("なし");
    await swap.click();
    await expect(itemOption("攻撃側")).toHaveText("なし");
    await expect(itemOption("防御側")).toHaveText("未判明（計算用になし）");
    await view
      .getByRole("button", { name: "仮想編集を複製時点へ戻す" })
      .click();
    await expect(view).toContainText("計算用の仮定");
  }
  await expect(
    recordedView.getByRole("combobox", { name: "ルール", exact: true }),
  ).toBeDisabled();
  await expect(
    latestView.getByRole("combobox", { name: "ルール", exact: true }),
  ).toBeDisabled();
  const latestNormal = latestView.getByRole("region", {
    name: "通常（命中時）",
    exact: true,
  });
  const latestCritical = latestView.getByRole("region", {
    name: "急所（命中時）",
    exact: true,
  });
  const latestNormalText = await latestNormal.textContent();
  const latestCriticalText = await latestCritical.textContent();
  const recordedAttackRank = recordedView
    .getByRole("group", { name: "攻撃側", exact: true })
    .getByLabel("攻撃ランク", { exact: true });
  await recordedAttackRank.fill("2");
  await expect(
    recordedView.getByRole("region", {
      name: "通常（命中時）",
      exact: true,
    }),
  ).toContainText("ダメージ");
  await expect(
    recordedView
      .getByRole("group", { name: "攻撃側", exact: true })
      .getByLabel("攻撃ランク", { exact: true }),
  ).toHaveValue("2");
  await expect(
    latestView
      .getByRole("group", { name: "攻撃側", exact: true })
      .getByLabel("攻撃ランク", { exact: true }),
  ).toHaveValue("0");
  await expect(latestNormal).toHaveText(latestNormalText ?? "");
  await expect(latestCritical).toHaveText(latestCriticalText ?? "");
  const historyRefresh = page.waitForResponse((response) => {
    const refreshed = new URL(response.url());
    return (
      refreshed.pathname === "/api/resources" &&
      refreshed.searchParams.get("kind") === "battle"
    );
  });
  await page.getByRole("button", { name: "環境統計", exact: true }).click();
  await expect(history).toBeHidden();
  await expect(
    history.locator("summary").filter({ hasText: battle.startedAt }),
  ).toHaveCount(0);
  failHistoryRefresh = true;
  await page.getByRole("button", { name: "対戦履歴", exact: true }).click();
  await historyRefresh;
  await expect(
    history.getByRole("alert").filter({ hasText: "対戦履歴を取得できません" }),
  ).toBeVisible();
  await expect(comparison).toBeVisible();
  await expect(recordedAttackRank).toHaveValue("2");
  await expect(
    latestView
      .getByRole("group", { name: "攻撃側", exact: true })
      .getByLabel("攻撃ランク", { exact: true }),
  ).toHaveValue("0");
  const applyUpdate = page.getByRole("button", {
    name: "保存を終えて更新を適用",
  });
  await expect(applyUpdate).toBeDisabled();
  let identityResponses = 0;
  const synced = new Promise<void>((resolve) => {
    const listener = (response: { url(): string }) => {
      if (new URL(response.url()).pathname !== "/api/me") return;
      identityResponses++;
      if (identityResponses < 2) return;
      page.off("response", listener);
      resolve();
    };
    page.on("response", listener);
  });
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await synced;
  await expect(applyUpdate).toBeDisabled();
  await expect(
    recordedView
      .getByRole("group", { name: "攻撃側", exact: true })
      .getByLabel("攻撃ランク", { exact: true }),
  ).toHaveValue("2");
  await expect(latestNormal).toHaveText(latestNormalText ?? "");
  await expect(latestCritical).toHaveText(latestCriticalText ?? "");
  expect(catalogRequests).toContain("/api/catalog/m04-old");
  expect(catalogRequests).toContain("/api/catalog");
  expect(catalogRequests).toHaveLength(2);
  const source = battle.own[0]?.startBuild;
  if (!source) throw new Error("Missing history build");
  const importedBuild = buildSchema.parse({
    ...structuredClone(source),
    id: crypto.randomUUID(),
    statPoints: { ...(source.statPoints ?? {}), atk: 32 },
  });
  const imported = individualSchema.parse({
    schemaVersion: 1,
    revision: 0,
    id: importedBuild.id,
    kind: "individual",
    build: importedBuild,
    memo: "",
    boxId: null,
  });
  let releaseImport!: () => void;
  const importGate = new Promise<void>((resolve) => {
    releaseImport = resolve;
  });
  await page.route(`**/api/resources/${imported.id}`, async (route) => {
    await importGate;
    await route.fulfill({
      json: {
        resourceId: imported.id,
        revision: imported.revision,
        payload: imported,
      },
    });
  });
  const importedResponse = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === `/api/resources/${imported.id}`,
  );
  await recordedView.getByLabel("個体ID", { exact: true }).fill(imported.id);
  await recordedView
    .getByRole("button", { name: "個体を仮想下書きへ読み込む" })
    .click();
  await expect(
    recordedView.getByRole("button", { name: "個体を仮想下書きへ読み込む" }),
  ).toBeDisabled();
  await recordedView
    .getByRole("button", { name: "仮想編集を複製時点へ戻す" })
    .click();
  releaseImport();
  await importedResponse;
  await page.waitForTimeout(200);
  await expect(
    recordedView
      .getByRole("group", { name: "攻撃側", exact: true })
      .getByLabel("攻撃配分", { exact: true }),
  ).toHaveValue("0");
  await expect(
    recordedView.getByRole("button", { name: "仮想編集を複製時点へ戻す" }),
  ).toHaveCount(0);
  await expect(applyUpdate).toBeEnabled();
  expect(
    await page.evaluate(() =>
      Object.keys(localStorage).filter((key) =>
        key.includes("poke-ciel-calculation-v1"),
      ),
    ),
  ).toEqual([]);
  await page.unroute(`**/api/resources/${imported.id}`);
  let stableImportRequests = 0;
  let releaseStableImport!: () => void;
  const stableImportGate = new Promise<void>((resolve) => {
    releaseStableImport = resolve;
  });
  await page.route(`**/api/resources/${imported.id}`, async (route) => {
    stableImportRequests++;
    await stableImportGate;
    await route.fulfill({
      json: {
        resourceId: imported.id,
        revision: imported.revision,
        payload: imported,
      },
    });
  });
  await recordedView.getByLabel("個体ID", { exact: true }).fill(imported.id);
  await recordedView
    .getByRole("button", { name: "個体を仮想下書きへ読み込む" })
    .click();
  await expect.poll(() => stableImportRequests).toBe(1);
  let identityResponsesAfterImport = 0;
  const rerendered = new Promise<void>((resolve) => {
    const listener = (response: { url(): string }) => {
      if (new URL(response.url()).pathname !== "/api/me") return;
      identityResponsesAfterImport++;
      if (identityResponsesAfterImport < 2) return;
      page.off("response", listener);
      resolve();
    };
    page.on("response", listener);
  });
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await rerendered;
  await page.waitForTimeout(100);
  expect(stableImportRequests).toBe(1);
  const stableResponse = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === `/api/resources/${imported.id}`,
  );
  releaseStableImport();
  await stableResponse;
  await expect(
    recordedView
      .getByRole("group", { name: "攻撃側", exact: true })
      .getByLabel("攻撃配分", { exact: true }),
  ).toHaveValue("32");
  await expect(applyUpdate).toBeDisabled();
  await recordedView
    .getByRole("button", { name: "仮想編集を複製時点へ戻す" })
    .click();
  await expect(applyUpdate).toBeEnabled();
  await recordedAttackRank.fill("1");
  await expect(applyUpdate).toBeDisabled();
  await comparison.getByRole("button", { name: "比較を閉じる" }).click();
  await expect(comparison).toHaveCount(0);
  await expect(applyUpdate).toBeEnabled();
});

test("比較中に別の履歴へ切り替えると、切り替え先の個体を対象にする", async ({
  page,
}) => {
  const recorded = catalogAt("m04-old");
  const latest = catalogAt("m04-new");
  const first = historyBattle(recorded.dataVersion);
  const second = {
    ...historyBattle(recorded.dataVersion),
    startedAt: "2026-12-05T00:00:00.000Z",
  };
  const firstOwn = first.own.find((member) => member?.startBuild)?.id;
  const secondOwn = second.own.find((member) => member?.startBuild)?.id;
  if (!firstOwn || !secondOwn)
    throw new Error("Missing history battle individual");
  await page.route("**/api/resources?kind=battle", (route) =>
    route.fulfill({
      json: {
        items: [
          {
            resourceId: first.id,
            revision: first.revision,
            payload: first,
          },
          {
            resourceId: second.id,
            revision: second.revision,
            payload: second,
          },
        ],
        nextCursor: null,
      },
    }),
  );
  await page.route("**/api/catalog**", (route) => {
    const path = new URL(route.request().url()).pathname;
    return route.fulfill({
      json: path === "/api/catalog" ? latest : recorded,
    });
  });
  const history = await openHistory(page);
  const compare = history.getByRole("button", {
    name: "当時版と最新版を比較",
  });
  await compare.nth(0).click();
  const comparison = history.getByRole("region", {
    name: "履歴の当時版と最新版の計算比較",
  });
  const own = comparison.getByRole("combobox", {
    name: "履歴の自分の個体",
  });
  await expect(own).toHaveValue(firstOwn);
  await expect(
    comparison
      .getByRole("region", { name: "通常（命中時）", exact: true })
      .first(),
  ).toContainText("ダメージ");
  await compare.nth(1).click();
  await expect(own).toHaveValue(secondOwn);
  await expect(
    comparison.getByText(
      "履歴に計算できる自分の開始構築と相手の個体がありません。",
    ),
  ).toHaveCount(0);
  await expect(
    comparison
      .getByRole("region", { name: "通常（命中時）", exact: true })
      .first(),
  ).toContainText("ダメージ");
});

test("最新版の503・通信失敗では保存済みの古い最新版を代用しない", async ({
  page,
}) => {
  const recorded = catalogAt("m04-old");
  const latest = catalogAt("m04-new");
  const battle = historyBattle(recorded.dataVersion);
  let failure: "503" | "abort" | null = null;
  await page.route("**/api/resources?kind=battle", (route) =>
    route.fulfill({
      json: {
        items: [
          {
            resourceId: battle.id,
            revision: battle.revision,
            payload: battle,
          },
        ],
        nextCursor: null,
      },
    }),
  );
  await page.route("**/api/catalog**", (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/api/catalog") {
      if (failure === "503") return route.fulfill({ status: 503, json: {} });
      if (failure === "abort") return route.abort();
    }
    return route.fulfill({
      json: path === "/api/catalog" ? latest : recorded,
    });
  });
  const history = await openHistory(page);
  await history.locator("summary").click();
  const compare = history.getByRole("button", {
    name: "当時版と最新版を比較",
  });
  await compare.click();
  const comparison = history.getByRole("region", {
    name: "履歴の当時版と最新版の計算比較",
  });
  await expect(
    comparison.getByRole("region", { name: "最新版", exact: true }),
  ).toContainText("データ版 m04-new");
  await comparison.getByRole("button", { name: "比較を閉じる" }).click();
  for (const mode of ["503", "abort"] as const) {
    failure = mode;
    await compare.click();
    const latestView = comparison.getByRole("region", {
      name: "最新版",
      exact: true,
    });
    await expect(latestView.getByRole("alert")).toContainText(
      "最新版の検証済みマスターを取得できません。別の版で代用しません。",
    );
    const result = latestView.getByRole("region", {
      name: "通常（命中時）",
      exact: true,
    });
    await expect(result).toHaveCount(0);
    const rank = comparison
      .getByRole("region", { name: "当時版（m04-old）", exact: true })
      .getByRole("group", { name: "攻撃側", exact: true })
      .getByLabel("攻撃ランク", { exact: true });
    await rank.fill("2");
    failure = null;
    await latestView
      .getByRole("button", { name: "カタログ取得を再試行" })
      .click();
    await expect(result).toContainText("ダメージ");
    await expect(latestView).toContainText("データ版 m04-new");
    await expect(latestView).not.toContainText(
      "最新版の検証済みマスターを取得できません",
    );
    await expect(rank).toHaveValue("2");
    await comparison.getByRole("button", { name: "比較を閉じる" }).click();
    await expect(comparison).toHaveCount(0);
  }
});

test("当時エンジンm02-v1は構築支援を表示せず無条件分布を未対応と示す", async ({
  page,
}) => {
  const recorded = catalogAt("m04-old");
  const latest = catalogAt("m04-new");
  const battle = historyBattle(recorded.dataVersion, "m02-v1");
  await page.route("**/api/resources?kind=battle", (route) =>
    route.fulfill({
      json: {
        items: [
          {
            resourceId: battle.id,
            revision: battle.revision,
            payload: battle,
          },
        ],
        nextCursor: null,
      },
    }),
  );
  await page.route("**/api/catalog**", (route) => {
    const path = new URL(route.request().url()).pathname;
    return route.fulfill({
      json: path === "/api/catalog" ? latest : recorded,
    });
  });
  const history = await openHistory(page);
  await history.locator("summary").click();
  await history.getByRole("button", { name: "当時版と最新版を比較" }).click();
  const comparison = history.getByRole("region", {
    name: "履歴の当時版と最新版の計算比較",
  });
  const recordedView = comparison.getByRole("region", {
    name: "当時版（m04-old）",
    exact: true,
  });
  const latestView = comparison.getByRole("region", {
    name: "最新版",
    exact: true,
  });
  await expect(
    recordedView.getByRole("region", { name: "通常（命中時）", exact: true }),
  ).toContainText("ダメージ");
  await expect(
    recordedView.getByRole("region", { name: "急所（命中時）", exact: true }),
  ).toContainText("ダメージ");
  await expect(
    recordedView.getByRole("region", {
      name: "命中・急所率を含む無条件分布",
      exact: true,
    }),
  ).toContainText("数値未対応: エンジン m02-v1 では無条件分布は未対応です");
  await expect(recordedView).toContainText(
    "育成・構築支援はエンジン m02-v1 では未対応です。",
  );
  await expect(
    recordedView.getByRole("button", { name: "配分・対面を一括比較" }),
  ).toHaveCount(0);
  for (const name of ["通常（命中時）", "急所（命中時）"]) {
    await expect(
      latestView.getByRole("region", { name, exact: true }),
    ).toContainText("ダメージ");
  }
  await expect(
    latestView.getByRole("heading", { name: "育成・構築支援", exact: true }),
  ).toBeVisible();
  await expect(
    latestView.getByRole("button", { name: "配分・対面を一括比較" }),
  ).toBeVisible();
});

test("当時版の欠損を最新版で代用しない", async ({ page }) => {
  const latest = catalogAt("m04-new");
  const battle = historyBattle("m04-missing");
  await page.route("**/api/resources?kind=battle", (route) =>
    route.fulfill({
      json: {
        items: [
          {
            resourceId: battle.id,
            revision: battle.revision,
            payload: battle,
          },
        ],
        nextCursor: null,
      },
    }),
  );
  await page.route("**/api/catalog**", (route) => {
    const path = new URL(route.request().url()).pathname;
    return path === "/api/catalog"
      ? route.fulfill({ json: latest })
      : route.fulfill({ status: 404, json: {} });
  });
  const history = await openHistory(page);
  await history.locator("summary").click();
  await history.getByRole("button", { name: "当時版と最新版を比較" }).click();
  const comparison = history.getByRole("region", {
    name: "履歴の当時版と最新版の計算比較",
  });
  await expect(
    comparison
      .getByRole("region", { name: "当時版（m04-missing）", exact: true })
      .getByRole("alert"),
  ).toContainText("別の版で代用しません");
  await expect(
    comparison.getByRole("region", { name: "最新版", exact: true }),
  ).toContainText("データ版 m04-new / エンジン");
});

for (const action of ["再検索", "履歴離脱", "ログアウト"]) {
  test(`${action}で中止し遅延成功でも本人情報を戻さない`, async ({ page }) => {
    await page.route("**/api/auth/sign-out", (route) =>
      route.fulfill({ json: {} }),
    );
    await page.addInitScript((items) => {
      const request = window.fetch;
      let first = true;
      window.fetch = async (url, init) => {
        if (url !== "/api/resources?kind=battle") return request(url, init);
        if (!first) return Response.json({ items: [], nextCursor: null });
        first = false;
        document.title = "pending";
        init?.signal?.addEventListener("abort", () => {
          document.title = "aborted";
        });
        return new Promise<Response>((resolve) => {
          window.addEventListener("finish", () =>
            resolve(Response.json({ items, nextCursor: null })),
          );
        });
      };
    }, items);
    await page.goto(url);
    const history = page.getByRole("button", { name: "対戦履歴" });
    await history.click();
    await expect(page).toHaveTitle("pending");
    const retained = page
      .locator("#workspace-history")
      .getByLabel("開始日時（下限）", { exact: true });
    await retained.fill("2026-12-06T09:00:00+09:00");
    const name =
      action === "履歴離脱"
        ? "環境統計"
        : action === "再検索"
          ? "履歴を検索"
          : action;
    await page.getByRole("button", { name, exact: true }).click();
    await expect(page).toHaveTitle("aborted");
    if (action === "履歴離脱") {
      await history.click();
      await expect(retained).toHaveValue("2026-12-06T09:00:00+09:00");
    }
    const empty = page.getByText(/終了した対戦はありません/);
    if (action !== "ログアウト") await expect(empty).toBeVisible();
    await page.evaluate(() => window.dispatchEvent(new Event("finish")));
    await expect(page.getByText(/本人メモ/)).toHaveCount(0);
    if (action === "ログアウト") await expect(history).toHaveCount(0);
    else await expect(empty).toBeVisible();
  });
}

for (const action of ["別人切替", "ログアウト"] as const) {
  test(`${action}中に保留した検索と詳細応答を破棄し旧履歴を操作しない`, async ({
    page,
  }) => {
    let currentOwner = owner;
    const detail = items[0];
    if (!detail) throw new Error("history item is unavailable");
    const writes: string[] = [];
    page.on("request", (request) => {
      const { pathname } = new URL(request.url());
      if (
        !["GET", "HEAD"].includes(request.method()) &&
        pathname.startsWith("/api/resources")
      )
        writes.push(`${request.method()} ${pathname}`);
    });
    await page.route("**/api/me", (route) =>
      route.fulfill({ json: { id: currentOwner } }),
    );
    await page.route("**/api/auth/sign-out", (route) =>
      route.fulfill({ json: {} }),
    );
    await page.route("**/api/resources/**", (route) =>
      route.fulfill({ status: 404, json: {} }),
    );
    await page.addInitScript(
      ({ listed, detail }) => {
        const request = window.fetch;
        let searches = 0;
        let details = 0;
        const pending: (() => void)[] = [];
        const state = {
          pending: 0,
          settled: 0,
          release() {
            const responses = pending.splice(0);
            state.pending = 0;
            for (const respond of responses) respond();
            return responses.length;
          },
        };
        Object.assign(window, { historyRaceState: state });
        const hold = (response: Response) => {
          const promise = new Promise<Response>((resolve) => {
            pending.push(() => resolve(response));
            state.pending = pending.length;
          });
          void promise.finally(() => {
            state.settled++;
          });
          return promise;
        };
        window.fetch = (input, init) => {
          const requestUrl =
            input instanceof Request ? input.url : String(input);
          const url = new URL(requestUrl, window.location.href);
          if (
            url.pathname === "/api/resources" &&
            url.searchParams.get("kind") === "battle"
          ) {
            searches++;
            return searches === 1
              ? Promise.resolve(
                  Response.json({ items: listed, nextCursor: null }),
                )
              : hold(Response.json({ items: listed, nextCursor: null }));
          }
          if (url.pathname === `/api/resources/${detail.resourceId}`) {
            details++;
            return details === 1
              ? hold(
                  Response.json({
                    resourceId: detail.resourceId,
                    revision: detail.revision,
                    payload: detail.payload,
                  }),
                )
              : request(input, init);
          }
          return request(input, init);
        };
      },
      { listed: items, detail },
    );

    const history = await openHistory(page);
    const race = (operation: "pending" | "settled" | "release") =>
      page.evaluate((operation) => {
        const state = (
          window as unknown as {
            historyRaceState: {
              pending: number;
              settled: number;
              release: () => number;
            };
          }
        ).historyRaceState;
        return operation === "release" ? state.release() : state[operation];
      }, operation);
    await history.locator("summary").click();
    await expect(history.getByText("メモ：本人メモ")).toBeVisible();
    await history.getByRole("button", { name: "ゴミ箱へ移動" }).click();
    await history.getByRole("button", { name: "移動する" }).click();
    await history.getByRole("button", { name: "履歴を検索" }).click();
    await expect.poll(() => race("pending")).toBe(2);

    if (action === "別人切替") {
      currentOwner = "other-history-owner";
      await page.evaluate(() => window.dispatchEvent(new Event("online")));
    } else {
      await page
        .getByRole("button", { name: "ログアウト", exact: true })
        .click();
    }
    await expect(page.locator("#workspace-history")).toHaveCount(0);
    await expect(
      page.getByText("本人確認ができるまで対戦履歴は表示されません。"),
    ).toBeVisible();
    expect(await race("release")).toBe(2);
    await expect.poll(() => race("settled")).toBe(2);
    await page.waitForTimeout(200);

    await expect(page.locator("#workspace-history")).toHaveCount(0);
    await expect(page.locator("#workspace-history details")).toHaveCount(0);
    await expect(page.getByText(/本人メモ/)).toHaveCount(0);
    await expect(page.getByText(/ゴミ箱への移動/)).toHaveCount(0);
    expect(writes).toEqual([]);
  });
}

test("履歴の次ページが失敗したら部分結果も空表示も出さない", async ({
  page,
}) => {
  await page.route("**/api/resources?kind=battle*", (route) =>
    new URL(route.request().url()).searchParams.has("cursor")
      ? route.fulfill({ status: 503, json: {} })
      : route.fulfill({ json: { items, nextCursor: "v1.next" } }),
  );
  const view = await openHistory(page);
  await expect(view.getByRole("alert")).toContainText(
    "対戦履歴を取得できません",
  );
  await expect(view.locator("summary")).toHaveCount(0);
  await expect(
    view.getByRole("region", { name: "本人の対戦分析" }),
  ).toHaveCount(0);
  await expect(view.getByText(/終了した対戦はありません/)).toHaveCount(0);
});

async function openTrashMove(
  page: Page,
  onTrash: (
    route: Route,
    apply: () => { resourceId: string; revision: number },
  ) => Promise<void>,
  onRestore?: (
    route: Route,
    actions: {
      apply: () => { resourceId: string; revision: number };
      expire: () => void;
    },
  ) => Promise<void>,
  onLease?: (route: Route, actions: { restore: () => void }) => Promise<void>,
) {
  const battle = structuredClone(payload);
  const writes: string[] = [];
  let revision = battle.revision;
  let liveItems = [{ resourceId: battle.id, revision, payload: battle }];
  let trashItems: typeof liveItems = [];
  let resourceState = { payload: battle, deleted: false };
  const reads = { history: 0, restore: 0, trash: 0 };
  await page.route("**/api/resources**", (route) => {
    const request = route.request();
    const { pathname, search } = new URL(request.url());
    if (!["GET", "HEAD"].includes(request.method()))
      writes.push(`${request.method()} ${pathname}`);
    if (pathname === "/api/resources" && search === "?kind=battle") {
      expect(request.headers()["x-expected-owner"]).toBe(owner);
      reads.history++;
      return route.fulfill({ json: { items: liveItems, nextCursor: null } });
    }
    if (pathname === "/api/resources/trash") {
      expect(request.headers()["x-expected-owner"]).toBe(owner);
      reads.trash++;
      return route.fulfill({ json: { items: trashItems, nextCursor: null } });
    }
    if (pathname === `/api/resources/${battle.id}`) {
      const current = trashItems[0]?.payload ?? liveItems[0]?.payload ?? battle;
      return route.fulfill({
        json: { resourceId: battle.id, revision, payload: current },
      });
    }
    if (pathname === `/api/resources/${battle.id}/state`) {
      return route.fulfill({
        json: {
          resourceId: battle.id,
          revision: resourceState.payload.revision,
          payload: resourceState.payload,
          deleted: resourceState.deleted,
        },
      });
    }
    if (pathname === `/api/resources/${battle.id}/lease`) {
      if (onLease)
        return onLease(route, {
          restore: () => {
            const current = trashItems[0]?.payload ?? resourceState.payload;
            revision = current.revision + 1;
            const updated = { ...current, revision };
            resourceState = { payload: updated, deleted: false };
            liveItems = [{ resourceId: battle.id, revision, payload: updated }];
            trashItems = [];
          },
        });
      return route.fulfill({ json: { token: crypto.randomUUID() } });
    }
    if (pathname === `/api/resources/${battle.id}/trash`)
      return onTrash(route, () => {
        const input = request.postDataJSON() as { baseRevision: number };
        revision = input.baseRevision + 1;
        const updated = { ...battle, revision };
        resourceState = { payload: updated, deleted: true };
        liveItems = [];
        trashItems = [{ resourceId: battle.id, revision, payload: updated }];
        return { resourceId: battle.id, revision };
      });
    if (pathname === `/api/resources/${battle.id}/restore`) {
      reads.restore++;
      const input = request.postDataJSON() as { baseRevision: number };
      const current = trashItems[0]?.payload ?? resourceState.payload;
      if (onRestore)
        return onRestore(route, {
          apply: () => {
            revision = input.baseRevision + 1;
            const updated = { ...current, revision };
            resourceState = { payload: updated, deleted: false };
            liveItems = [{ resourceId: battle.id, revision, payload: updated }];
            trashItems = [];
            return { resourceId: battle.id, revision };
          },
          expire: () => {
            liveItems = [];
            trashItems = [];
          },
        });
    }
    return route.fulfill({ status: 404, json: {} });
  });
  const history = await openHistory(page);
  await expect(history.locator("summary")).toContainText(battle.startedAt);
  await history.getByRole("button", { name: "ゴミ箱へ移動" }).click();
  return { history, battle, writes, reads };
}

test("履歴のゴミ箱移動は取消で通信せず、成功後だけ本人のゴミ箱一覧へ切り替える", async ({
  page,
}) => {
  const { history, battle, writes, reads } = await openTrashMove(
    page,
    (route, apply) => route.fulfill({ json: apply() }),
  );
  await expect(history.getByRole("button", { name: "移動する" })).toBeVisible();
  await history.getByRole("button", { name: "取消", exact: true }).click();
  expect(writes).toEqual([]);
  await expect(history.locator("summary")).toContainText(battle.startedAt);
  await history.getByRole("button", { name: "ゴミ箱へ移動" }).click();
  await history.getByRole("button", { name: "移動する" }).click();
  await expect(
    history.getByText("対戦履歴をゴミ箱へ移動しました。"),
  ).toBeVisible();
  await expect(
    history.getByRole("heading", { name: "ゴミ箱にある対戦履歴" }),
  ).toBeVisible();
  await expect(history.getByText("ゴミ箱に対戦履歴はありません。")).toHaveCount(
    0,
  );
  await expect(history.locator("summary")).toContainText(battle.startedAt);
  await expect(
    history.getByRole("button", { name: "当時版と最新版を比較" }),
  ).toHaveCount(0);
  await history.locator("summary").click();
  await expect(history.getByText("メモ：本人メモ")).toBeVisible();
  expect(reads.trash).toBe(1);
  expect(writes).toContain(`POST /api/resources/${battle.id}/lease`);
  expect(writes).toContain(`POST /api/resources/${battle.id}/trash`);
});

test("履歴のゴミ箱移動が競合したら原本を残してゴミ箱一覧へ切り替えない", async ({
  page,
}) => {
  let trashWrites = 0;
  const { history, battle, reads } = await openTrashMove(page, (route) => {
    trashWrites++;
    return route.fulfill({ status: 409, json: {} });
  });
  await history.getByRole("button", { name: "移動する" }).click();
  await expect(
    history.getByRole("alert").filter({
      hasText:
        "ゴミ箱への移動を確認できませんでした。対戦履歴とゴミ箱を再確認してください。",
    }),
  ).toBeVisible();
  await expect(history.locator("summary")).toContainText(battle.startedAt);
  await expect(
    history.getByRole("heading", { name: "ゴミ箱にある対戦履歴" }),
  ).toHaveCount(0);
  expect(trashWrites).toBe(1);
  expect(reads.trash).toBe(0);
});

test("履歴のゴミ箱移動は503後に自動再送され、成功確認後だけ一覧を切り替える", async ({
  page,
}) => {
  let trashWrites = 0;
  const { history, battle } = await openTrashMove(page, (route, apply) => {
    trashWrites++;
    if (trashWrites === 1) return route.fulfill({ status: 503, json: {} });
    return route.fulfill({ json: apply() });
  });
  await history.getByRole("button", { name: "移動する" }).click();
  await expect(history.getByRole("status")).toContainText(
    "接続回復後に自動で再送するため、再操作は不要です。",
  );
  await expect(history.getByText("対戦履歴を残しています")).toHaveCount(0);
  await expect(
    history.getByText("対戦履歴をゴミ箱へ移動しました。"),
  ).toBeVisible({ timeout: 15000 });
  await expect(history.locator("summary")).toContainText(battle.startedAt);
  expect(trashWrites).toBe(2);
});

test("履歴のゴミ箱移動は応答消失後も再接続時に実状態を一覧へ反映する", async ({
  page,
}) => {
  let trashWrites = 0;
  const { history, battle, reads } = await openTrashMove(
    page,
    (route, apply) => {
      trashWrites++;
      if (trashWrites === 1) {
        apply();
        return route.abort("failed");
      }
      return route.fulfill({ status: 409, json: {} });
    },
  );
  await history.getByRole("button", { name: "移動する" }).click();
  await expect(
    history.getByText("対戦履歴をゴミ箱へ移動しました。"),
  ).toBeVisible({ timeout: 15000 });
  await expect(history.locator("summary")).toContainText(battle.startedAt);
  expect(trashWrites).toBe(2);
  expect(reads.trash).toBeGreaterThanOrEqual(2);
  await history.getByRole("button", { name: "履歴一覧へ戻る" }).click();
  await expect(
    history.getByText("条件に一致する同期済みの終了した対戦はありません。"),
  ).toBeVisible();
  await expect(history.locator("summary")).toHaveCount(0);
});

test("本人限定のゴミ箱一覧は空と取得失敗を区別する", async ({ page }) => {
  let fail = false;
  await page.route("**/api/resources?kind=battle", (route) =>
    route.fulfill({ json: { items, nextCursor: null } }),
  );
  await page.route("**/api/resources/trash?kind=battle", (route) => {
    expect(route.request().headers()["x-expected-owner"]).toBe(owner);
    return fail
      ? route.fulfill({ status: 503, json: {} })
      : route.fulfill({ json: { items: [], nextCursor: null } });
  });
  const history = await openHistory(page);
  await history.getByRole("button", { name: "ゴミ箱の履歴を表示" }).click();
  await expect(
    history.getByText("ゴミ箱に対戦履歴はありません。"),
  ).toBeVisible();
  await history.getByRole("button", { name: "履歴一覧へ戻る" }).click();
  fail = true;
  await history.getByRole("button", { name: "ゴミ箱の履歴を表示" }).click();
  await expect(
    history
      .getByRole("alert")
      .filter({ hasText: "ゴミ箱の対戦履歴を取得できません。" }),
  ).toBeVisible();
});

test("ゴミ箱の対戦履歴を復元すると通常履歴へ戻り、成功を表示する", async ({
  page,
}) => {
  const { history, battle, reads, writes } = await openTrashMove(
    page,
    (route, apply) => route.fulfill({ json: apply() }),
    (route, actions) => route.fulfill({ json: actions.apply() }),
  );
  await history.getByRole("button", { name: "移動する" }).click();
  await history.getByRole("button", { name: "元に戻す" }).click();
  await expect(history.getByText("対戦履歴を元に戻しました。")).toBeVisible();
  await expect(
    history.getByRole("heading", { name: "ゴミ箱にある対戦履歴" }),
  ).toHaveCount(0);
  await expect(history.locator("summary")).toContainText(battle.startedAt);
  expect(reads.restore).toBe(1);
  expect(reads.trash).toBe(2);
  expect(reads.history).toBeGreaterThanOrEqual(2);
  expect(writes.filter((value) => value.endsWith("/restore"))).toHaveLength(1);
});

test("ゴミ箱の復元が409競合なら上書きせず再取得した一覧を表示する", async ({
  page,
}) => {
  const { history, battle, reads } = await openTrashMove(
    page,
    (route, apply) => route.fulfill({ json: apply() }),
    (route) => route.fulfill({ status: 409, json: {} }),
  );
  await history.getByRole("button", { name: "移動する" }).click();
  await history.getByRole("button", { name: "元に戻す" }).click();
  await expect(
    history.getByText("競合したため、上書きせず最新の一覧を再取得しました。"),
  ).toBeVisible();
  await expect(history.locator("summary")).toContainText(battle.startedAt);
  await expect(history.getByRole("button", { name: "元に戻す" })).toBeVisible();
  await expect(history.getByText("対戦履歴を元に戻しました。")).toHaveCount(0);
  expect(reads.restore).toBe(1);
  expect(reads.trash).toBe(2);
  expect(reads.history).toBeGreaterThanOrEqual(2);
});

test("ゴミ箱の復元は503後に自動再送され、送信待ちを競合と表示しない", async ({
  page,
}) => {
  let restoreWrites = 0;
  const { history, battle } = await openTrashMove(
    page,
    (route, apply) => route.fulfill({ json: apply() }),
    (route, actions) => {
      restoreWrites++;
      return restoreWrites === 1
        ? route.fulfill({ status: 503, json: {} })
        : route.fulfill({ json: actions.apply() });
    },
  );
  await history.getByRole("button", { name: "移動する" }).click();
  await history.getByRole("button", { name: "元に戻す" }).click();
  await expect(history.getByText("復元の送信待ちです。")).toBeVisible();
  await expect(history.getByText(/競合したため/)).toHaveCount(0);
  await expect(history.getByText("対戦履歴を元に戻しました。")).toBeVisible({
    timeout: 15000,
  });
  await expect(history.locator("summary")).toContainText(battle.startedAt);
  expect(restoreWrites).toBe(2);
});

test("復元409で別端末が通常状態に戻していても競合を残さず再削除できる", async ({
  page,
}) => {
  const { history, battle, writes } = await openTrashMove(
    page,
    (route, apply) => route.fulfill({ json: apply() }),
    (route, actions) => {
      actions.apply();
      return route.fulfill({ status: 409, json: {} });
    },
  );
  await history.getByRole("button", { name: "移動する" }).click();
  await history.getByRole("button", { name: "元に戻す" }).click();
  await expect(history.getByText("対戦履歴を元に戻しました。")).toBeVisible();
  await expect(history.getByText(/競合したため/)).toHaveCount(0);
  await expect(history.locator("summary")).toContainText(battle.startedAt);
  expect(
    writes.filter((value) => value.endsWith(`/${battle.id}/restore`)),
  ).toHaveLength(1);
  await history.getByRole("button", { name: "ゴミ箱へ移動" }).click();
  await history.getByRole("button", { name: "移動する" }).click();
  await expect(
    history.getByText("対戦履歴をゴミ箱へ移動しました。"),
  ).toBeVisible();
  await expect(history.locator("summary")).toContainText(battle.startedAt);
});

test("復元の編集権取得409で別端末が通常状態に戻していても再削除できる", async ({
  page,
}) => {
  let leases = 0;
  const { history, battle, writes } = await openTrashMove(
    page,
    (route, apply) => route.fulfill({ json: apply() }),
    undefined,
    (route, { restore }) => {
      leases++;
      if (leases !== 2)
        return route.fulfill({ json: { token: crypto.randomUUID() } });
      restore();
      return route.fulfill({ status: 409, json: {} });
    },
  );
  await history.getByRole("button", { name: "移動する" }).click();
  await history.getByRole("button", { name: "元に戻す" }).click();
  await expect(history.getByText("対戦履歴を元に戻しました。")).toBeVisible();
  await expect(history.getByText(/競合したため/)).toHaveCount(0);
  expect(
    writes.filter((value) => value.endsWith(`/${battle.id}/restore`)),
  ).toHaveLength(0);
  await history.getByRole("button", { name: "ゴミ箱へ移動" }).click();
  await history.getByRole("button", { name: "移動する" }).click();
  await expect(
    history.getByText("対戦履歴をゴミ箱へ移動しました。"),
  ).toBeVisible();
  await expect(history.locator("summary")).toContainText(battle.startedAt);
});

test("復元409の状態確認後に別端末が通常状態へ戻しても、競合を解消して再削除できる", async ({
  page,
}) => {
  let restoreActions:
    | { apply: () => { resourceId: string; revision: number } }
    | undefined;
  let revision = payload.revision;
  let stateReads = 0;
  const { history, battle, writes } = await openTrashMove(
    page,
    (route, apply) => {
      const result = apply();
      revision = result.revision;
      return route.fulfill({ json: result });
    },
    (route, actions) => {
      restoreActions = actions;
      return route.fulfill({ status: 409, json: {} });
    },
  );
  await page.route("**/api/resources**", async (route) => {
    const { pathname } = new URL(route.request().url());
    if (
      pathname === `/api/resources/${battle.id}/state` &&
      stateReads++ === 0
    ) {
      await route.fulfill({
        json: {
          resourceId: battle.id,
          revision,
          payload: { ...battle, revision },
          deleted: true,
        },
      });
      restoreActions?.apply();
      return;
    }
    return route.fallback();
  });
  await history.getByRole("button", { name: "移動する" }).click();
  await history.getByRole("button", { name: "元に戻す" }).click();
  await expect(history.getByText("対戦履歴を元に戻しました。")).toBeVisible();
  await expect(history.getByText(/競合したため/)).toHaveCount(0);
  expect(stateReads).toBeGreaterThanOrEqual(2);
  expect(
    writes.filter((value) => value.endsWith(`/${battle.id}/restore`)),
  ).toHaveLength(1);
  await history.getByRole("button", { name: "ゴミ箱へ移動" }).click();
  await history.getByRole("button", { name: "移動する" }).click();
  await expect(
    history.getByText("対戦履歴をゴミ箱へ移動しました。"),
  ).toBeVisible();
  await expect(history.locator("summary")).toContainText(battle.startedAt);
});

test("ゴミ箱の復元が410期限切れなら期限切れを表示する", async ({ page }) => {
  const { history, reads } = await openTrashMove(
    page,
    (route, apply) => route.fulfill({ json: apply() }),
    (route, actions) => {
      actions.expire();
      return route.fulfill({ status: 410, json: {} });
    },
  );
  await history.getByRole("button", { name: "移動する" }).click();
  await history.getByRole("button", { name: "元に戻す" }).click();
  await expect(
    history.getByText(
      "復元期限切れのため、この対戦履歴は元に戻せませんでした。",
    ),
  ).toBeVisible();
  await expect(
    history.getByText("ゴミ箱に対戦履歴はありません。"),
  ).toBeVisible();
  await expect(history.getByRole("button", { name: "元に戻す" })).toHaveCount(
    0,
  );
  expect(reads.restore).toBe(1);
  expect(reads.trash).toBe(2);
  expect(reads.history).toBe(2);
});

test("復元410後の追加一覧取得が失敗しても削除状態なら期限切れを確定する", async ({
  page,
}) => {
  let afterRestore = 0;
  const { history, reads } = await openTrashMove(
    page,
    (route, apply) => route.fulfill({ json: apply() }),
    (route, actions) => {
      actions.expire();
      afterRestore = 1;
      return route.fulfill({ status: 410, json: {} });
    },
  );
  await page.route("**/api/resources**", (route) => {
    const { pathname } = new URL(route.request().url());
    if (
      afterRestore &&
      (pathname === "/api/resources" || pathname === "/api/resources/trash")
    ) {
      afterRestore++;
      if (afterRestore > 3) return route.abort("failed");
    }
    return route.fallback();
  });
  await history.getByRole("button", { name: "移動する" }).click();
  await history.getByRole("button", { name: "元に戻す" }).click();
  await expect(
    history.getByText(
      "復元期限切れのため、この対戦履歴は元に戻せませんでした。",
    ),
  ).toBeVisible();
  await expect(history.getByRole("button", { name: "元に戻す" })).toHaveCount(
    0,
  );
  expect(afterRestore).toBe(3);
  expect(reads.trash).toBe(2);
  expect(reads.history).toBe(2);
});

test("復元の編集権取得が410なら、一覧から消えた対象を期限切れと表示する", async ({
  page,
}) => {
  const { history, battle } = await openTrashMove(page, (route, apply) =>
    route.fulfill({ json: apply() }),
  );
  await history.getByRole("button", { name: "移動する" }).click();
  await expect(history.getByRole("button", { name: "元に戻す" })).toBeVisible();
  let expired = false;
  await page.route("**/api/resources**", async (route) => {
    const { pathname } = new URL(route.request().url());
    if (pathname === `/api/resources/${battle.id}/lease`) {
      expired = true;
      return route.fulfill({ status: 410, json: {} });
    }
    if (
      expired &&
      (pathname === "/api/resources" || pathname === "/api/resources/trash")
    )
      return route.fulfill({ json: { items: [], nextCursor: null } });
    return route.fallback();
  });
  await history.getByRole("button", { name: "元に戻す" }).click();
  await expect(
    history.getByText(
      "復元期限切れのため、この対戦履歴は元に戻せませんでした。",
    ),
  ).toBeVisible();
  await expect(
    history.getByText("ゴミ箱に対戦履歴はありません。"),
  ).toBeVisible();
  await expect(
    history.getByText("対戦履歴を復元できませんでした。"),
  ).toHaveCount(0);
});
