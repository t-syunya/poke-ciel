import { createHash } from "node:crypto";
import { expect, type Locator, test } from "@playwright/test";
import { encode } from "../../packages/master/src/catalog.mjs";
import build from "../fixtures/domain/build-v1.json";
import raw from "../fixtures/m04-catalog.json";
import { mockOwner, switchWorkspace } from "./helpers/workspace";

// Synthetic catalog: exercise Japanese UX without claiming real game legality.
const catalog = structuredClone(raw);
const firstSpecies = catalog.master.species[0];
if (!firstSpecies) throw new Error("Empty fixture");
firstSpecies.nameJa = "ガブリアス";
catalog.sha256 = createHash("sha256")
  .update(encode(catalog.master))
  .digest("hex");

const viewports = [
  { label: "広幅", width: 1440, height: 900 },
  { label: "狭幅", width: 390, height: 844 },
] as const;

async function expectFreeCalculationOrder(view: Locator, width: number) {
  const selector = ".free-calculation-layout > .free-calculation-panel";
  const order = await view
    .locator(selector)
    .evaluateAll((panels) =>
      panels.map((panel) =>
        ["attacker", "defender", "results", "planning"].find((name) =>
          panel.classList.contains(`free-calculation-${name}`),
        ),
      ),
    );
  expect(order).toEqual(["attacker", "defender", "results", "planning"]);
  const panel = async (name: string) => {
    const box = await view
      .locator(`${selector}.free-calculation-${name}`)
      .boundingBox();
    if (!box) throw new Error(`Missing panel: ${name}`);
    return box;
  };
  const [attacker, defender, results, planning] = await Promise.all([
    panel("attacker"),
    panel("defender"),
    panel("results"),
    panel("planning"),
  ]);
  if (width > 1100) {
    expect(attacker.x).toBeLessThan(defender.x);
    expect(defender.x).toBeLessThan(results.x);
    expect(planning.y).toBeGreaterThan(attacker.y);
  } else {
    expect(attacker.y).toBeLessThan(defender.y);
    expect(defender.y).toBeLessThan(results.y);
    expect(results.y).toBeLessThan(planning.y);
  }
}

for (const viewport of viewports) {
  test(`最新版更新後も保存済み下書きの版を取得して復元できる（${viewport.label}）`, async ({
    page,
  }) => {
    await page.setViewportSize({
      width: viewport.width,
      height: viewport.height,
    });
    const latest = structuredClone(catalog);
    latest.dataVersion = "m04-synthetic-next";
    latest.master.dataVersion = latest.dataVersion;
    latest.sha256 = createHash("sha256")
      .update(encode(latest.master))
      .digest("hex");
    let updated = false;
    const requests: string[] = [];
    await mockOwner(page, "draft-version-recovery");
    await page.route("**/api/catalog**", (route) => {
      const path = new URL(route.request().url()).pathname;
      requests.push(path);
      return route.fulfill({
        json: path === "/api/catalog" && updated ? latest : catalog,
      });
    });
    const open = async () => {
      await page.goto("/");
      await switchWorkspace(page, "自由計算");
    };
    await open();
    const view = page.getByRole("region", { name: "自由計算", exact: true });
    const rank = view
      .getByRole("group", { name: "攻撃側", exact: true })
      .getByLabel("攻撃ランク", { exact: true });
    await rank.fill("2");
    await expect(view).toContainText("下書きをこの端末に保存しました");
    updated = true;
    await open();
    await expect(view).toContainText(`データ版 ${latest.dataVersion}`);
    await expect(rank).toHaveValue("0");
    await view
      .getByRole("combobox", { name: "保存済み下書き", exact: true })
      .selectOption(catalog.dataVersion);
    await expect(view).toContainText(`データ版 ${catalog.dataVersion} /`);
    await expect(view).toContainText("この端末の下書きを復元しました");
    await expect(rank).toHaveValue("2");
    await expect(
      view.getByRole("region", { name: "通常（命中時）", exact: true }),
    ).toBeVisible();
    await expectFreeCalculationOrder(view, viewport.width);
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBeLessThanOrEqual(viewport.width);
    expect(requests).toContain(`/api/catalog/${catalog.dataVersion}`);
    await view
      .getByRole("combobox", { name: "保存済み下書き", exact: true })
      .selectOption("");
    await expect(view).toContainText(`データ版 ${latest.dataVersion}`);
    await expect(rank).toHaveValue("0");
  });
}

