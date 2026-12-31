import { createHash } from "node:crypto";
import { copyFile, mkdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";
import {
  activateBattle,
  prepareBattle,
  revealBattleInfo,
  setLatestState,
  setOpponent,
} from "../../packages/domain/src/battle";
import {
  individualSchema,
  inferenceResultSchema,
  observationSchema,
  partySchema,
  showdownIdSchema,
  temporaryEnvelopeSchema,
  uuidSchema,
} from "../../packages/domain/src/index";
import { encode } from "../../packages/master/src/catalog.mjs";
import raw from "../fixtures/domain/build-v1.json";
import catalog from "../fixtures/m04-catalog.json";
import { mockOwner } from "./helpers/workspace";

async function fillBattleId(workspace: Locator, id: string) {
  const input = workspace.getByLabel("保存対戦ID", { exact: true });
  if (!(await input.isVisible()))
    await workspace.getByText("IDを確認・入力する", { exact: true }).click();
  await input.fill(id);
}
test("保存中も入力欄へ移動でき、Undo・終了と復元失敗時のデータ保持を確認する", async ({
  page,
}) => {
  const { battle } = fixture();
  // Delay the persistence receipt so each click overlaps the preceding save.
  await page.addInitScript(() => {
    const descriptor = Object.getOwnPropertyDescriptor(
      IDBTransaction.prototype,
      "oncomplete",
    );
    if (!descriptor?.set) throw new Error("Missing IDB completion setter");
    Object.defineProperty(IDBTransaction.prototype, "oncomplete", {
      ...descriptor,
      set(callback: ((event: Event) => void) | null) {
        descriptor.set?.call(
          this,
          callback &&
            ((event: Event) => {
              if (
                this.db.name.startsWith("poke-ciel-battle-editor-v1:") &&
                this.mode === "readwrite"
              )
                setTimeout(() => callback.call(this, event), 400);
              else callback.call(this, event);
            }),
        );
      },
    });
  });
  await page.route("**/api/me", (route) =>
    route.fulfill({ json: { id: "m05-input-click-e2e" } }),
  );
  await page.route("**/api/catalog**", (route) =>
    route.fulfill({ status: 503, json: {} }),
  );
  await page.route(`**/api/resources/${battle.id}`, (route) =>
    route.fulfill({
      json: {
        resourceId: battle.id,
        revision: battle.revision,
        payload: battle,
      },
    }),
  );
  await page.route(`**/api/resources/${battle.id}/lease`, (route) =>
    route.fulfill({
      json: { token: "10000000-0000-4000-8000-000000000002" },
    }),
  );
  await page.route("**/api/sync", (route) => route.abort());
  await page.goto("/");
  const workspace = page.getByRole("region", {
    name: "対戦ワークスペース",
    exact: true,
  });
  await fillBattleId(workspace, battle.id);
  await workspace.getByRole("button", { name: "開く", exact: true }).click();
  const closeVirtual = workspace.getByRole("button", {
    name: "仮想を閉じる",
    exact: true,
  });
  await expect(closeVirtual).toBeDisabled();
  await expect(closeVirtual).toHaveCSS("cursor", "not-allowed");
  const max = workspace.getByLabel("最大HP", { exact: true });
  const hp = workspace.getByLabel("正確HP", { exact: true });
  const rank = workspace.getByLabel("攻撃ランク", { exact: true });
  await max.fill("100");
  await hp.click();
  await expect(hp).toBeFocused();
  await hp.fill("75");
  await rank.click();
  await expect(rank).toBeFocused();
  await rank.fill("2");
  await workspace
    .getByRole("button", { name: "元に戻す", exact: true })
    .click();
  await expect(rank).toHaveValue("");
  await expect(hp).toHaveValue("75");
  await expect(max).toHaveValue("100");
  await expect(
    workspace.getByRole("button", { name: "端末保存を再試行", exact: true }),
  ).toHaveCount(0);
  await hp.fill("50");
  const reason = workspace.getByLabel("理由", { exact: true });
  const memo = workspace.getByRole("textbox", { name: "メモ", exact: true });
  await reason.fill("未保存の終了理由");
  await memo.fill("未保存のメモ");
  const open = workspace.getByRole("button", { name: "開く", exact: true });
  await expect(open).toBeEnabled();
  await expect(
    workspace.getByText("端末に保存しました。", { exact: true }),
  ).toBeVisible();
  await fillBattleId(workspace, battle.id);
  await open.click();
  await expect(
    workspace.getByText(
      "端末の保存内容を復元しました。記録された版のカタログを取得・検証できません。",
    ),
  ).toBeVisible();
  await expect(open).toBeEnabled();
  await expect(reason).toHaveValue("未保存の終了理由");
  await expect(memo).toHaveValue("未保存のメモ");
  const failedId = crypto.randomUUID();
  let failedReads = 0;
  await page.route(`**/api/resources/${failedId}`, (route) => {
    failedReads++;
    return route.fulfill({ status: 404, json: {} });
  });
  await expect(open).toBeEnabled();
  await fillBattleId(workspace, failedId);
  await open.click();
  await expect(
    workspace.getByText(
      "保存した対戦を復元できませんでした。保存対戦ID・接続状態を確認してください。保存済みのデータと未保存の入力は保持しています。",
      { exact: true },
    ),
  ).toBeVisible();
  await expect(reason).toHaveValue("未保存の終了理由");
  await expect(memo).toHaveValue("未保存のメモ");
  expect(failedReads).toBe(1);
  page.once("dialog", (dialog) => {
    expect(dialog.message()).toContain("結果を保存して対戦を終了しますか？");
    void dialog.dismiss();
  });
  await workspace
    .getByRole("button", { name: "結果を保存して終了", exact: true })
    .click();
  await expect(workspace).toContainText("対戦状況: 対戦中");
  await expect(reason).toHaveValue("未保存の終了理由");
  await expect(memo).toHaveValue("未保存のメモ");
  await expect(
    workspace.getByRole("button", { name: "元に戻す", exact: true }),
  ).toBeVisible();
  page.once("dialog", (dialog) => void dialog.accept());
  await workspace
    .getByRole("button", { name: "結果を保存して終了", exact: true })
    .click();
  await expect(workspace).toContainText("終了: 不明");
  await expect(open).toBeEnabled();
  await page.reload();
  await fillBattleId(workspace, battle.id);
  await workspace.getByRole("button", { name: "開く", exact: true }).click();
  await expect(workspace).toContainText("終了: 不明");
  await expect(
    workspace.getByText(
      "端末の保存内容を復元しました。記録された版のカタログを取得・検証できません。",
    ),
  ).toBeVisible();
  await fillBattleId(workspace, failedId);
  await open.click();
  await expect(
    workspace.getByText(
      "保存した対戦を復元できませんでした。保存対戦ID・接続状態を確認してください。保存済みのデータと未保存の入力は保持しています。",
      { exact: true },
    ),
  ).toBeVisible();
  await expect(workspace).toContainText("終了: 不明");
  expect(failedReads).toBe(2);
  await page.reload();
  await fillBattleId(workspace, battle.id);
  await workspace.getByRole("button", { name: "開く", exact: true }).click();
  await expect(workspace).toContainText("終了: 不明");
});

test("別タブで確定したHPを古い画面の定期同期が巻き戻さない", async ({
  page,
  context,
}) => {
  const { battle } = fixture();
  let cloud = structuredClone(battle);
  let latestAccepted = false;
  const staleWrites: unknown[] = [];
  await context.route("**/api/me", (route) =>
    route.fulfill({ json: { id: "m05-multiple-tabs-e2e" } }),
  );
  await context.route("**/api/catalog**", (route) =>
    route.fulfill({ status: 503, json: {} }),
  );
  await context.route(`**/api/resources/${battle.id}`, (route) =>
    route.fulfill({
      json: { resourceId: cloud.id, revision: cloud.revision, payload: cloud },
    }),
  );
  await context.route(`**/api/resources/${battle.id}/lease`, (route) =>
    route.fulfill({
      json: { token: "10000000-0000-4000-8000-000000000002" },
    }),
  );
  await context.route("**/api/sync", (route) => {
    const input = route.request().postDataJSON();
    if (latestAccepted && input.payload.latest?.pokemon[0]?.maxHp !== 100)
      staleWrites.push(input.payload);
    if (input.baseRevision !== cloud.revision)
      return route.fulfill({ status: 409, json: { revision: cloud.revision } });
    cloud = { ...input.payload, revision: cloud.revision + 1 };
    latestAccepted ||= cloud.latest?.pokemon[0]?.maxHp === 100;
    return route.fulfill({
      json: { resourceId: cloud.id, revision: cloud.revision },
    });
  });
  const other = await context.newPage();
  try {
    for (const tab of [page, other]) {
      await tab.goto("/");
      const workspace = tab.getByRole("region", {
        name: "対戦ワークスペース",
        exact: true,
      });
      await fillBattleId(workspace, battle.id);
      await workspace
        .getByRole("button", { name: "開く", exact: true })
        .click();
      await expect(workspace.getByLabel("最大HP", { exact: true })).toHaveValue(
        "",
      );
    }
    await other
      .getByLabel("最大HP", { exact: true })
      .pressSequentially("100", { delay: 80 });
    await expect(other.getByLabel("最大HP", { exact: true })).toBeFocused();
    await expect(other.getByLabel("最大HP", { exact: true })).toHaveValue(
      "100",
    );
    await other.getByLabel("最大HP", { exact: true }).blur();
    await expect.poll(() => latestAccepted, { timeout: 20000 }).toBe(true);
    const weather = other.getByRole("combobox", {
      name: "天候",
      exact: true,
    });
    await weather.focus();
    await weather.selectOption("rain");
    await expect(weather).toBeFocused();
    await expect(weather).toHaveValue("rain");
    await weather.blur();
    await expect
      .poll(() => cloud.latest?.weather, { timeout: 20000 })
      .toBe("rain");
    // Observe two complete 3-second workspace synchronization periods while
    // the first tab deliberately keeps its original, stale view open.
    await page.waitForTimeout(6500);
    expect(staleWrites).toEqual([]);
    expect(cloud.latest?.pokemon[0]?.maxHp).toBe(100);
    await expect(page.getByLabel("最大HP", { exact: true })).toHaveValue("");
    await page.reload();
    const workspace = page.getByRole("region", {
      name: "対戦ワークスペース",
      exact: true,
    });
    await fillBattleId(workspace, battle.id);
    await workspace.getByRole("button", { name: "開く", exact: true }).click();
    await expect(workspace.getByLabel("最大HP", { exact: true })).toHaveValue(
      "100",
    );
  } finally {
    await other.close();
  }
});

test("応答消失後も再読込した同じmutationを再送し、HP編集を二重適用しない", async ({
  page,
}) => {
  const { battle } = fixture();
  let cloud = structuredClone(battle);
  const accepted = new Map<string, number>();
  const attempts: string[] = [];
  let lost = false;
  await page.route("**/api/me", (route) =>
    route.fulfill({ json: { id: "m05-lost-response-e2e" } }),
  );
  await page.route("**/api/catalog**", (route) =>
    route.fulfill({ status: 503, json: {} }),
  );
  await page.route(`**/api/resources/${battle.id}`, (route) =>
    route.fulfill({
      json: { resourceId: cloud.id, revision: cloud.revision, payload: cloud },
    }),
  );
  await page.route(`**/api/resources/${battle.id}/lease`, (route) =>
    route.fulfill({
      json: { token: "10000000-0000-4000-8000-000000000002" },
    }),
  );
  await page.route("**/api/sync", (route) => {
    const input = route.request().postDataJSON();
    attempts.push(input.mutationId);
    let revision = accepted.get(input.mutationId);
    if (revision === undefined) {
      expect(input.baseRevision).toBe(cloud.revision);
      cloud = { ...input.payload, revision: cloud.revision + 1 };
      revision = cloud.revision;
      accepted.set(input.mutationId, revision);
    }
    if (!lost) {
      lost = true;
      // The server committed, but the browser never received the receipt.
      return route.abort();
    }
    return route.fulfill({
      json: { resourceId: cloud.id, revision },
    });
  });
  await page.goto("/");
  const workspace = page.getByRole("region", {
    name: "対戦ワークスペース",
    exact: true,
  });
  const open = async () => {
    await fillBattleId(workspace, battle.id);
    await workspace.getByRole("button", { name: "開く", exact: true }).click();
    await expect(
      workspace.getByRole("region", { name: "対戦編集", exact: true }),
    ).toBeVisible();
  };
  await open();
  await workspace.getByLabel("最大HP", { exact: true }).fill("100");
  await workspace.getByLabel("最大HP", { exact: true }).blur();
  await expect.poll(() => lost, { timeout: 20000 }).toBe(true);
  await page.reload();
  await open();
  await expect(workspace.getByLabel("最大HP", { exact: true })).toHaveValue(
    "100",
  );
  await expect
    .poll(() => attempts.length, { timeout: 20000 })
    .toBeGreaterThan(1);
  await expect(workspace).toContainText("クラウド保存済み", { timeout: 20000 });
  expect(new Set(attempts).size).toBe(1);
  expect(accepted.size).toBe(1);
  expect(cloud.revision).toBe(1);
  expect(cloud.latest?.pokemon[0]?.maxHp).toBe(100);
  expect(cloud.own).toEqual(battle.own);
});

test("構築から準備し、幅別の選出・開始と日本語検索・実Worker比較・端末一覧復元を操作する", async ({
  page,
}) => {
  const individual = individualSchema.parse({
    schemaVersion: 1,
    revision: 0,
    kind: "individual",
    id: raw.id,
    build: {
      ...raw,
      speciesId: "alpha",
      abilityId: "pressure",
      itemId: null,
      natureId: "hardy",
      level: 50,
      moves: ["tackle"],
      statPoints: { hp: 0, atk: 0, def: 0, spa: 0, spd: 0, spe: 0 },
    },
    boxId: null,
    memo: "原本",
  });
  const party = partySchema.parse({
    schemaVersion: 1,
    revision: 0,
    kind: "party",
    id: crypto.randomUUID(),
    name: "選出試験の構築",
    rulesetId: "synthetic",
    dataVersion: catalog.dataVersion,
    engineVersion: "m02-v2",
    slots: [individual.id, null, null, null, null, null],
  });
  let catalogDelay = 0;
  await page.route("**/api/me", (route) =>
    route.fulfill({ json: { id: "m05-preparation-e2e" } }),
  );
  await page.route("**/api/catalog**", async (route) => {
    if (catalogDelay)
      await new Promise((resolve) => setTimeout(resolve, catalogDelay));
    await route.fulfill({ json: catalog });
  });
  await page.route("**/api/resources?*", (route) =>
    route.fulfill({
      json: {
        items: [{ resourceId: party.id, revision: 0, payload: party }],
        nextCursor: null,
      },
    }),
  );
  for (const resource of [party, individual]) {
    await page.route(`**/api/resources/${resource.id}`, (route) =>
      route.fulfill({
        json: {
          resourceId: resource.id,
          revision: resource.revision,
          payload: resource,
        },
      }),
    );
  }
  await page.route("**/api/resources", async (route) => {
    const payload = route.request().postDataJSON();
    await page.route(`**/api/resources/${payload.id}`, (readRoute) =>
      readRoute.fulfill({
        json: { resourceId: payload.id, revision: payload.revision, payload },
      }),
    );
    await route.fulfill({
      status: 201,
      json: { resourceId: payload.id, revision: payload.revision },
    });
  });
  // Keep cloud requests pending: all edits and the reload must use actual IDB.
  await page.route("**/api/sync", (route) =>
    route.fulfill({ status: 503, json: {} }),
  );
  await page.goto("/");
  await page.setViewportSize({ width: 1440, height: 1000 });
  const workspace = page.getByRole("region", {
    name: "対戦ワークスペース",
    exact: true,
  });
  const preparation = workspace.getByRole("region", {
    name: "対戦準備の状態",
    exact: true,
  });
  await expect(preparation).toHaveAttribute("data-step", "build-unselected");
  await expect(preparation).toContainText("構築未選択");
  const navigation = page.getByRole("navigation", { name: "機能切り替え" });
  await navigation
    .getByRole("button", { name: "個体・パーティ管理", exact: true })
    .click();
  await page.screenshot({
    path: test.info().outputPath("task-29-outside.png"),
    fullPage: true,
  });
  await navigation
    .getByRole("button", { name: "対戦ワークスペース", exact: true })
    .focus();
  await page.keyboard.press("Enter");
  const openingRequests: string[] = [];
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname;
    if (path.startsWith("/api/resources") || path === "/api/sync")
      openingRequests.push(`${request.method()} ${path}`);
  });
  await workspace.getByRole("button", { name: "開く", exact: true }).click();
  await expect(
    workspace.getByText("構築IDまたは保存対戦IDを入力してください。", {
      exact: true,
    }),
  ).toBeVisible();
  expect(openingRequests).toEqual([]);
  await expect(
    workspace.getByRole("region", { name: "対戦編集", exact: true }),
  ).toHaveCount(0);
  await workspace
    .getByRole("button", { name: "構築一覧を更新", exact: true })
    .click();
  await workspace
    .getByRole("combobox", { name: "保存済み構築", exact: true })
    .selectOption(party.id);
  await workspace.getByRole("button", { name: "開く", exact: true }).click();
  await expect(preparation).toHaveAttribute("data-step", "opponent-empty");
  await expect(preparation).toContainText("相手未入力");
  const ownSelection = workspace
    .getByRole("region", { name: "自分の6枠", exact: true })
    .getByRole("combobox", { name: "選出", exact: true });
  const ownOrder = workspace
    .getByRole("region", { name: "自分の6枠", exact: true })
    .getByRole("combobox", { name: "選出順", exact: true });
  await ownSelection.selectOption("selected");
  await expect(preparation).toHaveAttribute("data-step", "selection");
  await ownSelection.selectOption("unknown");
  await expect(preparation).toHaveAttribute("data-step", "opponent-empty");
  const opponent = workspace.getByRole("region", {
    name: "相手の6枠",
    exact: true,
  });
  await opponent.getByLabel("相手枠1を検索", { exact: true }).fill("試験乙");
  await opponent.getByLabel("相手枠1を検索", { exact: true }).press("Enter");
  await expect(
    opponent.getByRole("combobox", { name: "相手枠1", exact: true }).first(),
  ).toHaveValue("beta");
  await expect(preparation).toHaveAttribute("data-step", "selection");
  await expect(preparation).toContainText("選出途中");
  await expect(
    opponent.getByRole("combobox", { name: "選出", exact: true }).first(),
  ).toHaveValue("unknown");
  await expect(
    workspace.getByRole("heading", { name: "選出", exact: true }),
  ).toBeVisible();
  const editor = workspace.getByRole("region", {
    name: "対戦編集",
    exact: true,
  });
  const phaseSummary = editor.locator("p").filter({ hasText: /^対戦状況:/ });
  await expect(editor).toHaveAttribute("data-phase", "preparing");
  await expect(phaseSummary).toHaveText(/^対戦状況: 選出中$/);
  await expect(workspace.locator(".battle-center")).toBeHidden();
  const preparingVirtual = workspace.locator(".battle-virtual");
  await expect(workspace.locator(".battle-mock")).toBeHidden();
  await expect(preparingVirtual).toBeHidden();
  await workspace.getByText("選出中の計算を表示", { exact: true }).click();
  await expect(workspace.locator(".battle-center")).toBeVisible();
  await expect(preparingVirtual).toBeVisible();
  const preparingActualWeather = workspace
    .locator(".battle-center")
    .getByRole("combobox", { name: "天候", exact: true })
    .first();
  const preparingVirtualWeather = preparingVirtual
    .getByRole("combobox", { name: "天候", exact: true })
    .first();
  const actualWeatherBefore = await preparingActualWeather.inputValue();
  const preparingVirtualWeatherValue =
    actualWeatherBefore === "rain" ? "sun" : "rain";
  await expect(
    preparingVirtual.getByRole("button", { name: "仮想を閉じる", exact: true }),
  ).toBeDisabled();
  await preparingVirtual
    .getByRole("button", { name: "実際から仮想を作成", exact: true })
    .click();
  await preparingVirtualWeather.selectOption(preparingVirtualWeatherValue);
  await expect(preparingVirtualWeather).toHaveValue(
    preparingVirtualWeatherValue,
  );
  await expect(preparingActualWeather).toHaveValue(actualWeatherBefore);
  await preparingVirtual
    .getByRole("button", { name: "仮想を閉じる", exact: true })
    .click();
  await expect(
    preparingVirtual.getByRole("button", { name: "仮想を閉じる", exact: true }),
  ).toBeDisabled();
  await expect(preparingActualWeather).toHaveValue(actualWeatherBefore);
  await workspace.getByText("選出中の計算を表示", { exact: true }).click();
  await expect(workspace.locator(".battle-center")).toBeHidden();
  await expect(preparingVirtual).toBeHidden();
  type Box = { x: number; y: number; width: number; height: number };
  const noOverlap = (first: Box, second: Box) => {
    const horizontal =
      Math.min(first.x + first.width, second.x + second.width) -
      Math.max(first.x, second.x);
    const vertical =
      Math.min(first.y + first.height, second.y + second.height) -
      Math.max(first.y, second.y);
    expect(horizontal > 0.5 && vertical > 0.5).toBe(false);
  };
  const verifySelectionLayout = async (width: number) => {
    await page.setViewportSize({ width, height: 1000 });
    const center = workspace.locator(".battle-center");
    const virtualCard = workspace.locator(".battle-virtual");
    const selection = workspace.locator(".selection-calculations");
    const expectNoOverflow = async (...targets: Locator[]) => {
      for (const target of targets) {
        await expect
          .poll(() =>
            target.evaluate((node) => node.scrollWidth <= node.clientWidth + 1),
          )
          .toBe(true);
      }
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth),
      ).toBeLessThanOrEqual(width);
    };
    const boxes = async () => {
      const [own, known] = await Promise.all([
        workspace.locator(".battle-own").boundingBox(),
        workspace.locator(".battle-known").boundingBox(),
      ]);
      if (!own || !known) throw new Error(`選出欄が見つかりません: ${width}px`);
      return { own, known };
    };
    const verifyPartyColumns = (own: Box, known: Box) => {
      noOverlap(own, known);
      if (width > 650) {
        expect(Math.abs(own.y - known.y)).toBeLessThanOrEqual(24);
        expect(own.x).toBeLessThan(known.x);
      } else {
        expect(own.y).toBeLessThan(known.y);
        expect(Math.abs(own.x - known.x)).toBeLessThanOrEqual(1);
        expect(Math.abs(own.width - known.width)).toBeLessThanOrEqual(1);
      }
    };

    await expect(center).toBeHidden();
    await expect(virtualCard).toBeHidden();
    const closed = await boxes();
    verifyPartyColumns(closed.own, closed.known);
    await expectNoOverflow(
      workspace.locator(".battle-columns"),
      workspace.locator(".battle-own"),
      workspace.locator(".battle-known"),
    );
    await page.screenshot({
      path: test.info().outputPath(`task-113-${width}.png`),
      fullPage: true,
    });

    await selection.locator("summary").click();
    await expect(center).toBeVisible();
    await expect(virtualCard).toBeVisible();
    const open = await boxes();
    const centerBox = await center.boundingBox();
    const virtualBox = await virtualCard.boundingBox();
    if (!centerBox || !virtualBox)
      throw new Error(`選出中の計算欄が見つかりません: ${width}px`);
    verifyPartyColumns(open.own, open.known);
    await expectNoOverflow(
      workspace.locator(".battle-columns"),
      workspace.locator(".battle-own"),
      workspace.locator(".battle-known"),
      center,
      virtualCard,
      selection,
    );
    noOverlap(open.own, centerBox);
    noOverlap(open.known, centerBox);
    noOverlap(open.own, virtualBox);
    noOverlap(open.known, virtualBox);
    noOverlap(centerBox, virtualBox);
    const firstRowBottom = Math.max(
      open.own.y + open.own.height,
      open.known.y + open.known.height,
    );
    expect(centerBox.y).toBeGreaterThanOrEqual(firstRowBottom - 1);
    expect(virtualBox.y).toBeGreaterThanOrEqual(
      centerBox.y + centerBox.height - 1,
    );
    if (width > 650) {
      expect(centerBox.x).toBeLessThanOrEqual(open.own.x + 1);
      expect(centerBox.x + centerBox.width).toBeGreaterThanOrEqual(
        open.known.x + open.known.width - 1,
      );
      expect(virtualBox.x).toBeLessThanOrEqual(open.own.x + 1);
      expect(virtualBox.x + virtualBox.width).toBeGreaterThanOrEqual(
        open.known.x + open.known.width - 1,
      );
    } else {
      expect(Math.abs(centerBox.x - open.own.x)).toBeLessThanOrEqual(1);
      expect(Math.abs(centerBox.width - open.own.width)).toBeLessThanOrEqual(1);
      expect(Math.abs(virtualBox.x - open.own.x)).toBeLessThanOrEqual(1);
      expect(Math.abs(virtualBox.width - open.own.width)).toBeLessThanOrEqual(
        1,
      );
    }

    await selection.locator("summary").click();
    await expect(center).toBeHidden();
    await expect(virtualCard).toBeHidden();
  };
  const widths = [1440, 1050, 650, 390] as const;
  const start = workspace.getByRole("button", {
    name: "対戦開始",
    exact: true,
  });
  const undo = workspace.getByRole("button", {
    name: "元に戻す",
    exact: true,
  });
  for (const width of widths) {
    await verifySelectionLayout(width);
    await ownSelection.selectOption("selected");
    await ownOrder.selectOption("1");
    await expect(preparation).toHaveAttribute("data-step", "selection");
    await expect(start).toBeEnabled();
    await start.click();
    await expect(
      workspace.getByRole("heading", { name: "対戦中", exact: true }),
    ).toBeVisible();
    await expect(editor).toHaveAttribute("data-phase", "active");
    await expect(
      opponent.getByRole("combobox", { name: "相手枠1", exact: true }).first(),
    ).toHaveValue("beta");
    await expect(ownSelection).toHaveValue("selected");
    await expect(ownOrder).toHaveValue("1");
    await expect(
      workspace.getByText("先発: 試験甲 / 選出順: 1. 試験甲", {
        exact: true,
      }),
    ).toBeVisible();
    await undo.click();
    await expect(
      workspace.getByRole("heading", { name: "対戦中", exact: true }),
    ).toHaveCount(0);
    await expect(editor).toHaveAttribute("data-phase", "preparing");
    await expect(phaseSummary).toHaveText(/^対戦状況: 選出中$/);
    await expect(preparation).toHaveAttribute("data-step", "selection");
    await expect(
      opponent.getByRole("combobox", { name: "相手枠1", exact: true }).first(),
    ).toHaveValue("beta");
    await expect(ownSelection).toHaveValue("selected");
    await expect(ownOrder).toHaveValue("1");
    await ownSelection.selectOption("unknown");
    await expect(ownSelection).toHaveValue("unknown");
  }
  await page.setViewportSize({ width: 1440, height: 1000 });
  await ownSelection.selectOption("selected");
  await ownOrder.selectOption("1");
  const selectionSummary = workspace.locator(".selection-calculations");
  const selectionCenter = workspace.locator(".battle-center");
  await selectionSummary.locator("summary").click();
  await expect(selectionCenter).toBeVisible();
  await expect(editor).toHaveAttribute("data-phase", "preparing");
  const selectionTargets = workspace.getByRole("region", {
    name: "計算対象",
    exact: true,
  });
  const ownSelectionTarget = selectionTargets.getByRole("button", {
    name: "1: 試験甲（先発）",
    exact: true,
  });
  const opponentSelectionTarget = selectionTargets.getByRole("button", {
    name: "1: 試験乙",
    exact: true,
  });
  await ownSelectionTarget.click();
  await opponentSelectionTarget.click();
  await expect(ownSelectionTarget).toHaveAttribute("aria-pressed", "true");
  await expect(opponentSelectionTarget).toHaveAttribute("aria-pressed", "true");
  await expect(
    workspace.getByRole("heading", { name: "対戦中", exact: true }),
  ).toHaveCount(0);
  await selectionSummary.locator("summary").click();
  await expect(selectionCenter).toBeHidden();
  await expect(editor).toHaveAttribute("data-phase", "preparing");
  await expect(phaseSummary).toHaveText(/^対戦状況: 選出中$/);
  await expect(preparation).toHaveAttribute("data-step", "selection");
  await expect(
    opponent.getByRole("combobox", { name: "相手枠1", exact: true }).first(),
  ).toHaveValue("beta");
  await expect(ownSelection).toHaveValue("selected");
  await expect(ownOrder).toHaveValue("1");
  await selectionSummary.locator("summary").click();
  await expect(selectionCenter).toBeVisible();
  await expect(ownSelectionTarget).toHaveAttribute("aria-pressed", "true");
  await expect(opponentSelectionTarget).toHaveAttribute("aria-pressed", "true");
  await expect(editor).toHaveAttribute("data-phase", "preparing");
  await expect(ownSelection).toHaveValue("selected");
  await expect(ownOrder).toHaveValue("1");
  const battleIdText = editor.locator("p").filter({ hasText: /^対戦ID:/ });
  await expect(battleIdText).toBeHidden();
  const selectionBattleId = (await battleIdText.textContent())?.slice(
    "対戦ID: ".length,
  );
  expect(selectionBattleId).toBeTruthy();
  const openButton = workspace.getByRole("button", {
    name: "開く",
    exact: true,
  });
  await expect(openButton).toBeEnabled();
  await workspace
    .getByRole("combobox", { name: "保存済み構築", exact: true })
    .selectOption("");
  await fillBattleId(workspace, selectionBattleId as string);
  await openButton.click();
  await expect(selectionCenter).toBeHidden();
  await expect(
    workspace.getByText(
      "保存内容を復元しました。端末に記録がない対戦はクラウドから取得します。",
      { exact: true },
    ),
  ).toBeVisible();
  await expect(phaseSummary).toHaveText("対戦状況: 選出中");
  await expect(battleIdText).toHaveText(`対戦ID: ${selectionBattleId}`);
  await selectionSummary.locator("summary").click();
  await expect(selectionCenter).toBeVisible();
  await expect(ownSelectionTarget).toHaveAttribute("aria-pressed", "false");
  await expect(opponentSelectionTarget).toHaveAttribute(
    "aria-pressed",
    "false",
  );
  await selectionSummary.locator("summary").click();
  await expect(selectionCenter).toBeHidden();
  await page.screenshot({
    path: test.info().outputPath("task-29-selection.png"),
    fullPage: true,
  });
  await navigation
    .getByRole("button", { name: "自由計算", exact: true })
    .click();
  await expect(workspace).toBeHidden();
  await navigation
    .getByRole("button", { name: "対戦ワークスペース", exact: true })
    .click();
  await expect(preparation).toHaveAttribute("data-step", "selection");
  await expect(preparation).toContainText("選出途中");
  await expect(
    opponent.getByRole("combobox", { name: "相手枠1", exact: true }).first(),
  ).toHaveValue("beta");
  await expect(ownSelection).toHaveValue("selected");
  await expect(ownOrder).toHaveValue("1");
  await expect(openButton).toBeEnabled();
  await page.reload();
  catalogDelay = 500;
  await workspace
    .getByRole("button", { name: "端末の保存対戦を表示", exact: true })
    .click();
  const savedBeforeStart = workspace.getByRole("combobox", {
    name: "端末の保存対戦",
    exact: true,
  });
  const battleIdBeforeStart = await savedBeforeStart
    .locator("option")
    .nth(1)
    .getAttribute("value");
  expect(battleIdBeforeStart).toBeTruthy();
  await savedBeforeStart.selectOption(battleIdBeforeStart as string);
  await workspace.getByRole("button", { name: "開く", exact: true }).click();
  await expect(editor).toHaveAttribute("data-phase", "preparing");
  await expect(phaseSummary).toHaveText(/^対戦状況: 選出中$/);
  await expect(preparation).toHaveAttribute("data-step", "selection");
  await expect(preparation).toContainText("選出途中");
  await expect(
    opponent.getByRole("combobox", { name: "相手枠1", exact: true }).first(),
  ).toHaveValue("beta");
  await expect(ownSelection).toHaveValue("selected");
  await expect(ownOrder).toHaveValue("1");
  await expect(
    workspace.getByText("先発: 試験甲 / 選出順: 1. 試験甲", {
      exact: true,
    }),
  ).toBeVisible();
  await page.evaluate(() => {
    const originalPut = IDBObjectStore.prototype.put;
    const counter = window as typeof window & {
      editorWrites: number;
      saveNotifications: number;
      saveNotificationObserver?: MutationObserver;
    };
    counter.editorWrites = 0;
    counter.saveNotifications = 0;
    IDBObjectStore.prototype.put = function (
      this: IDBObjectStore,
      value: unknown,
      key?: IDBValidKey,
    ) {
      if (this.name === "editors") counter.editorWrites++;
      return key === undefined
        ? originalPut.call(this, value)
        : originalPut.call(this, value, key);
    };
  });
  const editorWrites = () =>
    page.evaluate(
      () => (window as typeof window & { editorWrites: number }).editorWrites,
    );
  const trackSaveNotifications = () =>
    workspace
      .locator(":scope > output")
      .last()
      .evaluate((element) => {
        const state = window as typeof window & {
          saveNotifications: number;
          saveNotificationObserver?: MutationObserver;
        };
        state.saveNotifications = 0;
        state.saveNotificationObserver?.disconnect();
        state.saveNotificationObserver = new MutationObserver((records) => {
          for (const record of records) {
            for (const node of Array.from(record.addedNodes)) {
              if (
                node instanceof HTMLElement &&
                node.textContent === "端末に保存しました。"
              )
                state.saveNotifications++;
            }
          }
        });
        state.saveNotificationObserver.observe(element, {
          childList: true,
        });
      });
  const saveNotifications = () =>
    page.evaluate(
      () =>
        (window as typeof window & { saveNotifications: number })
          .saveNotifications,
    );
  await workspace.getByText("選出中の計算を表示", { exact: true }).click();
  const undoVirtual = workspace.locator(".battle-virtual");
  await expect(undoVirtual).toBeVisible();
  const undoActualWeather = workspace
    .locator(".battle-center")
    .getByRole("combobox", { name: "天候", exact: true })
    .first();
  const undoVirtualWeather = undoVirtual
    .getByRole("combobox", { name: "天候", exact: true })
    .first();
  const undoActualWeatherBefore = await undoActualWeather.inputValue();
  const undoVirtualWeatherValue =
    undoActualWeatherBefore === "sun" ? "rain" : "sun";
  await undoVirtual
    .getByRole("button", { name: "実際から仮想を作成", exact: true })
    .click();
  await undoVirtualWeather.selectOption(undoVirtualWeatherValue);
  await expect(undoVirtualWeather).toHaveValue(undoVirtualWeatherValue);
  await expect(undoActualWeather).toHaveValue(undoActualWeatherBefore);
  await expect.poll(editorWrites).toBe(2);
  const writesBeforeStart = await editorWrites();
  await expect(start).toBeEnabled();
  await trackSaveNotifications();
  await start.focus();
  await page.keyboard.press("Enter");
  await expect(
    workspace.getByRole("heading", { name: "対戦中", exact: true }),
  ).toBeVisible();
  await expect(editor).toHaveAttribute("data-phase", "active");
  await expect(
    opponent.getByRole("combobox", { name: "相手枠1", exact: true }).first(),
  ).toHaveValue("beta");
  await expect(ownSelection).toHaveValue("selected");
  await expect(ownOrder).toHaveValue("1");
  await expect(
    workspace.getByText("先発: 試験甲 / 選出順: 1. 試験甲", {
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    workspace.getByText("端末に保存しました。", { exact: true }),
  ).toHaveCount(1);
  await expect.poll(saveNotifications).toBe(1);
  await expect(
    workspace.getByRole("button", { name: "開く", exact: true }),
  ).toBeEnabled();
  expect(await editorWrites()).toBe(writesBeforeStart + 1);
  await undo.click();
  await expect(preparation).toHaveAttribute("data-step", "selection");
  await expect(
    workspace.getByRole("heading", { name: "対戦中", exact: true }),
  ).toHaveCount(0);
  await expect(
    opponent.getByRole("combobox", { name: "相手枠1", exact: true }).first(),
  ).toHaveValue("beta");
  await expect(ownSelection).toHaveValue("selected");
  await expect(ownOrder).toHaveValue("1");
  await expect(
    workspace.getByRole("button", { name: "開く", exact: true }),
  ).toBeEnabled();
  expect(await editorWrites()).toBe(writesBeforeStart + 2);
  await expect(selectionCenter).toBeVisible();
  await expect(undoVirtual).toBeVisible();
  await expect(undoVirtualWeather).toHaveValue(undoVirtualWeatherValue);
  await expect(undoActualWeather).toHaveValue(undoActualWeatherBefore);
  const writesBeforeUndoVirtual = await editorWrites();
  const undoVirtualWeatherAfterUndo =
    undoVirtualWeatherValue === "rain" ? "sun" : "rain";
  await undoVirtualWeather.selectOption(undoVirtualWeatherAfterUndo);
  await expect(undoVirtualWeather).toHaveValue(undoVirtualWeatherAfterUndo);
  await expect(undoActualWeather).toHaveValue(undoActualWeatherBefore);
  await undoVirtual
    .getByRole("button", { name: "仮想を閉じる", exact: true })
    .click();
  await expect(
    undoVirtual.getByRole("button", { name: "仮想を閉じる", exact: true }),
  ).toBeDisabled();
  await expect.poll(editorWrites).toBe(writesBeforeUndoVirtual + 2);
  const writesBeforeSecondStart = await editorWrites();
  await trackSaveNotifications();
  await page.evaluate(() => {
    const originalPut = IDBObjectStore.prototype.put;
    const state = window as typeof window & { failNextEditorWrite: boolean };
    state.failNextEditorWrite = true;
    IDBObjectStore.prototype.put = function (
      this: IDBObjectStore,
      value: unknown,
      key?: IDBValidKey,
    ) {
      if (this.name === "editors" && state.failNextEditorWrite) {
        state.failNextEditorWrite = false;
        throw new DOMException("Write failed", "UnknownError");
      }
      return key === undefined
        ? originalPut.call(this, value)
        : originalPut.call(this, value, key);
    };
  });
  await workspace
    .getByRole("button", { name: "対戦開始", exact: true })
    .click();
  await expect(
    workspace.getByText(
      "操作・保存に失敗しました。未保存の入力は画面に保持しています。ID・合法性・接続・別タブとの競合を確認してください。",
      { exact: true },
    ),
  ).toBeVisible();
  await expect(
    workspace.getByRole("heading", { name: "対戦中", exact: true }),
  ).toBeVisible();
  await expect(editor).toHaveAttribute("data-phase", "active");
  await expect(phaseSummary).toHaveText(/^対戦状況: 対戦中$/);
  await expect(
    opponent.getByRole("combobox", { name: "相手枠1", exact: true }).first(),
  ).toHaveValue("beta");
  await expect(ownSelection).toHaveValue("selected");
  await expect(ownOrder).toHaveValue("1");
  await expect(
    workspace.getByText("先発: 試験甲 / 選出順: 1. 試験甲", {
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    workspace.getByRole("button", { name: "開く", exact: true }),
  ).toBeDisabled();
  expect(await editorWrites()).toBe(writesBeforeSecondStart);
  const retrySave = workspace.getByRole("button", {
    name: "端末保存を再試行",
    exact: true,
  });
  await expect(retrySave).toBeVisible();
  await retrySave.click();
  await expect(retrySave).toHaveCount(0);
  await expect(
    workspace.getByRole("button", { name: "開く", exact: true }),
  ).toBeEnabled();
  await expect.poll(saveNotifications).toBe(1);
  expect(await editorWrites()).toBe(writesBeforeSecondStart + 1);
  const startedBattleId = (await battleIdText.textContent())?.slice(
    "対戦ID: ".length,
  );
  if (!startedBattleId) throw new Error("Started battle id missing");
  await fillBattleId(workspace, startedBattleId);
  await workspace.getByRole("button", { name: "開く", exact: true }).click();
  await expect(
    workspace.getByText(
      "保存内容を復元しました。端末に記録がない対戦はクラウドから取得します。",
      { exact: true },
    ),
  ).toBeVisible();
  await expect(editor).toHaveAttribute("data-phase", "active");
  await expect(phaseSummary).toHaveText(/^対戦状況: 対戦中$/);
  await expect(
    opponent.getByRole("combobox", { name: "相手枠1", exact: true }).first(),
  ).toHaveValue("beta");
  await expect(ownSelection).toHaveValue("selected");
  await expect(ownOrder).toHaveValue("1");
  const reason = workspace.getByLabel("理由", { exact: true });
  const memo = workspace.getByRole("textbox", { name: "メモ", exact: true });
  await reason.fill("未保存の終了理由");
  await memo.fill("未保存のメモ");
  const open = workspace.getByRole("button", { name: "開く", exact: true });
  await expect(open).toBeEnabled();
  const phaseText = await phaseSummary.textContent();
  const currentBattleId = (await battleIdText.textContent())?.slice(
    "対戦ID: ".length,
  );
  if (!currentBattleId) throw new Error("Current battle id missing");
  await page.evaluate((keepId) => {
    const get = IDBObjectStore.prototype.get;
    IDBObjectStore.prototype.get = function (key) {
      if (this.name === "editors" && key !== keepId)
        throw new DOMException("Read failed", "UnknownError");
      return get.call(this, key);
    };
  }, currentBattleId);
  await fillBattleId(workspace, crypto.randomUUID());
  await open.click();
  await expect(
    workspace.getByText(
      "操作・保存に失敗しました。未保存の入力は画面に保持しています。ID・合法性・接続・別タブとの競合を確認してください。",
      { exact: true },
    ),
  ).toBeVisible();
  await expect(reason).toHaveValue("未保存の終了理由");
  await expect(memo).toHaveValue("未保存のメモ");
  await expect(editor).toHaveAttribute("data-phase", "active");
  await expect(phaseSummary).toHaveText(phaseText ?? "");
  await expect(battleIdText).toHaveText(`対戦ID: ${currentBattleId}`);
  await navigation
    .getByRole("button", { name: "自由計算", exact: true })
    .click();
  await expect(workspace).toBeHidden();
  await navigation
    .getByRole("button", { name: "対戦ワークスペース", exact: true })
    .click();
  await expect(
    opponent.getByRole("combobox", { name: "相手枠1", exact: true }).first(),
  ).toHaveValue("beta");
  await expect(ownSelection).toHaveValue("selected");
  await page.screenshot({
    path: test.info().outputPath("task-29-active.png"),
    fullPage: true,
  });
  const targets = workspace.getByRole("region", {
    name: "計算対象",
    exact: true,
  });
  await targets
    .getByRole("button", { name: "1: 試験甲（先発）", exact: true })
    .click();
  await targets.getByRole("button", { name: "1: 試験乙", exact: true }).click();
  await targets
    .getByLabel("相手の全習得技を展開（未対応技も表示）", { exact: true })
    .check();
  const actual = targets.getByRole("region", {
    name: "実際の状態で計算",
    exact: true,
  });
  await expect(actual.locator("tbody tr")).toHaveCount(6);
  await expect(
    actual.locator("tbody tr").first().locator("td").last(),
  ).toHaveText(/\d+–\d+/);
  await expect(
    opponent.getByRole("combobox", { name: "選出", exact: true }).first(),
  ).toHaveValue("unknown");
  await actual.screenshot({
    path: test.info().outputPath("task-28-calculation.png"),
  });
  const points = targets.getByRole("spinbutton", { name: "攻撃配分" });
  await points.fill("10");
  const revealedMove = opponent.getByRole("combobox", {
    name: "枠1の判明技1",
    exact: true,
  });
  await revealedMove.selectOption({ index: 1 });
  await expect(points).toHaveValue("10");
  await expect(
    targets.getByLabel("相手の全習得技を展開（未対応技も表示）", {
      exact: true,
    }),
  ).toBeChecked();
  const actualStates = workspace.locator(".battle-center");
  const virtualStates = workspace.locator(".battle-virtual");
  await actualStates
    .getByRole("combobox", { name: "現在の特性", exact: true })
    .first()
    .selectOption("pressure");
  await actualStates
    .getByRole("combobox", { name: "現在の持ち物", exact: true })
    .first()
    .selectOption("choiceband");
  await workspace
    .getByRole("button", { name: "実際から仮想を作成", exact: true })
    .click();
  const virtual = targets.getByRole("region", {
    name: "仮想の状態で計算",
    exact: true,
  });
  await expect(
    virtual.locator("tbody tr").first().locator("td").last(),
  ).toHaveText(/\d+–\d+/);
  await virtualStates
    .getByRole("combobox", { name: "現在の特性", exact: true })
    .first()
    .selectOption("");
  await virtualStates
    .getByRole("button", { name: "現在の持ち物をなしにする", exact: true })
    .first()
    .click();
  await expect(
    actualStates
      .getByRole("combobox", { name: "現在の持ち物", exact: true })
      .first(),
  ).toHaveValue("choiceband");
  await expect(
    virtualStates
      .getByRole("combobox", { name: "現在の持ち物", exact: true })
      .first(),
  ).toHaveValue("");
  await page.reload();
  await workspace
    .getByRole("button", { name: "端末の保存対戦を表示", exact: true })
    .click();
  const saved = workspace.getByRole("combobox", {
    name: "端末の保存対戦",
    exact: true,
  });
  const battleId = await saved.locator("option").nth(1).getAttribute("value");
  expect(battleId).toBeTruthy();
  await saved.selectOption(battleId as string);
  await workspace.getByRole("button", { name: "開く", exact: true }).click();
  await expect(editor).toHaveAttribute("data-phase", "active");
  await expect(phaseSummary).toHaveText(/^対戦状況: 対戦中$/);
  await expect(
    opponent.getByRole("combobox", { name: "相手枠1", exact: true }).first(),
  ).toHaveValue("beta");
  await expect(ownSelection).toHaveValue("selected");
  await expect(ownOrder).toHaveValue("1");
  await expect(
    workspace.getByText("先発: 試験甲 / 選出順: 1. 試験甲", {
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    opponent.getByRole("combobox", { name: "選出", exact: true }).first(),
  ).toHaveValue("unknown");
  await expect(
    workspace.getByRole("button", { name: "仮想を閉じる", exact: true }),
  ).toBeEnabled();
  await expect(
    actualStates
      .getByRole("combobox", { name: "現在の特性", exact: true })
      .first(),
  ).toHaveValue("pressure");
  await expect(
    virtualStates
      .getByRole("combobox", { name: "現在の特性", exact: true })
      .first(),
  ).toHaveValue("");
  await expect(
    actualStates
      .getByRole("combobox", { name: "現在の持ち物", exact: true })
      .first(),
  ).toHaveValue("choiceband");
  await expect(
    virtualStates
      .getByRole("combobox", { name: "現在の持ち物", exact: true })
      .first()
      .locator("option:checked"),
  ).toHaveText("なし");
  await expect(
    workspace.getByRole("button", { name: "対戦開始", exact: true }),
  ).toBeDisabled();
  const screenshotDir = resolve("test-results/task-113-screenshots");
  await mkdir(screenshotDir, { recursive: true });
  for (const width of widths)
    await copyFile(
      test.info().outputPath(`task-113-${width}.png`),
      join(screenshotDir, `task-113-${width}.png`),
    );
});

test("対戦開始時のルール違反を拒否し、選出・入力・Undoを保持して再読込と保存済み対戦の復元を確認する", async ({
  page,
}) => {
  const prepared = fixture("alpha").battle;
  const battle = {
    ...prepared,
    status: "preparing" as const,
    versions: {
      rulesetId: "synthetic",
      dataVersion: catalog.dataVersion,
      engineVersion: "m02-v2",
    },
    own: prepared.own.map((slot) =>
      slot?.startBuild
        ? {
            ...slot,
            startBuild: {
              ...slot.startBuild,
              abilityId: "pressure",
              itemId: null,
              natureId: "hardy",
              level: 51,
              moves: ["tackle"],
              statPoints: { hp: 0, atk: 0, def: 0, spa: 0, spd: 0, spe: 0 },
            },
          }
        : slot,
    ),
  };
  const activeBattle = {
    ...battle,
    id: crypto.randomUUID(),
    status: "active" as const,
  };
  await mockOwner(page, "task-96-battle-start-e2e");
  await page.route("**/api/catalog**", (route) =>
    route.fulfill({ json: catalog }),
  );
  for (const saved of [battle, activeBattle])
    await page.route(`**/api/resources/${saved.id}`, (route) =>
      route.fulfill({
        json: {
          resourceId: saved.id,
          revision: saved.revision,
          payload: saved,
        },
      }),
    );
  for (const saved of [battle, activeBattle])
    await page.route(`**/api/resources/${saved.id}/lease`, (route) =>
      route.fulfill({
        json: { token: "10000000-0000-4000-8000-000000000002" },
      }),
    );
  await page.route("**/api/temporary/**", (route) =>
    route.fulfill({ status: 404 }),
  );
  await page.route("**/api/sync", (route) =>
    route.fulfill({ status: 503, json: {} }),
  );
  await page.goto("/");
  const workspace = page.getByRole("region", {
    name: "対戦ワークスペース",
    exact: true,
  });
  const editor = workspace.getByRole("region", {
    name: "対戦編集",
    exact: true,
  });
  const open = workspace.getByRole("button", { name: "開く", exact: true });
  const openBattle = async (id: string) => {
    await fillBattleId(workspace, id);
    await open.click();
    await expect(editor).toBeVisible();
  };
  await openBattle(battle.id);
  await expect(editor).toHaveAttribute("data-phase", "preparing");
  await expect(editor.getByRole("alert")).toHaveCount(0);
  const ownSelection = workspace
    .getByRole("region", { name: "自分の6枠", exact: true })
    .getByRole("combobox", { name: "選出", exact: true });
  const ownOrder = workspace
    .getByRole("region", { name: "自分の6枠", exact: true })
    .getByRole("combobox", { name: "選出順", exact: true });
  await ownSelection.selectOption("selected");
  await ownOrder.selectOption("1");
  const opponentSelection = workspace
    .getByRole("region", { name: "相手の6枠", exact: true })
    .getByRole("combobox", { name: "相手枠1", exact: true })
    .first();
  await opponentSelection.selectOption("beta");
  await expect(opponentSelection).toHaveValue("beta");
  await workspace.getByText("選出中の計算を表示", { exact: true }).click();
  const weather = workspace
    .locator(".battle-center")
    .getByRole("combobox", { name: "天候", exact: true })
    .first();
  await weather.selectOption("rain");
  await expect(weather).toHaveValue("rain");
  await expect(open).toBeEnabled();
  const start = workspace.getByRole("button", {
    name: "対戦開始",
    exact: true,
  });
  const undo = workspace.getByRole("button", { name: "元に戻す", exact: true });
  await expect(undo).toBeEnabled();
  for (let attempt = 0; attempt < 2; attempt++) {
    await start.click();
    await expect(editor).toHaveAttribute("data-phase", "preparing");
    await expect(editor.getByRole("alert")).toContainText(
      "対戦を開始できません",
    );
    await expect(editor.getByRole("alert")).toContainText(
      "レベルがルールの範囲外です",
    );
    await expect(ownSelection).toHaveValue("selected");
    await expect(ownOrder).toHaveValue("1");
    await expect(opponentSelection).toHaveValue("beta");
    await expect(weather).toHaveValue("rain");
    await expect(undo).toBeEnabled();
  }
  await page.reload();
  await openBattle(battle.id);
  await expect(editor).toHaveAttribute("data-phase", "preparing");
  await expect(editor.getByRole("alert")).toHaveCount(0);
  await expect(ownSelection).toHaveValue("selected");
  await expect(ownOrder).toHaveValue("1");
  await expect(opponentSelection).toHaveValue("beta");
  await workspace.getByText("選出中の計算を表示", { exact: true }).click();
  await expect(weather).toHaveValue("rain");
  await expect(undo).toBeEnabled();
  await start.click();
  await expect(editor).toHaveAttribute("data-phase", "preparing");
  await expect(editor.getByRole("alert")).toContainText("対戦を開始できません");
  await undo.click();
  await expect(weather).toHaveValue("");
  await expect(ownSelection).toHaveValue("selected");
  await expect(opponentSelection).toHaveValue("beta");
  await expect(open).toBeEnabled();
  await openBattle(activeBattle.id);
  await expect(editor).toHaveAttribute("data-phase", "active");
  await expect(editor.getByRole("alert")).toHaveCount(0);
  await expect(start).toBeDisabled();
});

test("競合後の最新編集を明示再送し、端末のUndoを保持する", async ({ page }) => {
  const { battle } = fixture();
  let cloud = structuredClone(battle);
  let conflict = true;
  const mutations: string[] = [];
  await page.route("**/api/me", (route) =>
    route.fulfill({ json: { id: "m05-conflict-e2e" } }),
  );
  await page.route("**/api/catalog**", (route) =>
    route.fulfill({ status: 503, json: {} }),
  );
  await page.route(`**/api/resources/${battle.id}`, (route) =>
    route.fulfill({
      json: { resourceId: cloud.id, revision: cloud.revision, payload: cloud },
    }),
  );
  await page.route(`**/api/resources/${battle.id}/lease`, (route) =>
    route.fulfill({
      json: { token: "10000000-0000-4000-8000-000000000002" },
    }),
  );
  await page.route("**/api/sync", (route) => {
    const input = route.request().postDataJSON();
    mutations.push(input.mutationId);
    if (conflict) {
      cloud = { ...cloud, revision: 1 };
      return route.fulfill({ status: 409, json: { revision: 1 } });
    }
    expect(input.baseRevision).toBe(cloud.revision);
    expect(input.payload.own).toEqual(battle.own);
    cloud = { ...input.payload, revision: cloud.revision + 1 };
    return route.fulfill({
      json: { resourceId: cloud.id, revision: cloud.revision },
    });
  });
  await page.goto("/");
  const workspace = page.getByRole("region", {
    name: "対戦ワークスペース",
    exact: true,
  });
  await fillBattleId(workspace, battle.id);
  await workspace.getByRole("button", { name: "開く", exact: true }).click();
  const states = workspace.locator(".battle-center");
  await states.getByLabel("最大HP", { exact: true }).fill("100");
  await states.getByLabel("最大HP", { exact: true }).blur();
  await expect.poll(() => mutations.length).toBeGreaterThan(0);
  await expect(workspace).toContainText("クラウド同期を停止しました", {
    timeout: 20000,
  });
  // This edit is newer than the rejected mutation.
  await states.getByLabel("正確HP", { exact: true }).fill("25");
  await states.getByLabel("正確HP", { exact: true }).blur();
  await expect(workspace).toContainText("端末に保存しました");
  await workspace
    .getByRole("button", { name: "この対戦の最新版と比較", exact: true })
    .click();
  await expect(
    workspace.getByRole("region", { name: "再送する端末の対戦" }),
  ).toContainText('"value": 25');
  conflict = false;
  await workspace
    .getByRole("button", { name: "確認した端末の最新編集を再送", exact: true })
    .click();
  await expect
    .poll(() => cloud.latest?.pokemon[0]?.state.currentHp, { timeout: 20000 })
    .toMatchObject({ kind: "exact", value: 25 });
  expect(new Set(mutations).size).toBeGreaterThan(1);
  await workspace
    .getByRole("button", { name: "元に戻す", exact: true })
    .click();
  await expect(states.getByLabel("正確HP", { exact: true })).toHaveValue("");
});

test("ゴミ箱の版を明示採用して同期を止め、端末の編集をUndoから復元する", async ({
  page,
}) => {
  const { battle } = fixture();
  let deleted = false;
  let writes = 0;
  const server = { ...battle, revision: 1 };
  await page.route("**/api/me", (route) =>
    route.fulfill({ json: { id: "m05-deleted-adoption-e2e" } }),
  );
  await page.route("**/api/catalog**", (route) =>
    route.fulfill({ status: 503, json: {} }),
  );
  await page.route(`**/api/resources/${battle.id}`, (route) =>
    route.fulfill(
      deleted
        ? { status: 410, json: {} }
        : {
            json: { resourceId: battle.id, revision: 0, payload: battle },
          },
    ),
  );
  await page.route(`**/api/resources/${battle.id}/state`, (route) =>
    route.fulfill({
      json: {
        resourceId: battle.id,
        revision: 1,
        payload: server,
        deleted: true,
      },
    }),
  );
  await page.route(`**/api/resources/${battle.id}/lease`, (route) =>
    route.fulfill({
      json: { token: "10000000-0000-4000-8000-000000000002" },
    }),
  );
  await page.route("**/api/sync", (route) => {
    writes++;
    deleted = true;
    return route.fulfill({ status: 410, json: {} });
  });
  await page.goto("/");
  const workspace = page.getByRole("region", {
    name: "対戦ワークスペース",
    exact: true,
  });
  await fillBattleId(workspace, battle.id);
  await workspace.getByRole("button", { name: "開く", exact: true }).click();
  await workspace.getByLabel("最大HP", { exact: true }).fill("100");
  await workspace.getByLabel("最大HP", { exact: true }).blur();
  await expect(workspace).toContainText("クラウド同期を停止しました", {
    timeout: 20000,
  });
  await workspace
    .getByRole("button", { name: "この対戦の最新版と比較", exact: true })
    .click();
  await expect(
    workspace.getByRole("button", {
      name: "確認した端末の最新編集を再送",
      exact: true,
    }),
  ).toBeDisabled();
  await workspace
    .getByRole("button", { name: "確認したサーバー版を採用", exact: true })
    .click();
  await expect(workspace).toContainText(
    "確認したゴミ箱の版を端末へ保存しました",
  );
  await expect(workspace.getByLabel("最大HP", { exact: true })).toHaveValue("");
  await workspace
    .getByRole("button", { name: "元に戻す", exact: true })
    .click();
  await expect(workspace.getByLabel("最大HP", { exact: true })).toHaveValue(
    "100",
  );
  await expect(workspace).toContainText("端末に保存しました。");
  const attempts = writes;
  await page.reload();
  await fillBattleId(workspace, battle.id);
  await workspace.getByRole("button", { name: "開く", exact: true }).click();
  await expect(workspace.getByLabel("最大HP", { exact: true })).toHaveValue(
    "100",
  );
  await page.waitForTimeout(6500);
  expect(writes).toBe(attempts);
  expect(deleted).toBe(true);
});

test("消失した対戦を別IDへ復旧し、再読込しても元IDを再作成しない", async ({
  page,
}) => {
  const battle = { ...fixture().battle, status: "preparing" as const };
  let missing = false;
  let originalWrites = 0;
  const created: (typeof battle)[] = [];
  await page.route("**/api/me", (route) =>
    route.fulfill({ json: { id: "m05-recovery-e2e" } }),
  );
  await page.route("**/api/catalog**", (route) =>
    route.fulfill({ status: 503, json: {} }),
  );
  await page.route(`**/api/resources/${battle.id}`, (route) =>
    route.fulfill(
      missing
        ? { status: 404, json: {} }
        : {
            json: {
              resourceId: battle.id,
              revision: battle.revision,
              payload: battle,
            },
          },
    ),
  );
  await page.route(`**/api/resources/${battle.id}/state`, (route) =>
    route.fulfill({ status: 404, json: {} }),
  );
  await page.route(`**/api/resources/${battle.id}/lease`, (route) =>
    route.fulfill({ json: { token: "10000000-0000-4000-8000-000000000002" } }),
  );
  await page.route("**/api/sync", (route) => {
    originalWrites++;
    missing = true;
    return route.fulfill({ status: 410, json: {} });
  });
  await page.route("**/api/resources", (route) => {
    if (route.request().method() !== "POST")
      return route.fulfill({ json: { items: [], nextCursor: null } });
    const payload = route.request().postDataJSON();
    created.push(payload);
    return route.fulfill({
      status: 201,
      json: { resourceId: payload.id, revision: 0 },
    });
  });
  await page.goto("/");
  const workspace = page.getByRole("region", {
    name: "対戦ワークスペース",
    exact: true,
  });
  await fillBattleId(workspace, battle.id);
  await workspace.getByRole("button", { name: "開く", exact: true }).click();
  await workspace
    .getByRole("region", { name: "自分の6枠", exact: true })
    .getByRole("combobox", { name: "選出", exact: true })
    .selectOption("selected");
  await expect(workspace).toContainText("クラウド同期を停止しました", {
    timeout: 20000,
  });
  await workspace
    .getByRole("button", { name: "この対戦の最新版と比較", exact: true })
    .click();
  await workspace
    .getByRole("button", {
      name: "確認した端末の編集を別IDに復旧",
      exact: true,
    })
    .click();
  await expect(workspace).toContainText("端末の編集を別IDに復旧しました");
  await expect.poll(() => created.length, { timeout: 20000 }).toBe(1);
  const copy = created[0];
  expect(copy?.id).not.toBe(battle.id);
  expect(copy?.own[0]?.selection).toMatchObject({ status: "selected" });
  const writes = originalWrites;
  await page.reload();
  await fillBattleId(workspace, battle.id);
  await workspace.getByRole("button", { name: "開く", exact: true }).click();
  await expect(workspace).toContainText("この端末記録は読み取り専用");
  await expect(
    workspace.getByRole("combobox", { name: "選出", exact: true }),
  ).toBeDisabled();
  await expect(
    workspace.getByRole("region", { name: "対戦準備の状態", exact: true }),
  ).toHaveCount(0);
  await page.waitForTimeout(6500);
  expect(originalWrites).toBe(writes);
  expect(created).toHaveLength(1);
});

function fixture(speciesId = raw.speciesId) {
  const versions = {
    rulesetId: "test",
    dataVersion: "test",
    engineVersion: "m02-v2",
  };
  const individual = individualSchema.parse({
    schemaVersion: 1,
    revision: 0,
    kind: "individual",
    id: raw.id,
    build: { ...raw, speciesId },
    boxId: null,
    memo: "原本",
  });
  const party = partySchema.parse({
    schemaVersion: 1,
    revision: 0,
    kind: "party",
    id: crypto.randomUUID(),
    name: "対戦試験",
    ...versions,
    slots: [raw.id, null, null, null, null, null],
  });
  const battle = prepareBattle(
    party,
    [individual],
    versions,
    () => ({ status: "legal", reasons: [] }),
    {
      id: crypto.randomUUID(),
      startedAt: "2026-12-06T00:00:00.000Z",
      nextPokemonId: () => crypto.randomUUID(),
    },
  );
  return { battle: activateBattle(battle), individual };
}

test("手持ちと対面の画像を使い分け、対象切替と画像404で旧表示を残さない", async ({
  page,
}) => {
  const { battle: prepared } = fixture("rotomwash");
  const targetSpecies = [
    { id: "rotomwash", nameJa: "試験甲" },
    { id: "tatsugiristretchymega", nameJa: "試験乙" },
    { id: "garchomp", nameJa: "試験丙" },
  ] as const;
  let battle = setOpponent(
    prepared,
    0,
    targetSpecies[0].id,
    crypto.randomUUID(),
  );
  battle = setOpponent(battle, 1, targetSpecies[1].id, crypto.randomUUID());
  battle = setOpponent(battle, 2, targetSpecies[2].id, crypto.randomUUID());
  if (!battle.latest) throw new Error("Missing battle state");
  const hpBySlot = [
    {
      maxHp: 200,
      currentHp: {
        kind: "exact" as const,
        value: 200,
        full: true,
        fainted: false,
      },
    },
    {
      maxHp: 150,
      currentHp: {
        kind: "exact" as const,
        value: 0,
        full: false,
        fainted: true,
      },
    },
    { maxHp: 175, currentHp: null },
  ];
  for (const [index, hp] of hpBySlot.entries()) {
    const member = battle.opponent[index];
    const row = battle.latest.pokemon.find(
      (entry) => entry.pokemonId === member?.id,
    );
    if (!row) throw new Error("Missing opponent state");
    row.maxHp = hp.maxHp;
    row.state.currentHp = hp.currentHp;
  }
  const battleCatalog = structuredClone(catalog);
  const seed = catalog.master.species[0];
  const ruleset = battleCatalog.master.rulesets[0];
  if (!seed || !ruleset) throw new Error("Missing catalog seed");
  battleCatalog.dataVersion = "test";
  battleCatalog.master.dataVersion = "test";
  battleCatalog.master.species.push(
    ...targetSpecies.map(({ id, nameJa }) => ({ ...seed, id, nameJa })),
  );
  battleCatalog.master.species.sort((first, second) =>
    first.id < second.id ? -1 : first.id > second.id ? 1 : 0,
  );
  ruleset.species.push(...targetSpecies.map(({ id }) => id));
  battleCatalog.sha256 = createHash("sha256")
    .update(encode(battleCatalog.master))
    .digest("hex");
  const imageRoot =
    "https://raw.githubusercontent.com/PokeAPI/sprites/d7b009d97244ac1454f6ef44ed808ad5b9f8edab/sprites/pokemon";
  const pixel = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
    "base64",
  );
  const missingImageUrl = `${imageRoot}/other/official-artwork/445.png`;
  await page.route(
    "https://raw.githubusercontent.com/PokeAPI/sprites/**",
    (route) =>
      route.fulfill(
        route.request().url() === missingImageUrl
          ? { status: 404 }
          : { status: 200, contentType: "image/png", body: pixel },
      ),
  );
  let cloud = structuredClone(battle);
  await mockOwner(page, "m05-images-e2e");
  await page.route("**/api/catalog**", (route) =>
    route.fulfill({ json: battleCatalog }),
  );
  await page.route(`**/api/resources/${battle.id}`, (route) =>
    route.fulfill({
      json: { resourceId: cloud.id, revision: cloud.revision, payload: cloud },
    }),
  );
  await page.route(`**/api/resources/${battle.id}/lease`, (route) =>
    route.fulfill({
      json: { token: "10000000-0000-4000-8000-000000000002" },
    }),
  );
  await page.route("**/api/temporary/**", (route) =>
    route.fulfill({ status: 404 }),
  );
  await page.route("**/api/sync", (route) => {
    const input = route.request().postDataJSON();
    cloud = { ...input.payload, revision: cloud.revision + 1 };
    return route.fulfill({
      json: { resourceId: cloud.id, revision: cloud.revision },
    });
  });
  await page.goto("/");
  const workspace = page.getByRole("region", {
    name: "対戦ワークスペース",
    exact: true,
  });
  await fillBattleId(workspace, battle.id);
  await workspace.getByRole("button", { name: "開く", exact: true }).click();
  const ownIcon = workspace
    .getByRole("region", { name: "自分の6枠", exact: true })
    .locator(".pokemon-frame")
    .first();
  await expect(ownIcon.locator("img")).toHaveAttribute(
    "src",
    `${imageRoot}/versions/generation-ix/champions/icons/10009.png`,
  );
  const opponent = workspace.getByRole("region", {
    name: "相手の6枠",
    exact: true,
  });
  const opponentCards = opponent.locator(".pokemon-frame");
  const field = workspace.getByRole("region", {
    name: "実際の場",
    exact: true,
  });
  const opponentField = field.locator(".battle-side-opponent");
  const opponentImageLoaded = () =>
    opponentField
      .locator("img")
      .evaluate(
        (node) =>
          node instanceof HTMLImageElement &&
          node.complete &&
          node.naturalWidth > 0,
      );
  await opponent
    .getByRole("button", { name: "試験甲を場に出す", exact: true })
    .click();
  await opponentField.scrollIntoViewIfNeeded();
  await expect(opponentField.locator("img")).toHaveAttribute(
    "src",
    `${imageRoot}/other/official-artwork/10009.png`,
  );
  await expect(opponentCards.nth(0)).toContainText("HP: 200 / 200");
  await expect(opponentField.locator(".battle-hp")).toHaveText("HP: 200 / 200");
  await expect.poll(opponentImageLoaded).toBe(true);
  await opponentField.screenshot({
    path: test.info().outputPath("task-66-opponent-image.png"),
  });
  const previousImage = await opponentField.locator("img").elementHandle();
  await opponent
    .getByRole("button", { name: "試験乙を場に出す", exact: true })
    .click();
  await opponentField.scrollIntoViewIfNeeded();
  await expect(opponentField.locator("img")).toHaveAttribute(
    "src",
    `${imageRoot}/other/official-artwork/10324.png`,
  );
  await expect(opponentField.locator('img[src$="/10009.png"]')).toHaveCount(0);
  await expect(opponentField).not.toContainText("試験甲");
  await expect(opponentField).toContainText("試験乙");
  await expect(opponentCards.nth(1)).toContainText("HP: 0 / 150");
  await expect(opponentField.locator(".battle-hp")).toHaveText("HP: 0 / 150");
  await expect
    .poll(
      async () => previousImage?.evaluate((node) => node.isConnected) ?? true,
    )
    .toBe(false);
  await expect.poll(opponentImageLoaded).toBe(true);
  await opponentField.screenshot({
    path: test.info().outputPath("task-66-opponent-image-switched.png"),
  });
  const missingImageResponse = page.waitForResponse(
    (response) => response.url() === missingImageUrl,
  );
  await opponent
    .getByRole("button", { name: "試験丙を場に出す", exact: true })
    .click();
  await opponentField.scrollIntoViewIfNeeded();
  expect((await missingImageResponse).status()).toBe(404);
  await expect(opponentField.locator("img")).toHaveCount(0);
  await expect(opponentField.locator(".pokemon-placeholder")).toBeVisible();
  await expect(opponentField).toContainText("試験丙");
  await expect(opponentField).toContainText("画像を表示できません");
  await expect(opponentCards.nth(2)).toContainText("HP: 不明");
  await expect(opponentField.locator(".battle-hp")).toHaveText("HP: 不明");
  await opponentField.screenshot({
    path: test.info().outputPath("task-66-opponent-image-missing.png"),
  });
});

test("計算対象を切り替えると中央列の場と双方の技が追従し、Undoを増やさない", async ({
  page,
}) => {
  const longTargetNames = {
    ownA: "TASK-73 自分側の長い表示名を持つ試験対象甲",
    ownB: "TASK-73 自分側の長い表示名を持つ試験対象乙",
    oppA: "TASK-73 相手側の長い表示名を持つ試験対象甲",
    oppB: "TASK-73 相手側の長い表示名を持つ試験対象乙",
  } as const;
  const targetSpecies = [
    { id: "task73owna", nameJa: longTargetNames.ownA },
    { id: "task73ownb", nameJa: longTargetNames.ownB },
    { id: "task73oppa", nameJa: longTargetNames.oppA },
    { id: "task73oppb", nameJa: longTargetNames.oppB },
  ] as const;
  const battleCatalog = structuredClone(catalog);
  const seed = battleCatalog.master.species[0];
  const ruleset = battleCatalog.master.rulesets[0];
  if (!seed || !ruleset) throw new Error("Missing catalog seed");
  battleCatalog.dataVersion = "test";
  battleCatalog.master.dataVersion = "test";
  battleCatalog.master.species = targetSpecies.map(({ id, nameJa }) => ({
    ...seed,
    id,
    nameJa,
  }));
  battleCatalog.master.species.sort((first, second) =>
    first.id < second.id ? -1 : first.id > second.id ? 1 : 0,
  );
  ruleset.species = targetSpecies.map(({ id }) => id);
  battleCatalog.sha256 = createHash("sha256")
    .update(encode(battleCatalog.master))
    .digest("hex");
  const versions = {
    rulesetId: "synthetic",
    dataVersion: "test",
    engineVersion: "m02-v2",
  };
  const ownIndividuals = targetSpecies
    .slice(0, 2)
    .map(({ id: speciesId }, index) => {
      const id = crypto.randomUUID();
      return individualSchema.parse({
        schemaVersion: 1,
        revision: 0,
        kind: "individual",
        id,
        build: {
          ...raw,
          id,
          speciesId,
          abilityId: "pressure",
          itemId: null,
          natureId: "hardy",
          level: 50,
          moves: index === 0 ? ["tackle"] : ["bodyslam"],
          statPoints: { hp: 0, atk: 0, def: 0, spa: 0, spd: 0, spe: 0 },
        },
        boxId: null,
        memo: "TASK-73",
      });
    });
  const party = partySchema.parse({
    schemaVersion: 1,
    revision: 0,
    kind: "party",
    id: crypto.randomUUID(),
    name: "対象切替試験",
    ...versions,
    slots: [
      ownIndividuals[0]?.id,
      ownIndividuals[1]?.id,
      null,
      null,
      null,
      null,
    ],
  });
  const ownPokemonIds = [crypto.randomUUID(), crypto.randomUUID()];
  let ownPokemonIndex = 0;
  let battle = prepareBattle(
    party,
    ownIndividuals,
    versions,
    () => ({ status: "legal", reasons: [] }),
    {
      id: crypto.randomUUID(),
      startedAt: "2026-12-28T00:00:00.000Z",
      nextPokemonId: () => ownPokemonIds[ownPokemonIndex++] as string,
    },
  );
  const [opponentA, opponentB] = [
    uuidSchema.parse(crypto.randomUUID()),
    uuidSchema.parse(crypto.randomUUID()),
  ] as const;
  for (const [index, pokemonId] of [opponentA, opponentB].entries()) {
    battle = setOpponent(
      battle,
      index,
      targetSpecies[index + 2]?.id ?? null,
      pokemonId,
    );
    battle = revealBattleInfo(battle, {
      schemaVersion: 1,
      revision: 0,
      pokemonId,
      moves: [showdownIdSchema.parse(index === 0 ? "bodyslam" : "tackle")],
      abilityId: null,
      itemId: { kind: "unknown" },
    });
  }
  if (!battle.latest) throw new Error("Missing battle state");
  const [ownActive] = battle.own;
  const [opponentActive] = battle.opponent;
  if (!ownActive || !opponentActive)
    throw new Error("Missing active battle member");
  battle.latest.activeSlots = {
    own: [ownActive.id],
    opponent: [opponentActive.id],
  };
  const hp = [100, 80, 120, 60] as const;
  battle.latest.pokemon.forEach((row, index) => {
    row.maxHp = 155;
    row.state.currentHp = {
      kind: "exact",
      value: hp[index] as number,
      full: false,
      fainted: false,
    };
  });
  battle = activateBattle(setLatestState(battle, battle.latest));

  await mockOwner(page, "task-73-target-e2e");
  await page.route("**/api/catalog**", (route) =>
    route.fulfill({ json: battleCatalog }),
  );
  await page.route(`**/api/resources/${battle.id}`, (route) =>
    route.fulfill({
      json: {
        resourceId: battle.id,
        revision: battle.revision,
        payload: battle,
      },
    }),
  );
  await page.route(`**/api/resources/${battle.id}/lease`, (route) =>
    route.fulfill({
      json: { token: "10000000-0000-4000-8000-000000000002" },
    }),
  );
  await page.route("**/api/temporary/**", (route) =>
    route.fulfill({ status: 404 }),
  );
  await page.route("**/api/sync", (route) => route.abort());
  await page.goto("/");
  const workspace = page.getByRole("region", {
    name: "対戦ワークスペース",
    exact: true,
  });
  await fillBattleId(workspace, battle.id);
  await workspace.getByRole("button", { name: "開く", exact: true }).click();

  const field = workspace.locator(".battle-field");
  await expect(field).toHaveAttribute("aria-label", "実際の場");
  const ownField = field.locator(".battle-side-own");
  const opponentField = field.locator(".battle-side-opponent");
  const targets = workspace.getByRole("region", {
    name: "計算対象",
    exact: true,
  });
  const actual = targets.getByRole("region", {
    name: "実際の状態で計算",
    exact: true,
  });
  const undo = workspace.getByRole("button", { name: "元に戻す", exact: true });
  const expectRows = async (ownMove: string, opponentMove: string) => {
    await expect(actual.locator("tbody tr")).toHaveCount(4);
    await expect(actual.locator("tbody tr td:nth-child(2)")).toHaveText([
      ownMove,
      ownMove,
      opponentMove,
      opponentMove,
    ]);
    await expect(actual.locator("tbody tr td:last-child")).toHaveText([
      /\d+–\d+/,
      /\d+–\d+/,
      /\d+–\d+/,
      /\d+–\d+/,
    ]);
    await expect(actual.getByRole("alert")).toHaveText(
      "未検証の条件を含みます。計算結果は参考値です。",
    );
  };

  await expect(ownField).toContainText(longTargetNames.ownA);
  await expect(ownField).toContainText("HP: 100 / 155");
  await expect(opponentField).toContainText(longTargetNames.oppA);
  await expect(opponentField).toContainText("HP: 120 / 155");
  await expect(undo).toBeDisabled();
  await expectRows("試験技一", "試験技二");
  await workspace.locator(".battle-center").screenshot({
    path: test.info().outputPath("task-73-target-before.png"),
  });

  const ownTarget = targets.getByRole("button", {
    name: `2: ${longTargetNames.ownB}`,
    exact: true,
  });
  await ownTarget.click();
  await expect(ownTarget).toHaveAttribute("aria-pressed", "true");
  await expect(field).toHaveAttribute("aria-label", "計算対象の場");
  await expect(
    field.getByRole("heading", { name: "自分の計算対象", exact: true }),
  ).toBeVisible();
  await expect(ownField).toContainText(longTargetNames.ownB);
  await expect(ownField).toContainText("HP: 80 / 155");
  await expect(ownField).toContainText(`実際の場: ${longTargetNames.ownA}`);
  await expect(opponentField).toContainText(longTargetNames.oppA);
  await expect(opponentField).toContainText("HP: 120 / 155");
  await expectRows("試験技二", "試験技二");
  await expect(undo).toBeDisabled();

  const opponentTarget = targets.getByRole("button", {
    name: `2: ${longTargetNames.oppB}`,
    exact: true,
  });
  await opponentTarget.click();
  await expect(opponentTarget).toHaveAttribute("aria-pressed", "true");
  await expect(
    field.getByRole("heading", { name: "相手の計算対象", exact: true }),
  ).toBeVisible();
  await expect(ownField).toContainText(longTargetNames.ownB);
  await expect(ownField).toContainText("HP: 80 / 155");
  await expect(ownField).toContainText(`実際の場: ${longTargetNames.ownA}`);
  await expect(opponentField).toContainText(longTargetNames.oppB);
  await expect(opponentField).toContainText("HP: 60 / 155");
  await expect(opponentField).toContainText(
    `実際の場: ${longTargetNames.oppA}`,
  );
  await expectRows("試験技二", "試験技一");
  await expect(undo).toBeDisabled();
  await workspace.locator(".battle-center").screenshot({
    path: test.info().outputPath("task-73-target-after.png"),
  });

  const center = workspace.locator(".battle-center");
  const ownFieldName = ownField.locator(
    ".pokemon-frame > span:not(.pokemon-placeholder)",
  );
  const opponentFieldName = opponentField.locator(
    ".pokemon-frame > span:not(.pokemon-placeholder)",
  );
  for (const width of [1440, 1050, 650, 390]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 1000 });
    const centerBox = await center.boundingBox();
    if (!centerBox) throw new Error(`Missing center column at ${width}px`);
    expect(centerBox.x).toBeGreaterThanOrEqual(0);
    expect(centerBox.x + centerBox.width).toBeLessThanOrEqual(width);
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBeLessThanOrEqual(width);
    await expect
      .poll(() =>
        center.evaluate((element) => ({
          columnFits: element.scrollWidth <= element.clientWidth + 1,
          contentFits: Array.from(
            element.querySelectorAll(
              ".battle-field, .battle-side, .battle-comparisons > section, table",
            ),
          ).every((child) => child.scrollWidth <= child.clientWidth + 1),
        })),
      )
      .toEqual({ columnFits: true, contentFits: true });
    await expect(ownTarget).toBeVisible();
    await expect(opponentTarget).toBeVisible();
    await expect(ownFieldName).toBeVisible();
    await expect(ownFieldName).toContainText(longTargetNames.ownB);
    await expect(ownField).toContainText(`実際の場: ${longTargetNames.ownA}`);
    await expect(opponentFieldName).toBeVisible();
    await expect(opponentFieldName).toContainText(longTargetNames.oppB);
    await expect(opponentField).toContainText(
      `実際の場: ${longTargetNames.oppA}`,
    );
    await expectRows("試験技二", "試験技一");
  }

  const ownSendOut = workspace.getByRole("button", {
    name: `${longTargetNames.ownB}を場に出す`,
    exact: true,
  });
  const opponentSendOut = workspace.getByRole("button", {
    name: `${longTargetNames.oppB}を場に出す`,
    exact: true,
  });
  await expect(ownSendOut).toBeVisible();
  await expect(opponentSendOut).toBeVisible();
  await ownSendOut.click();
  await opponentSendOut.click();
  await expect(field).toHaveAttribute("aria-label", "実際の場");
  await expect(ownField).toContainText(longTargetNames.ownB);
  await expect(ownField).toContainText("HP: 80 / 155");
  await expect(opponentField).toContainText(longTargetNames.oppB);
  await expect(opponentField).toContainText("HP: 60 / 155");
  await expectRows("試験技二", "試験技一");

  await undo.click();
  await expect(ownField).toContainText(longTargetNames.ownB);
  await expect(ownField).toContainText("HP: 80 / 155");
  await expect(opponentField).toContainText(longTargetNames.oppA);
  await expect(opponentField).toContainText("HP: 120 / 155");
  await expectRows("試験技二", "試験技二");

  await undo.click();
  await expect(ownField).toContainText(longTargetNames.ownA);
  await expect(ownField).toContainText("HP: 100 / 155");
  await expect(opponentField).toContainText(longTargetNames.oppA);
  await expect(opponentField).toContainText("HP: 120 / 155");
  await expectRows("試験技一", "試験技二");

  const redo = workspace.getByRole("button", { name: "やり直す", exact: true });
  await redo.click();
  await expect(ownField).toContainText(longTargetNames.ownB);
  await expect(ownField).toContainText("HP: 80 / 155");
  await expect(opponentField).toContainText(longTargetNames.oppA);
  await expect(opponentField).toContainText("HP: 120 / 155");
  await expectRows("試験技二", "試験技二");

  await redo.click();
  await expect(ownField).toContainText(longTargetNames.ownB);
  await expect(ownField).toContainText("HP: 80 / 155");
  await expect(opponentField).toContainText(longTargetNames.oppB);
  await expect(opponentField).toContainText("HP: 60 / 155");
  await expectRows("試験技二", "試験技一");
});

test("対戦を復元し、HPと仮想を独立保存して再読込・Undo・終了する", async ({
  page,
}) => {
  const owner = "m05-editor-e2e";
  const speciesId = "tatsugiristretchymega";
  const { battle, individual } = fixture(speciesId);
  await page.route(
    "https://raw.githubusercontent.com/PokeAPI/sprites/**",
    (route) => route.fulfill({ status: 404 }),
  );
  let cloud = structuredClone(battle);
  let connected = true;
  const sent: (typeof battle)[] = [];
  await page.route("**/api/me", (route) =>
    connected ? route.fulfill({ json: { id: owner } }) : route.abort(),
  );
  await page.route("**/api/catalog**", (route) =>
    route.fulfill({ status: 503, json: {} }),
  );
  await page.route(`**/api/resources/${battle.id}`, (route) =>
    route.fulfill({
      json: { resourceId: cloud.id, revision: cloud.revision, payload: cloud },
    }),
  );
  await page.route(`**/api/resources/${battle.id}/lease`, (route) =>
    route.fulfill({
      json: { token: "10000000-0000-4000-8000-000000000002" },
    }),
  );
  await page.route(`**/api/temporary/${battle.id}`, (route) =>
    route.fulfill({ status: 404 }),
  );
  await page.route("**/api/sync", (route) => {
    const input = route.request().postDataJSON();
    expect(input.resourceId).toBe(battle.id);
    expect(input.baseRevision).toBe(cloud.revision);
    expect(input.payload.own[0].startBuild).toEqual(battle.own[0]?.startBuild);
    cloud = { ...input.payload, revision: cloud.revision + 1 };
    sent.push(structuredClone(cloud));
    return route.fulfill({
      json: { resourceId: cloud.id, revision: cloud.revision },
    });
  });
  await page.goto("/");
  const workspace = page.getByRole("region", {
    name: "対戦ワークスペース",
    exact: true,
  });
  const open = async () => {
    await fillBattleId(workspace, battle.id);
    await workspace.getByRole("button", { name: "開く", exact: true }).click();
    await expect(
      workspace.getByRole("region", { name: "対戦編集", exact: true }),
    ).toBeVisible();
  };
  await open();
  await expect(workspace).toContainText(
    "端末の保存内容を復元しました。記録された版のカタログを取得・検証できません。",
  );
  const sendOut = workspace
    .getByRole("region", { name: "自分の6枠", exact: true })
    .getByRole("button", { name: /を場に出す/ });
  await sendOut.focus();
  await page.keyboard.press("Enter");
  const field = workspace.getByRole("region", {
    name: "実際の場",
    exact: true,
  });
  await expect(field).toContainText("名称不明");
  const box = async (selector: string) => {
    const value = await workspace.locator(selector).boundingBox();
    if (!value) throw new Error(`Missing battle column: ${selector}`);
    return value;
  };
  const measureColumns = async () => {
    const [own, center, side, known] = await Promise.all([
      box(".battle-own"),
      box(".battle-center"),
      box(".battle-side-column"),
      box(".battle-known"),
    ]);
    return { own, center, side, known };
  };
  const frame = workspace.locator(".battle-own .pokemon-frame").first();
  await frame.scrollIntoViewIfNeeded();
  type ColumnBoxes = Awaited<ReturnType<typeof measureColumns>>;
  const verifyNameControlSeparation = async () => {
    const overlaps = await workspace
      .locator(".battle-columns > section, .battle-side-column > section")
      .evaluateAll((sections) =>
        sections.flatMap((section) => {
          const names = Array.from(
            section.querySelectorAll(
              ".pokemon-frame > span:not(.pokemon-placeholder)",
            ),
          );
          const controls = Array.from(
            section.querySelectorAll("button, input, select, textarea"),
          );
          return names.flatMap((name) => {
            const nameRect = name.getBoundingClientRect();
            if (!nameRect.width || !nameRect.height) return [];
            return controls.flatMap((control) => {
              const controlRect = control.getBoundingClientRect();
              if (!controlRect.width || !controlRect.height) return [];
              const horizontal =
                Math.min(nameRect.right, controlRect.right) -
                Math.max(nameRect.left, controlRect.left);
              const vertical =
                Math.min(nameRect.bottom, controlRect.bottom) -
                Math.max(nameRect.top, controlRect.top);
              return horizontal > 0.5 && vertical > 0.5
                ? [
                    `${name.textContent?.trim()}: ${
                      control.getAttribute("aria-label") ??
                      control.textContent?.trim() ??
                      control.tagName
                    }`,
                  ]
                : [];
            });
          });
        }),
      );
    expect(overlaps).toEqual([]);
  };
  const verifyColumnsFit = async (width: number, layout: ColumnBoxes) => {
    const boxes = Object.values(layout);
    for (const [index, first] of boxes.entries()) {
      expect(first.x).toBeGreaterThanOrEqual(0);
      expect(first.x + first.width).toBeLessThanOrEqual(width);
      for (const second of boxes.slice(index + 1)) {
        const horizontal =
          Math.min(first.x + first.width, second.x + second.width) -
          Math.max(first.x, second.x);
        const vertical =
          Math.min(first.y + first.height, second.y + second.height) -
          Math.max(first.y, second.y);
        expect(horizontal > 0.5 && vertical > 0.5).toBe(false);
      }
    }
    expect(
      await workspace
        .locator(".battle-columns > section, .battle-side-column > section")
        .evaluateAll((sections) =>
          sections.every(
            (section) => section.scrollWidth <= section.clientWidth + 1,
          ),
        ),
    ).toBe(true);
    const [mockBox, virtualBox] = await Promise.all([
      box(".battle-mock"),
      box(".battle-virtual"),
    ]);
    expect(virtualBox.y).toBeGreaterThanOrEqual(mockBox.y + mockBox.height - 1);
    expect(Math.abs(virtualBox.x - mockBox.x)).toBeLessThanOrEqual(1);
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBeLessThanOrEqual(width);
    const fieldName = workspace.locator(
      ".battle-side-own .pokemon-frame > span:not(.pokemon-placeholder)",
    );
    await expect(fieldName).toBeVisible();
    await expect(fieldName).toContainText("名称不明");
    const frameName = frame.locator(":scope > span:not(.pokemon-placeholder)");
    await expect(frameName).toBeVisible();
    await expect(frameName).toContainText("名称不明");
    await expect(frame.locator(".pokemon-placeholder")).toBeVisible();
    await expect(
      frame.locator("small", { hasText: "画像を表示できません" }),
    ).toBeVisible();
    await verifyNameControlSeparation();
  };
  const verifySingleColumn = (layout: ColumnBoxes) => {
    expect(layout.own.y).toBeLessThan(layout.center.y);
    expect(layout.center.y).toBeLessThan(layout.side.y);
    expect(layout.side.y).toBeLessThan(layout.known.y);
    for (const box of Object.values(layout)) {
      expect(Math.abs(box.x - layout.own.x)).toBeLessThanOrEqual(1);
      expect(Math.abs(box.width - layout.own.width)).toBeLessThanOrEqual(1);
    }
  };
  const verifyThreeColumns = (layout: ColumnBoxes) => {
    expect(layout.own.x).toBeLessThan(layout.center.x);
    expect(layout.center.x).toBeLessThan(layout.side.x);
    const firstRow = [layout.own, layout.center, layout.side];
    expect(
      Math.max(...firstRow.map((box) => box.y)) -
        Math.min(...firstRow.map((box) => box.y)),
    ).toBeLessThanOrEqual(24);
    expect(layout.known.y).toBeGreaterThanOrEqual(
      Math.max(...firstRow.map((box) => box.y + box.height)) - 24,
    );
    const start = layout.own.x;
    const end = layout.center.x + layout.center.width;
    expect(Math.abs(layout.known.x - start)).toBeLessThanOrEqual(1);
    expect(
      Math.abs(layout.known.x + layout.known.width - end),
    ).toBeLessThanOrEqual(1);
  };
  const verifyTwoColumns = (layout: ColumnBoxes) => {
    expect(layout.own.x).toBeLessThan(layout.center.x);
    expect(Math.abs(layout.own.y - layout.center.y)).toBeLessThanOrEqual(24);
    const firstRowBottom = Math.max(
      layout.own.y + layout.own.height,
      layout.center.y + layout.center.height,
    );
    const start = layout.own.x;
    const end = layout.center.x + layout.center.width;
    expect(layout.side.y).toBeGreaterThanOrEqual(firstRowBottom);
    expect(Math.abs(layout.side.x - start)).toBeLessThanOrEqual(1);
    expect(
      Math.abs(layout.side.x + layout.side.width - end),
    ).toBeLessThanOrEqual(1);
    expect(layout.known.y).toBeGreaterThanOrEqual(
      layout.side.y + layout.side.height,
    );
    expect(Math.abs(layout.known.x - start)).toBeLessThanOrEqual(1);
    expect(
      Math.abs(layout.known.x + layout.known.width - end),
    ).toBeLessThanOrEqual(1);
  };
  await page.setViewportSize({ width: 1440, height: 1000 });
  const columns = workspace.locator(".battle-columns");
  expect(
    await columns
      .locator(":scope > *")
      .evaluateAll((sections) =>
        sections.map((section) =>
          [
            "battle-own",
            "battle-center",
            "battle-side-column",
            "battle-known",
          ].find((name) => section.classList.contains(name)),
        ),
      ),
  ).toEqual([
    "battle-own",
    "battle-center",
    "battle-side-column",
    "battle-known",
  ]);
  await expect(
    workspace.locator(".battle-side-column > .battle-mock"),
  ).toHaveCount(1);
  await expect(
    workspace.locator(".battle-side-column > .battle-virtual"),
  ).toHaveCount(1);
  await expect(workspace.locator(".battle-center .battle-virtual")).toHaveCount(
    0,
  );
  const desktop = await measureColumns();
  verifyThreeColumns(desktop);
  const navigation = workspace.getByRole("navigation", {
    name: "対戦編集の領域へ移動",
  });
  const navigationItems: [string, string][] = [
    ["own", "自分のパーティ"],
    ["center", "対面・HP・技比較"],
    ["mock", "推定"],
    ["known", "相手の判明情報"],
  ];
  const verifyNavigationOrder = async () => {
    const links = navigation.getByRole("link");
    await expect(links).toHaveText(navigationItems.map(([, label]) => label));
  };
  const verifyNavigation = async () => {
    const links = navigation.getByRole("link");
    await verifyNavigationOrder();
    await links.first().focus();
    for (const [, label] of navigationItems.slice(1)) {
      await page.keyboard.press("Tab");
      await expect(
        navigation.getByRole("link", { name: label, exact: true }),
      ).toBeFocused();
    }
    for (const [area, label] of navigationItems) {
      await navigation.getByRole("link", { name: label, exact: true }).focus();
      await page.keyboard.press("Enter");
      await expect(workspace.locator(`.battle-${area}`)).toBeFocused();
    }
  };
  await verifyColumnsFit(1440, desktop);
  const ownWidthSlider = workspace.getByRole("slider", {
    name: "手持ちのカラム幅",
    exact: true,
  });
  const mockWidthSlider = workspace.getByRole("slider", {
    name: "推定のカラム幅",
    exact: true,
  });
  await expect(ownWidthSlider).toBeVisible();
  await expect(mockWidthSlider).toBeVisible();
  const initialWidth = await ownWidthSlider.inputValue();
  const beforeResize = await measureColumns();
  await ownWidthSlider.press("ArrowRight");
  await expect(ownWidthSlider).toHaveValue(String(Number(initialWidth) + 1));
  await expect
    .poll(
      async () =>
        (await workspace.locator(".battle-own").boundingBox())?.width ?? 0,
    )
    .toBeGreaterThan(beforeResize.own.width + 2);
  await expect
    .poll(
      async () =>
        (await workspace.locator(".battle-center").boundingBox())?.width ?? 0,
    )
    .toBeLessThan(beforeResize.center.width - 2);
  await ownWidthSlider.press("ArrowLeft");
  await expect(ownWidthSlider).toHaveValue(initialWidth);
  await expect
    .poll(async () => {
      const box = await workspace.locator(".battle-own").boundingBox();
      return box ? Math.abs(box.width - beforeResize.own.width) : Infinity;
    })
    .toBeLessThanOrEqual(1);
  const states = workspace.locator(".battle-center");
  const virtualStates = workspace.locator(".battle-virtual");
  const retainedHp = states.getByLabel("最大HP", { exact: true });
  for (const width of [1440, 1050, 650, 390]) {
    await page.setViewportSize({
      width,
      height: width === 390 ? 844 : 1000,
    });
    for (const hpFrame of [
      frame,
      field.locator(".battle-side-own .pokemon-frame"),
    ]) {
      const hp = hpFrame.locator(".battle-hp");
      await expect(hp).toBeVisible();
      await expect(hp).toHaveText("HP: 不明");
      await expect(
        hpFrame.getByText("HPゲージ未確認", { exact: true }),
      ).toBeVisible();
    }
    await verifyColumnsFit(width, await measureColumns());
  }
  await page.setViewportSize({ width: 1440, height: 1000 });
  await retainedHp.fill("123");
  await expect(retainedHp).toBeFocused();
  await expect(retainedHp).toHaveValue("123");
  const createVirtual = workspace.getByRole("button", {
    name: "実際から仮想を作成",
    exact: true,
  });
  const finishBattle = workspace.getByRole("button", {
    name: "結果を保存して終了",
    exact: true,
  });
  const verifyWidth = async (width: number) => {
    await expect(retainedHp).toBeFocused();
    await expect(retainedHp).toHaveValue("123");
    await createVirtual.click({ trial: true });
    await finishBattle.click({ trial: true });
    await verifyNavigation();
    await retainedHp.focus();
    await expect(retainedHp).toBeFocused();
    await page.screenshot({
      path: test.info().outputPath(`task-114-${width}.png`),
      fullPage: true,
    });
  };
  await verifyWidth(1440);
  await page.screenshot({
    path: test.info().outputPath("task-63-1440.png"),
    fullPage: true,
  });

  await page.setViewportSize({ width: 1051, height: 1000 });
  const aboveMedium = await measureColumns();
  verifyThreeColumns(aboveMedium);
  await verifyColumnsFit(1051, aboveMedium);
  await verifyNavigationOrder();
  await expect(retainedHp).toBeFocused();
  await expect(retainedHp).toHaveValue("123");

  await page.setViewportSize({ width: 1050, height: 1000 });
  const medium = await measureColumns();
  verifyTwoColumns(medium);
  await verifyColumnsFit(1050, medium);
  await verifyWidth(1050);

  await page.setViewportSize({ width: 650, height: 1000 });
  const compact = await measureColumns();
  verifySingleColumn(compact);
  await verifyColumnsFit(650, compact);
  await verifyWidth(650);

  await page.setViewportSize({ width: 390, height: 844 });
  const narrow = await measureColumns();
  verifySingleColumn(narrow);
  await verifyColumnsFit(390, narrow);
  await expect(retainedHp).toBeFocused();
  await expect(retainedHp).toHaveValue("123");
  await expect(workspace.locator(".pokemon-frame")).toHaveCount(14);
  await expect(workspace.locator(".battle-mock")).toHaveAttribute(
    "aria-label",
    "相手の型推定と判明済みの情報",
  );
  await expect(workspace.locator(".battle-mock")).toContainText(
    "未保存、期限切れ、または取得できませんでした。",
  );
  await expect(workspace.locator(".battle-virtual")).toHaveAttribute(
    "aria-label",
    "仮想条件",
  );
  await verifyColumnsFit(390, await measureColumns());
  await page.screenshot({
    path: test.info().outputPath("task-63-390.png"),
    fullPage: true,
  });
  await verifyWidth(390);
  await states.getByLabel("最大HP", { exact: true }).fill("100");
  await states.getByLabel("最大HP", { exact: true }).blur();
  await expect(workspace).toContainText("端末に保存しました");
  await states.getByLabel("正確HP", { exact: true }).fill("75");
  await states.getByLabel("正確HP", { exact: true }).blur();
  await expect(states.getByLabel("HPゲージ", { exact: true })).toHaveValue(
    "75",
  );
  await expect(frame).toContainText("HP: 75 / 100");
  await expect(field.locator(".battle-side-own")).toContainText("HP: 75 / 100");
  await expect(
    workspace.getByLabel("自分の現在HP", { exact: true }),
  ).toHaveAttribute("value", "75");
  await expect
    .poll(() => cloud.latest?.pokemon[0]?.state.currentHp)
    .toMatchObject({ kind: "exact", value: 75 });
  const knownBefore = await workspace.locator(".battle-mock").innerText();
  connected = false;
  await virtualStates
    .getByRole("button", { name: "実際から仮想を作成", exact: true })
    .click();
  const virtualHp = virtualStates.getByLabel("正確HP", { exact: true });
  await expect(virtualHp).toHaveValue("75");
  await virtualHp.fill("0");
  await virtualHp.blur();
  await expect
    .poll(() =>
      page.evaluate(
        async ({ owner, battleId }) => {
          const db = await new Promise<IDBDatabase>((resolve, reject) => {
            const opening = indexedDB.open(
              `poke-ciel-battle-editor-v1:${owner}`,
              1,
            );
            opening.onsuccess = () => resolve(opening.result);
            opening.onerror = () => reject(opening.error);
          });
          try {
            const row = await new Promise<unknown>((resolve, reject) => {
              const tx = db.transaction("editors", "readonly");
              const request = tx.objectStore("editors").get(battleId);
              request.onsuccess = () => resolve(request.result);
              request.onerror = () => reject(request.error);
            });
            return (
              (
                row as
                  | {
                      editor?: {
                        virtual?: {
                          pokemon?: { state?: { currentHp?: unknown } }[];
                        };
                      };
                    }
                  | undefined
              )?.editor?.virtual?.pokemon?.[0]?.state?.currentHp ?? null
            );
          } finally {
            db.close();
          }
        },
        { owner, battleId: battle.id },
      ),
    )
    .toMatchObject({ kind: "exact", value: 0 });
  await expect(states.getByLabel("正確HP", { exact: true })).toHaveValue("75");
  expect(await workspace.locator(".battle-mock").innerText()).toBe(knownBefore);
  await page.reload();
  connected = true;
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await open();
  await expect(states.getByLabel("正確HP", { exact: true })).toHaveValue("75");
  await expect(virtualStates.getByLabel("正確HP", { exact: true })).toHaveValue(
    "0",
  );
  for (const width of [1440, 1050, 650, 390]) {
    await page.setViewportSize({
      width,
      height: width === 390 ? 844 : 1000,
    });
    await expect(virtualHp).toBeVisible();
    await expect(virtualHp).toHaveValue("0");
    const actualHp = frame.locator(".battle-hp");
    const fieldHp = field.locator(".battle-side-own .pokemon-frame .battle-hp");
    await expect(actualHp).toBeVisible();
    await expect(actualHp).toHaveText("HP: 75 / 100");
    await expect(fieldHp).toBeVisible();
    await expect(fieldHp).toHaveText("HP: 75 / 100");
    expect(
      await virtualStates.evaluate(
        (element) => element.scrollWidth <= element.clientWidth + 1,
      ),
    ).toBe(true);
    await verifyColumnsFit(width, await measureColumns());
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await workspace
    .getByRole("button", { name: "元に戻す", exact: true })
    .click();
  await expect(states.getByLabel("正確HP", { exact: true })).toHaveValue("");
  await expect(frame).toContainText("HP: 不明");
  await expect(field.locator(".battle-side-own")).toContainText("HP: 不明");
  await expect(virtualStates.getByLabel("正確HP", { exact: true })).toHaveValue(
    "0",
  );
  await workspace
    .getByRole("button", { name: "やり直す", exact: true })
    .click();
  await expect(states.getByLabel("正確HP", { exact: true })).toHaveValue("75");
  await expect(frame).toContainText("HP: 75 / 100");
  await expect(field.locator(".battle-side-own")).toContainText("HP: 75 / 100");
  await expect(virtualStates.getByLabel("正確HP", { exact: true })).toHaveValue(
    "0",
  );
  await workspace
    .getByRole("combobox", { name: "勝敗", exact: true })
    .selectOption("win");
  await workspace.getByLabel("理由", { exact: true }).fill("手動で終了");
  page.once("dialog", (dialog) => void dialog.accept());
  await workspace
    .getByRole("button", { name: "結果を保存して終了", exact: true })
    .click();
  await expect.poll(() => cloud.status, { timeout: 20000 }).toBe("finished");
  await expect(workspace.locator(".battle-virtual")).toHaveCount(0);
  expect(cloud.latest).toBeNull();
  expect(cloud.result).toMatchObject({ outcome: "win", reason: "手動で終了" });
  expect(
    sent.every((value) => !("virtual" in value) && !("undo" in value)),
  ).toBe(true);
  expect(individual.build).toEqual({ ...raw, speciesId });
  await page.reload();
  await open();
  await expect(
    workspace.getByRole("button", { name: "元に戻す", exact: true }),
  ).toHaveCount(0);
  await expect(workspace).toContainText("終了: 勝ち");
  const screenshotDir = resolve("test-results/task-114-screenshots");
  await mkdir(screenshotDir, { recursive: true });
  for (const width of [1440, 1050, 650, 390])
    await copyFile(
      test.info().outputPath(`task-114-${width}.png`),
      join(screenshotDir, `task-114-${width}.png`),
    );
});

test("保存対戦の旧版取得失敗で最新版を要求せず、入力を保持して同じ版を再試行する", async ({
  page,
}) => {
  const battle = { ...fixture("alpha").battle, status: "preparing" as const };
  const pinned = structuredClone(catalog);
  pinned.dataVersion = battle.versions.dataVersion;
  pinned.master.dataVersion = pinned.dataVersion;
  pinned.sha256 = createHash("sha256")
    .update(encode(pinned.master))
    .digest("hex");
  let fail = true;
  const requests: string[] = [];
  await page.route("**/api/me", (route) =>
    route.fulfill({ json: { id: "pinned-retry" } }),
  );
  await page.route("**/api/catalog**", (route) => {
    requests.push(new URL(route.request().url()).pathname);
    return route.fulfill(fail ? { status: 503, json: {} } : { json: pinned });
  });
  await page.route(`**/api/resources/${battle.id}`, (route) =>
    route.fulfill({
      json: {
        resourceId: battle.id,
        revision: battle.revision,
        payload: battle,
      },
    }),
  );
  await page.route("**/api/temporary/**", (route) =>
    route.fulfill({ status: 404 }),
  );
  await page.goto("/");
  const workspace = page.getByRole("region", {
    name: "対戦ワークスペース",
    exact: true,
  });
  await fillBattleId(workspace, battle.id);
  await workspace.getByRole("button", { name: "開く", exact: true }).click();
  await expect(workspace).toContainText(
    "記録された版のカタログを取得・検証できません",
  );
  const preparation = workspace.getByRole("region", {
    name: "対戦準備の状態",
    exact: true,
  });
  await expect(preparation).toHaveCount(0);
  await workspace.getByText("選出中の計算を表示", { exact: true }).click();
  const states = workspace.locator(".battle-center");
  await states.getByLabel("最大HP", { exact: true }).fill("100");
  await states.getByLabel("最大HP", { exact: true }).blur();
  await states.getByLabel("正確HP", { exact: true }).fill("75");
  await states.getByLabel("正確HP", { exact: true }).blur();
  const beforeRetry = requests.length;
  fail = false;
  await workspace
    .getByRole("button", { name: "記録版のカタログ取得を再試行", exact: true })
    .click();
  await expect(workspace).toContainText("記録された版のカタログを取得しました");
  await expect(preparation).toHaveAttribute("data-step", "opponent-empty");
  await expect(states.getByLabel("正確HP", { exact: true })).toHaveValue("75");
  expect(requests.length).toBeGreaterThan(beforeRetry);
  expect(
    requests.every(
      (path) => path === `/api/catalog/${battle.versions.dataVersion}`,
    ),
  ).toBe(true);
});

test("オフライン編集を再送し、サーバー版を明示採用して記録版カタログを復元しても入力とUndoを保持する", async ({
  page,
}) => {
  const owner = "m05-offline-reconnect-conflict-e2e";
  const { battle } = fixture();
  const pinned = structuredClone(catalog);
  pinned.dataVersion = battle.versions.dataVersion;
  pinned.master.dataVersion = pinned.dataVersion;
  pinned.sha256 = createHash("sha256")
    .update(encode(pinned.master))
    .digest("hex");
  let cloud = structuredClone(battle);
  const serverOriginal = structuredClone({ ...battle, revision: 1 });
  const serverPokemon = serverOriginal.latest?.pokemon[0];
  if (!serverPokemon) throw new Error("Missing active battle fixture");
  serverPokemon.maxHp = 80;
  let catalogAvailable = false;
  let connected = true;
  const catalogRequests: string[] = [];
  const syncBodies: string[] = [];
  await page.route("**/api/me", (route) =>
    connected ? route.fulfill({ json: { id: owner } }) : route.abort(),
  );
  await page.route("**/api/catalog**", (route) => {
    catalogRequests.push(new URL(route.request().url()).pathname);
    return route.fulfill(
      catalogAvailable ? { json: pinned } : { status: 503, json: {} },
    );
  });
  await page.route(`**/api/resources/${battle.id}`, (route) =>
    route.fulfill({
      json: { resourceId: cloud.id, revision: cloud.revision, payload: cloud },
    }),
  );
  await page.route(`**/api/resources/${battle.id}/lease`, (route) =>
    route.fulfill({
      json: { token: "10000000-0000-4000-8000-000000000002" },
    }),
  );
  await page.route("**/api/temporary/**", (route) =>
    route.fulfill({ status: 404 }),
  );
  await page.route("**/api/sync", (route) => {
    if (!connected) return route.abort();
    const input = route.request().postDataJSON();
    syncBodies.push(route.request().postData() ?? "");
    if (syncBodies.length === 1) return route.abort();
    if (input.baseRevision !== cloud.revision) {
      return route.fulfill({
        status: 409,
        json: { revision: cloud.revision },
      });
    }
    cloud = { ...input.payload, revision: cloud.revision + 1 };
    return route.fulfill({
      json: { resourceId: cloud.id, revision: cloud.revision },
    });
  });
  const localMaxHp = () =>
    page.evaluate(
      async ({ owner, battleId }) => {
        const db = await new Promise<IDBDatabase>((resolve, reject) => {
          const request = indexedDB.open(`poke-ciel-battle-editor-v1:${owner}`);
          request.onsuccess = () => resolve(request.result);
          request.onerror = () => reject(request.error);
        });
        const get = db
          .transaction("editors", "readonly")
          .objectStore("editors")
          .get(battleId);
        await new Promise<void>((resolve, reject) => {
          get.onsuccess = () => resolve();
          get.onerror = () => reject(get.error);
        });
        db.close();
        return get.result?.editor?.battle?.latest?.pokemon?.[0]?.maxHp ?? null;
      },
      { owner, battleId: battle.id },
    );
  await page.goto("/");
  const workspace = page.getByRole("region", {
    name: "対戦ワークスペース",
    exact: true,
  });
  await fillBattleId(workspace, battle.id);
  await workspace.getByRole("button", { name: "開く", exact: true }).click();
  await expect(workspace).toContainText(
    "記録された版のカタログを取得・検証できません",
  );
  const maxHp = workspace.getByLabel("最大HP", { exact: true });
  const reason = workspace.getByLabel("理由", { exact: true });
  const memo = workspace.getByRole("textbox", { name: "メモ", exact: true });
  connected = false;
  await page.context().setOffline(true);
  await expect(page.getByLabel("接続と更新")).toContainText("オフラインです");
  await maxHp.fill("100");
  await reason.fill("オフラインの終了理由");
  await memo.fill("オフラインのメモ");
  await expect(
    workspace.getByText("端末に保存しました。", { exact: true }),
  ).toBeVisible();
  await expect(maxHp).toHaveValue("100");
  await expect(reason).toHaveValue("オフラインの終了理由");
  await expect(memo).toHaveValue("オフラインのメモ");
  await expect.poll(localMaxHp).toBe(100);
  expect(syncBodies).toEqual([]);
  cloud = structuredClone(serverOriginal);
  connected = true;
  await page.context().setOffline(false);
  await expect.poll(() => syncBodies.length, { timeout: 20000 }).toBe(2);
  await expect(workspace).toContainText("クラウド同期を停止しました", {
    timeout: 20000,
  });
  expect(new Set(syncBodies).size).toBe(1);
  const wire = JSON.parse(syncBodies[0] ?? "{}");
  expect(wire).toMatchObject({
    schemaVersion: 1,
    resourceId: battle.id,
    baseRevision: 0,
  });
  expect(wire.mutationId).toEqual(expect.any(String));
  expect(wire.payload.id).toBe(battle.id);
  expect(wire.payload.own).toEqual(battle.own);
  expect(wire.payload.latest?.pokemon[0]?.maxHp).toBe(100);
  expect(cloud).toEqual(serverOriginal);
  await page.waitForTimeout(3500);
  expect(syncBodies).toHaveLength(2);
  expect(cloud).toEqual(serverOriginal);
  await expect(maxHp).toHaveValue("100");
  await expect(reason).toHaveValue("オフラインの終了理由");
  await expect(memo).toHaveValue("オフラインのメモ");
  await expect.poll(localMaxHp).toBe(100);
  await workspace
    .getByRole("button", { name: "この対戦の最新版と比較", exact: true })
    .click();
  await expect(
    workspace.getByRole("region", { name: "再送する端末の対戦" }),
  ).toContainText('"maxHp": 100');
  await expect(
    workspace.getByRole("region", { name: "比較したサーバーの対戦" }),
  ).toContainText('"maxHp": 80');
  expect(syncBodies).toHaveLength(2);
  await workspace
    .getByRole("button", { name: "確認したサーバー版を採用", exact: true })
    .click();
  await expect(workspace).toContainText(
    "確認したサーバー版を端末へ保存しました。",
  );
  await expect(maxHp).toHaveValue("80");
  await expect(reason).toHaveValue("オフラインの終了理由");
  await expect(memo).toHaveValue("オフラインのメモ");
  await expect.poll(localMaxHp).toBe(80);
  expect(cloud).toEqual(serverOriginal);
  expect(syncBodies).toHaveLength(2);
  const beforeCatalogRetry = catalogRequests.length;
  catalogAvailable = true;
  await workspace
    .getByRole("button", { name: "記録版のカタログ取得を再試行", exact: true })
    .click();
  await expect(workspace).toContainText("記録された版のカタログを取得しました");
  await expect(
    workspace
      .getByRole("combobox", { name: "現在の特性", exact: true })
      .first(),
  ).toBeVisible();
  expect(catalogRequests.length).toBeGreaterThan(beforeCatalogRetry);
  expect(
    catalogRequests.every(
      (path) => path === `/api/catalog/${battle.versions.dataVersion}`,
    ),
  ).toBe(true);
  await expect(maxHp).toHaveValue("80");
  await expect(reason).toHaveValue("オフラインの終了理由");
  await expect(memo).toHaveValue("オフラインのメモ");
  await expect.poll(localMaxHp).toBe(80);
  expect(cloud).toEqual(serverOriginal);
  expect(syncBodies).toHaveLength(2);
  await page.waitForTimeout(3500);
  expect(syncBodies).toHaveLength(2);
  expect(cloud).toEqual(serverOriginal);
  await workspace
    .getByRole("button", { name: "元に戻す", exact: true })
    .click();
  await expect(maxHp).toHaveValue("100");
  await expect(reason).toHaveValue("オフラインの終了理由");
  await expect(memo).toHaveValue("オフラインのメモ");
  await expect.poll(localMaxHp).toBe(100);
});

function inferencePresentationFixture(itemId: null | { kind: "unknown" }) {
  const longName =
    "TASK-83 長文確認用の非常に長い表示名で横溢れを検出するための文字列 abcdefghijklmnopqrstuvwxyz0123456789";
  const longMove = `${longName} 技`;
  const longAbility = `${longName} 特性`;
  const battleCatalog = structuredClone(catalog);
  battleCatalog.dataVersion = "test";
  battleCatalog.master.dataVersion = "test";
  const move = battleCatalog.master.moves.find(
    (entry) => entry.id === "tackle",
  );
  const ability = battleCatalog.master.abilities.find(
    (entry) => entry.id === "pressure",
  );
  if (!move || !ability) throw new Error("Missing TASK-83 catalog fixture");
  move.nameJa = longMove;
  ability.nameJa = longAbility;
  battleCatalog.sha256 = createHash("sha256")
    .update(encode(battleCatalog.master))
    .digest("hex");

  const targetId = uuidSchema.parse(crypto.randomUUID());
  let battle = setOpponent(fixture("alpha").battle, 0, "beta", targetId);
  const revealed = {
    schemaVersion: 1 as const,
    revision: 0,
    pokemonId: targetId,
    moves: [showdownIdSchema.parse("tackle")],
    abilityId: showdownIdSchema.parse("pressure"),
    itemId,
  };
  battle = revealBattleInfo(battle, revealed);
  const own = battle.own.find((member) => member !== null);
  if (!battle.latest || !own) throw new Error("Missing TASK-83 battle fixture");
  battle = setLatestState(battle, {
    ...battle.latest,
    activeSlots: { own: [own.id], opponent: [targetId] },
  });

  const candidateBuild = (natureId: "hardy" | "adamant") => ({
    ...raw,
    id: uuidSchema.parse(crypto.randomUUID()),
    speciesId: showdownIdSchema.parse("beta"),
    abilityId: showdownIdSchema.parse("pressure"),
    itemId: showdownIdSchema.parse("choiceband"),
    natureId: showdownIdSchema.parse(natureId),
    moves: [showdownIdSchema.parse("tackle")],
  });
  const now = Date.now() - 1000;
  return {
    battle,
    battleCatalog,
    revealed,
    targetId,
    builds: [candidateBuild("hardy"), candidateBuild("adamant")] as const,
    versions: battle.versions,
    longNames: { move: longMove, ability: longAbility },
    now,
    expiresAt: new Date(now + 3_600_000).toISOString(),
  };
}

function inferenceEnvelope(
  f: ReturnType<typeof inferencePresentationFixture>,
  owner: string,
  payload: unknown,
  revision = 0,
) {
  return temporaryEnvelopeSchema.parse({
    schemaVersion: 1,
    battleId: f.battle.id,
    ownerId: owner,
    revision,
    lastAcceptedEditAt: f.now,
    finishedAt: null,
    deletedAt: null,
    payload,
  });
}

type TemporaryReply = { status?: number; body?: unknown };

async function setupInferenceBattle(
  page: Page,
  owner: string,
  f: ReturnType<typeof inferencePresentationFixture>,
  reply: () => TemporaryReply,
) {
  const temporaryRequests: string[] = [];
  await page.route("**/api/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/api/me") return route.fulfill({ json: { id: owner } });
    if (path.startsWith("/api/catalog"))
      return route.fulfill({ json: f.battleCatalog });
    if (path === `/api/resources/${f.battle.id}`)
      return route.fulfill({
        json: {
          resourceId: f.battle.id,
          revision: f.battle.revision,
          payload: f.battle,
        },
      });
    if (path === `/api/resources/${f.battle.id}/lease`)
      return route.fulfill({
        json: { token: "10000000-0000-4000-8000-000000000002" },
      });
    if (path === `/api/temporary/${f.battle.id}`) {
      temporaryRequests.push(path);
      const response = reply();
      return response.status
        ? route.fulfill({ status: response.status, json: {} })
        : route.fulfill({ json: response.body });
    }
    return route.fulfill({ status: 503, json: {} });
  });
  await page.goto("/");
  const workspace = page.getByRole("region", {
    name: "対戦ワークスペース",
    exact: true,
  });
  return {
    workspace,
    right: workspace.locator(".battle-mock"),
    temporaryRequests,
    open: async () => {
      await fillBattleId(workspace, f.battle.id);
      await workspace
        .getByRole("button", { name: "開く", exact: true })
        .click();
      await expect(
        workspace.getByRole("region", { name: "対戦編集" }),
      ).toBeVisible();
    },
  };
}

