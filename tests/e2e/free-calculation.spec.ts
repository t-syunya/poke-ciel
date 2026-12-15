import { expect, test } from "@playwright/test";
import catalog from "../fixtures/m04-catalog.json";

test("自由計算の下書き保存失敗は再保存または確認した破棄まで更新を抑止する", async ({
  page,
}) => {
  await page.route("**/api/me", (route) =>
    route.fulfill({ json: { id: "draft-safety" } }),
  );
  await page.route("**/api/catalog", (route) =>
    route.fulfill({ json: catalog }),
  );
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
    .getByRole("button", { name: "自由計算", exact: true })
    .click();
  const view = page.getByRole("region", { name: "自由計算", exact: true });
  const apply = page.getByRole("button", { name: "保存を終えて更新を適用" });
  await expect(
    view.getByRole("group", { name: "攻撃側", exact: true }),
  ).toBeVisible();
  await expect(apply).toBeEnabled();
  await page.evaluate(() => {
    sessionStorage.setItem("fail-calculation-save", "true");
    const original = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (
        key.includes("poke-ciel-calculation-v1") &&
        sessionStorage.getItem("fail-calculation-save")
      )
        throw new DOMException("quota", "QuotaExceededError");
      original.call(this, key, value);
    };
  });
  const attack = view.getByRole("group", { name: "攻撃側", exact: true });
  await attack.getByLabel("atk ランク", { exact: true }).fill("2");
  await expect(view).toContainText("下書きを保存できません");
  await expect(
    view.getByRole("combobox", { name: "保存済み下書き", exact: true }),
  ).toBeDisabled();
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect(apply).toBeDisabled();
  await expect(view.getByRole("button", { name: "版を読み込む" })).toHaveCount(
    0,
  );
  page.once("dialog", (dialog) => dialog.accept());
  await view.getByRole("button", { name: "未保存の変更を破棄" }).click();
  await expect(attack.getByLabel("atk ランク", { exact: true })).toHaveValue(
    "0",
  );
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect(apply).toBeEnabled();
  await attack.getByLabel("atk ランク", { exact: true }).fill("3");
  await expect(apply).toBeDisabled();
  await page.evaluate(() => sessionStorage.removeItem("fail-calculation-save"));
  await view.getByRole("button", { name: "下書きの保存を再試行" }).click();
  await expect(view).toContainText("下書きをこの端末に保存しました");
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect(apply).toBeEnabled();
  await page.reload();
  await page
    .getByRole("navigation", { name: "機能切り替え" })
    .getByRole("button", { name: "自由計算", exact: true })
    .click();
  await expect(attack.getByLabel("atk ランク", { exact: true })).toHaveValue(
    "3",
  );
});