test("通常の画面遷移で最新版を取得しIME・部分一致・キー・クリックで登録する", async ({
  page,
}) => {
  const requests: string[] = [];
  let saved: { build: { speciesId: string; statPoints: unknown } } | undefined;
  await mockOwner(page, "catalog-selection");
  await page.route("**/api/catalog**", (route) => {
    requests.push(new URL(route.request().url()).pathname);
    return route.fulfill({ json: catalog });
  });
  await page.route("**/api/resources", (route) => {
    saved = route.request().postDataJSON();
    return route.fulfill({
      status: 201,
      json: { resourceId: route.request().postDataJSON().id, revision: 0 },
    });
  });
  await page.goto("/");
  const navigation = page.getByRole("navigation", { name: "機能切り替え" });
  await navigation
    .getByRole("button", { name: "個体・パーティ管理", exact: true })
    .click();
  const view = page.getByRole("region", {
    name: "個体・ボックス・パーティ管理",
    exact: true,
  });
  const create = view.getByRole("button", {
    name: "新規作成",
    exact: true,
  });
  await create.click();
  const dialog = view.getByRole("dialog", {
    name: "個体の詳細入力",
    exact: true,
  });
  const query = view.getByLabel("種族・フォルムを検索", { exact: true });
  await expect(query).toBeVisible();
  await expect(dialog).toBeHidden();
  await expect(view.getByText("検索データ版", { exact: true })).toHaveCount(0);
  await expect(view.getByLabel("検査データ版", { exact: true })).toHaveCount(0);
  await query.fill("ガブ");
  const candidate = view
    .getByRole("listbox", {
      name: "種族・フォルムの候補",
      exact: true,
    })
    .getByRole("option", { name: "ガブリアス", exact: true });
  await expect(candidate).toBeVisible();
  await query.dispatchEvent("compositionstart");
  await query.press("Enter");
  await expect(dialog).toBeHidden();
  await expect(
    view.getByRole("spinbutton", { name: "hp 配分", exact: true }),
  ).toHaveCount(0);
  await expect(query).toHaveValue("ガブ");
  await expect(candidate).toBeVisible();
  await query.dispatchEvent("compositionend");
  await query.press("ArrowDown");
  await query.press("ArrowUp");
  await query.press("Enter");
  await expect(dialog).toBeVisible();
  const species = dialog.getByRole("combobox", {
    name: "種族・フォルム",
    exact: true,
  });
  const ability = dialog.getByRole("combobox", {
    name: "特性",
    exact: true,
  });
  await expect(species).toHaveValue("alpha");
  await ability.selectOption("pressure");
  await species.selectOption("");
  await expect(dialog).toBeHidden();
  await expect(species).toHaveCount(0);
  await expect(query).toBeVisible();
  await query.fill("ガブ");
  await candidate.click();
  await expect(dialog).toBeVisible();
  await expect(species).toHaveValue("alpha");
  await expect(ability).toHaveValue("pressure");
  await dialog
    .getByLabel("種族・フォルムを検索", { exact: true })
    .fill("がぶり");
  await dialog
    .getByRole("listbox", {
      name: "種族・フォルムの候補",
      exact: true,
    })
    .getByRole("option", { name: "ガブリアス", exact: true })
    .click();
  await expect(
    dialog.getByRole("spinbutton", { name: "HP 配分", exact: true }),
  ).toHaveValue("0");
  await dialog
    .getByRole("button", { name: "端末に保存して同期", exact: true })
    .click();
  await expect(dialog).toBeHidden();
  await expect(query).toBeVisible();
  await expect(query).toBeFocused();
  await expect(query).toHaveValue("");
  await expect.poll(() => saved?.build.speciesId).toBe("alpha");
  expect(saved?.build.statPoints).toEqual({
    hp: 0,
    atk: 0,
    def: 0,
    spa: 0,
    spd: 0,
    spe: 0,
  });
  await navigation
    .getByRole("button", { name: "自由計算", exact: true })
    .click();
  const attack = page.getByRole("group", { name: "攻撃側", exact: true });
  const freeQuery = attack.getByLabel("種族・フォルムを検索", { exact: true });
  await freeQuery.fill("ガブリアス");
  await freeQuery.press("Enter");
  await expect(
    attack.getByRole("combobox", { name: "種族・フォルム", exact: true }),
  ).toHaveValue("alpha");
  expect(requests.length).toBeGreaterThanOrEqual(2);
  expect(requests.every((path) => path === "/api/catalog")).toBe(true);
});

test("既存の配分不明は閲覧でき、確定前の保存を拒否して原本を保持する", async ({
  page,
}) => {
  const individual = {
    schemaVersion: 1,
    revision: 0,
    id: build.id,
    kind: "individual",
    build: { ...build, speciesId: "alpha", statPoints: null },
    memo: "既存個体",
    boxId: null,
  };
  let writes = 0;
  await mockOwner(page, "legacy-allocation");
  await page.route("**/api/catalog**", (route) =>
    route.fulfill({ json: catalog }),
  );
  await page.route("**/api/resources?*", (route) =>
    route.fulfill({
      json: {
        items: [
          { resourceId: individual.id, revision: 0, payload: individual },
        ],
        nextCursor: null,
      },
    }),
  );
  await page.route("**/api/resources/**", (route) => {
    if (route.request().method() !== "GET") {
      writes++;
      return route.abort();
    }
    return route.fulfill({
      json: { resourceId: individual.id, revision: 0, payload: individual },
    });
  });
  await page.goto("/");
  await switchWorkspace(page, "個体・パーティ管理");
  const view = page.getByRole("region", {
    name: "個体・ボックス・パーティ管理",
    exact: true,
  });
  await view.getByRole("button", { name: "一覧を取得", exact: true }).click();
  await view.getByRole("button", { name: "編集", exact: true }).click();
  await expect(view).toContainText("既存の努力値配分は不明");
  await expect(
    view.getByRole("textbox", { name: "メモ", exact: true }),
  ).toHaveValue("既存個体");
  await view
    .getByRole("button", { name: "端末に保存して同期", exact: true })
    .click();
  await expect(view).toContainText("配分不明のまま保存できません");
  expect(writes).toBe(0);
  expect(individual.build.statPoints).toBeNull();
  await view
    .getByRole("button", { name: "全能力0で配分を確定", exact: true })
    .click();
  await expect(
    view.getByRole("spinbutton", { name: "HP 配分", exact: true }),
  ).toHaveValue("0");
  expect(individual.build.statPoints).toBeNull();
});