test("右列で推定候補と判明済みの情報を区別し、欠損を補完しない", async ({
  page,
}) => {
  const owner = "task-83-direct-e2e";
  const f = inferencePresentationFixture({ kind: "unknown" });
  const result = inferenceResultSchema.parse({
    schemaVersion: 1,
    revision: 0,
    targetPokemonId: f.targetId,
    candidates: [
      { build: f.builds[0], weight: 0.37, listed: false },
      { build: f.builds[1], weight: 0.21, listed: true },
    ],
    weightMeaning: "approximate",
    contradictions: [],
    observationIds: [],
    observationHash: "task-83-direct",
    search: {
      explored: 4,
      unexplored: 7,
      cutoffReason: "candidate-generation",
    },
    versions: {
      ...f.versions,
      inferenceVersion: "m07-v1",
      metaVersion: null,
    },
    calculatedAt: new Date(f.now - 1000).toISOString(),
    expiresAt: f.expiresAt,
  });
  const envelope = inferenceEnvelope(f, owner, result);
  let currentEnvelope = envelope;
  await page.setViewportSize({ width: 1440, height: 1000 });
  const { workspace, right, temporaryRequests, open } =
    await setupInferenceBattle(page, owner, f, () => ({
      body: currentEnvelope,
    }));
  await open();
  await expect(right).toHaveAttribute(
    "aria-label",
    "相手の型推定と判明済みの情報",
  );
  await expect(
    right.getByRole("heading", { name: "相手の型推定", exact: true }),
  ).toBeVisible();
  await expect(
    right.getByRole("heading", { name: "判明済みの情報", exact: true }),
  ).toBeVisible();
  const candidates = right.locator(".battle-inference-candidates");
  await expect(candidates).toBeVisible();
  await expect(candidates).toContainText("37%");
  await expect(candidates).toContainText("21%");
  await expect(candidates).toContainText(f.longNames.move);
  for (const expected of ["試験乙", f.longNames.move, f.longNames.ability])
    await expect(right).toContainText(expected);
  await expect(right.getByText("判明", { exact: true }).first()).toBeVisible();
  await expect(
    right.getByText("未判明", { exact: true }).first(),
  ).toBeVisible();
  await expect(right.getByText("推定", { exact: true }).first()).toBeVisible();

  const text = await right.innerText();
  expect(text).toMatch(/37(?:\.0+)?%|0\.37(?:0+)?/);
  expect(text).toMatch(/21(?:\.0+)?%|0\.21(?:0+)?/);
  expect(text).toContain("近似");
  expect(text).toContain("未掲載");
  expect(text).toContain("未探索");
  expect(text).toMatch(/未算出|欠損/);
  expect(text).not.toMatch(/(?:^|\D)42(?:\.0+)?%|(?:^|\D)0\.42(?:0+)?(?!\d)/);
  expect(text).not.toMatch(/(?:^|\D)0(?:\.0+)?%/);
  expect(text).not.toMatch(/(?:^|\D)100(?:\.0+)?%/);
  const center = workspace.locator(".battle-center");
  const sideColumn = workspace.locator(".battle-side-column");
  const virtualCard = workspace.locator(".battle-virtual");
  await expect(sideColumn.locator(":scope > .battle-mock")).toHaveCount(1);
  await expect(sideColumn.locator(":scope > .battle-virtual")).toHaveCount(1);
  await expect(center.locator(".battle-mock, .battle-virtual")).toHaveCount(0);
  await expect(
    center.getByRole("button", { name: "実際から仮想を作成", exact: true }),
  ).toHaveCount(0);
  await virtualCard
    .getByRole("button", { name: "実際から仮想を作成", exact: true })
    .click();
  const virtualMaxHp = virtualCard
    .getByLabel("最大HP", { exact: true })
    .first();
  await virtualMaxHp.fill("100");
  await virtualMaxHp.blur();
  await expect(virtualMaxHp).toHaveValue("100");
  const virtualHp = virtualCard.getByLabel("正確HP", { exact: true }).first();
  await virtualHp.fill("25");
  await virtualHp.blur();
  await expect(
    center.getByLabel("最大HP", { exact: true }).first(),
  ).toHaveValue("");
  await expect(
    center.getByLabel("正確HP", { exact: true }).first(),
  ).toHaveValue("");
  await expect.poll(() => right.innerText()).toBe(text);
  await expect(virtualHp).toHaveValue("25");
  expect(temporaryRequests.length).toBeGreaterThan(0);
  expect(
    temporaryRequests.every((path) => path === `/api/temporary/${f.battle.id}`),
  ).toBe(true);

  const verifyFit = async (width: number) => {
    for (const element of [right, sideColumn, virtualCard]) {
      await expect
        .poll(() =>
          element.evaluate((node) => node.scrollWidth <= node.clientWidth + 1),
        )
        .toBe(true);
    }
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBeLessThanOrEqual(width);
  };
  await verifyFit(1440);
  await page.screenshot({
    path: test.info().outputPath("task-83-inference-1440.png"),
    fullPage: true,
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await verifyFit(390);
  await expect(right).toBeVisible();
  await expect(virtualCard).toBeVisible();
  await page.screenshot({
    path: test.info().outputPath("task-83-inference-390.png"),
    fullPage: true,
  });

  currentEnvelope = inferenceEnvelope(
    f,
    owner,
    {
      ...result,
      revision: 1,
      candidates: [{ build: f.builds[1], weight: 0.73, listed: true }],
    },
    1,
  );
  await open();
  await expect(candidates).toContainText("73%");
});

test("種族が異なる保存済み推定候補を右列に表示しない", async ({ page }) => {
  const owner = "task-83-mismatch-e2e";
  const f = inferencePresentationFixture(null);
  const wrongBuild = {
    ...f.builds[0],
    id: uuidSchema.parse(crypto.randomUUID()),
    speciesId: showdownIdSchema.parse("alpha"),
  };
  const result = inferenceResultSchema.parse({
    schemaVersion: 1,
    revision: 0,
    targetPokemonId: f.targetId,
    candidates: [{ build: wrongBuild, weight: 0.6, listed: true }],
    weightMeaning: "approximate",
    contradictions: [],
    observationIds: [],
    observationHash: "task-83-mismatch",
    search: { explored: 1, unexplored: 0, cutoffReason: null },
    versions: {
      ...f.versions,
      inferenceVersion: "m07-v1",
      metaVersion: null,
    },
    calculatedAt: new Date(f.now - 1000).toISOString(),
    expiresAt: f.expiresAt,
  });
  const { right, open } = await setupInferenceBattle(page, owner, f, () => ({
    body: inferenceEnvelope(f, owner, result),
  }));
  await open();
  await expect(right).toContainText("推定結果なし");
  await expect(right.locator(".battle-inference-candidates")).toHaveCount(0);
  await expect(right).not.toContainText("試験甲");
  await expect(right).not.toContainText("近似スコア: 60%");
});

test("Observationの保存済み推定を表示し、取得失敗後も手動編集と再確認を継続できる", async ({
  page,
}) => {
  const owner = "task-83-saved-e2e";
  const f = inferencePresentationFixture(null);
  const state = {
    currentHp: null,
    ranks: { atk: 0, def: 0, spa: 0, spd: 0, spe: 0, accuracy: 0, evasion: 0 },
    status: "healthy",
    abilityId: null,
    itemId: null,
  };
  const screens = { reflect: false, lightScreen: false, auroraVeil: false };
  const observation = observationSchema.parse({
    schemaVersion: 1,
    revision: 0,
    id: uuidSchema.parse(crypto.randomUUID()),
    battleId: f.battle.id,
    targetPokemonId: f.targetId,
    eventId: uuidSchema.parse(crypto.randomUUID()),
    type: "damage",
    payload: {
      before: { kind: "exact", value: 100, full: null, fainted: null },
      after: { kind: "exact", value: 50, full: null, fainted: null },
    },
    context: {
      versions: f.versions,
      attacker: f.builds[0],
      defender: f.builds[1],
      attackerState: state,
      defenderState: state,
      moveId: showdownIdSchema.parse("tackle"),
      weather: null,
      terrain: null,
      attackerScreens: screens,
      defenderScreens: screens,
      critical: false,
    },
    reliability: "unverified",
    enabled: true,
    expiresAt: f.expiresAt,
  });
  const result = inferenceResultSchema.parse({
    schemaVersion: 1,
    revision: 0,
    targetPokemonId: f.targetId,
    candidates: [{ build: f.builds[0], weight: 0.6, listed: true }],
    weightMeaning: "approximate",
    contradictions: [],
    observationIds: [observation.id],
    observationHash: "task-83-saved",
    search: { explored: 12, unexplored: 0, cutoffReason: null },
    versions: {
      ...f.versions,
      inferenceVersion: "m07-v1",
      metaVersion: "b".repeat(64),
    },
    calculatedAt: new Date(f.now - 1000).toISOString(),
    expiresAt: f.expiresAt,
  });
  const envelope = inferenceEnvelope(f, owner, {
    ...observation,
    savedInference: {
      source: JSON.stringify(observation),
      revealedInfo: f.revealed,
      result,
    },
  });
  let failure = false;
  await page.setViewportSize({ width: 390, height: 844 });
  const { workspace, right, temporaryRequests, open } =
    await setupInferenceBattle(page, owner, f, () =>
      failure ? { status: 503 } : { body: envelope },
    );
  await open();
  const candidates = right.locator(".battle-inference-candidates");
  await expect(candidates).toContainText(f.longNames.move);
  await expect(candidates).toContainText("探索済み候補内の近似スコア: 60%");
  await expect(right).toContainText("判明済みの情報");
  await expect(right.getByText("判明", { exact: true }).first()).toBeVisible();
  await expect(right.getByText("なし", { exact: true }).first()).toBeVisible();
  await expect(right).not.toContainText("未判明");

  failure = true;
  const beforeFailure = temporaryRequests.length;
  await page.reload();
  await open();
  await expect(right).toContainText(
    "未保存、期限切れ、または取得できませんでした。",
  );
  const retry = right.getByRole("button", { name: /再確認/ });
  await expect(retry).toBeVisible();
  const manual = workspace
    .getByRole("button", { name: "持ち物なしを確認", exact: true })
    .first();
  await expect(manual).toBeEnabled();
  await manual.click();
  await expect(manual).toBeEnabled();
  await page.screenshot({
    path: test.info().outputPath("task-83-inference-error-390.png"),
    fullPage: true,
  });
  failure = false;
  await retry.click();
  await expect(candidates).toContainText("探索済み候補内の近似スコア: 60%");
  await expect(
    right.getByText(
      "未保存、期限切れ、または取得できませんでした。再確認してください。",
    ),
  ).toHaveCount(0);
  await expect(right.getByText("推定結果を読み込み中です。")).toHaveCount(0);
  await expect
    .poll(() => temporaryRequests.length)
    .toBeGreaterThan(beforeFailure + 1);
});