test("認証済みcatalogから専用Workerで自由計算し、入力変更・交換・未対応・再読込を扱う", async ({
  page,
}) => {
  let available = true;
  await page.route("**/api/me", (route) =>
    route.fulfill({ json: { id: "m04-calculation-ui" } }),
  );
  await page.route("**/api/catalog", (route) =>
    available ? route.fulfill({ json: catalog }) : route.abort(),
  );
  await page.goto("/");
  await page
    .getByRole("navigation", { name: "機能切り替え" })
    .getByRole("button", { name: "自由計算", exact: true })
    .click();
  const view = page.getByRole("region", { name: "自由計算", exact: true });
  await expect(
    view.getByRole("heading", { name: "通常（命中時）", exact: true }),
  ).toBeVisible();
  const normal = view.getByRole("region", {
    name: "通常（命中時）",
    exact: true,
  });
  await expect(normal).toContainText("ダメージ");
  await expect(normal).toContainText("実機未検証");
  const attack = view.getByRole("group", { name: "攻撃側", exact: true });
  const defense = view.getByRole("group", { name: "防御側", exact: true });
  await defense.getByLabel("reflect", { exact: true }).check();
  await normal
    .getByText("適用補正の内訳（実機未検証）", { exact: true })
    .click();
  await expect(
    normal.getByText(/補正内訳（通常・各打）: やけど/),
  ).toContainText("壁 ×0.5（重複なし）");
  const critical = view.getByRole("region", {
    name: "急所（命中時）",
    exact: true,
  });
  await critical
    .getByText("適用補正の内訳（実機未検証）", { exact: true })
    .click();
  await expect(
    critical.getByText(/補正内訳（急所・各打）: やけど/),
  ).toContainText("壁 急所で無視");
  await defense.getByLabel("reflect", { exact: true }).uncheck();
  await expect(
    attack.getByRole("combobox", { name: "種族・フォルム", exact: true }),
  ).toContainText("試験甲");
  const selectedSpecies = await attack
    .getByRole("combobox", { name: "種族・フォルム", exact: true })
    .inputValue();
  await attack
    .getByLabel("種族・フォルムを検索", { exact: true })
    .fill("該当なし");
  await expect(attack).toContainText("検索結果はありません");
  await expect(
    attack.getByRole("combobox", { name: "種族・フォルム", exact: true }),
  ).toHaveValue(selectedSpecies);
  await attack.getByLabel("種族・フォルムを検索", { exact: true }).fill("試験");
  const combined = view.getByRole("region", {
    name: "命中・急所率を含む無条件分布",
    exact: true,
  });
  await expect(combined).toContainText("最終命中率（実機未検証）: 100.00%");
  await attack.getByLabel("accuracy ランク", { exact: true }).fill("-1");
  await expect(combined).toContainText("最終命中率（実機未検証）: 75.00%");
  await expect(combined).toContainText("有限回では保証なし");
  await attack.getByLabel("accuracy ランク", { exact: true }).fill("0");
  await attack.getByLabel("atk ランク", { exact: true }).fill("6");
  await defense.getByLabel("現在HP（空欄は満タン）", { exact: true }).fill("0");
  await expect(normal).toContainText("HP 0 / 155");
  await view.getByRole("button", { name: "攻守を入れ替え" }).click();
  await expect(defense.getByLabel("atk ランク", { exact: true })).toHaveValue(
    "6",
  );
  await expect(
    attack.getByLabel("現在HP（空欄は満タン）", { exact: true }),
  ).toHaveValue("0");
  const terrain = view.getByRole("combobox", {
    name: "フィールド",
    exact: true,
  });
  await terrain.selectOption("grassyterrain");
  await expect(normal).toContainText("数値未対応");
  await expect(normal).not.toContainText("ダメージ");
  await expect(combined).not.toContainText("最終命中率");
  await expect(normal).not.toContainText("適用補正の内訳");
  await terrain.selectOption("none");
  await expect(normal).toContainText("ダメージ");
  available = false;
  await page.reload();
  await page
    .getByRole("navigation", { name: "機能切り替え" })
    .getByRole("button", { name: "自由計算", exact: true })
    .click();
  await expect(
    page.getByRole("region", { name: "自由計算", exact: true }),
  ).toContainText("端末の保存版・オフライン");
  await expect(
    page.getByRole("region", { name: "通常（命中時）", exact: true }),
  ).toContainText("ダメージ");
  await expect(view).toContainText("この端末の下書きを復元しました");
  await expect(defense.getByLabel("atk ランク", { exact: true })).toHaveValue(
    "6",
  );
  await expect(
    attack.getByLabel("現在HP（空欄は満タン）", { exact: true }),
  ).toHaveValue("0");
  await page.route("**/api/me", (route) =>
    route.fulfill({ json: { id: "m04-other-owner" } }),
  );
  available = true;
  await page.reload();
  await page
    .getByRole("navigation", { name: "機能切り替え" })
    .getByRole("button", { name: "自由計算", exact: true })
    .click();
  await expect(view).toContainText("未保存の下書き");
  await expect(defense.getByLabel("atk ランク", { exact: true })).toHaveValue(
    "0",
  );
  await expect(
    attack.getByLabel("現在HP（空欄は満タン）", { exact: true }),
  ).toHaveValue("");
  await page.route("**/api/auth/sign-out", (route) =>
    route.fulfill({ json: {} }),
  );
  await page.getByRole("button", { name: "ログアウト", exact: true }).click();
  await expect(
    page.getByRole("region", { name: "自由計算", exact: true }),
  ).toHaveCount(0);
});
