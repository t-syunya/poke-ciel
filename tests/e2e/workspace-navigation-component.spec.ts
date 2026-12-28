import { expect, type Locator, type Page, test } from "@playwright/test";

const destinations = [
  ["battle", "対戦ワークスペース"],
  ["history", "対戦履歴"],
  ["collection", "個体・パーティ管理"],
  ["calculation", "自由計算"],
  ["statistics", "環境統計"],
  ["data", "データ管理"],
] as const;

type Destination = (typeof destinations)[number][0];

function navigation(page: Page) {
  return page.getByRole("navigation", { name: "機能切り替え" });
}

function button(page: Page, id: Destination) {
  const label = destinations.find(([destination]) => destination === id)?.[1];
  if (!label) throw new Error(`Unknown destination: ${id}`);
  return navigation(page).getByRole("button", { name: label, exact: true });
}

async function expectCurrent(page: Page, id: Destination) {
  const current = button(page, id);
  await expect(navigation(page).locator('[aria-current="page"]')).toHaveCount(
    1,
  );
  await expect(current).toHaveAttribute("aria-current", "page");
  await expect(page.locator(".workspace-panel:not([hidden])")).toHaveCount(1);
  await expect(page.locator(`#workspace-${id}`)).toBeVisible();
}

async function activate(
  page: Page,
  target: Locator,
  id: Destination,
  key: "Enter" | "Space",
) {
  await expect(target).toBeFocused();
  await page.keyboard.press(key);
  await expectCurrent(page, id);
  await expect(target).toBeFocused();
}

test("認証なしの制御用親部品でTabとEnter・Spaceにより往復し入力も保持する", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(new URL("navigation-test.html", process.env.PC_DEV_URL).href);
  await expect(navigation(page).getByRole("button")).toHaveText(
    destinations.map(([, label]) => label),
  );
  await expectCurrent(page, "battle");

  for (let attempts = 0; attempts < 12; attempts++) {
    await page.keyboard.press("Tab");
    if (
      await button(page, "battle").evaluate(
        (element) => element === document.activeElement,
      )
    )
      break;
    if (attempts === 11) throw new Error("対戦ボタンへTabで到達できません");
  }
  await expect(button(page, "battle")).toBeFocused();

  await page.keyboard.press("Tab");
  await activate(page, button(page, "history"), "history", "Enter");
  const retained = page.getByLabel("履歴の未送信入力", { exact: true });
  await retained.fill("未送信の条件");
  await retained.evaluate((element) =>
    element.setAttribute("data-retained", "same-dom"),
  );
  await button(page, "history").focus();

  for (const [offset, [id]] of destinations.slice(2).entries()) {
    await page.keyboard.press("Tab");
    await activate(page, button(page, id), id, offset % 2 ? "Space" : "Enter");
  }

  for (const [index, [id]] of [...destinations.slice(0, -1)]
    .reverse()
    .entries()) {
    await page.keyboard.press("Shift+Tab");
    await activate(page, button(page, id), id, index % 2 ? "Space" : "Enter");
    if (id === "history") {
      await expect(retained).toBeVisible();
      await expect(retained).toHaveValue("未送信の条件");
      await expect(retained).toHaveAttribute("data-retained", "same-dom");
    }
  }

  await expect(retained).toHaveValue("未送信の条件");
  expect(errors).toEqual([]);
});
