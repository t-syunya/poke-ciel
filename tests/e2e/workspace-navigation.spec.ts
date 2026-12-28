import { expect, type Locator, type Page, test } from "@playwright/test";
import { mockOwner } from "./helpers/workspace";

const destinations = [
  ["battle", "対戦ワークスペース"],
  ["collection", "個体・パーティ管理"],
  ["calculation", "自由計算"],
  ["statistics", "環境統計"],
  ["data", "データ管理"],
] as const;

type Destination = (typeof destinations)[number][0];

function navigation(page: Page) {
  return page.getByRole("navigation", { name: "機能切り替え" });
}

function destinationButton(page: Page, id: Destination) {
  const label = destinations.find(([destination]) => destination === id)?.[1];
  if (!label) throw new Error(`Unknown destination: ${id}`);
  return navigation(page).getByRole("button", { name: label, exact: true });
}

async function expectCurrent(page: Page, id: Destination) {
  const button = destinationButton(page, id);
  await expect(navigation(page).locator('[aria-current="page"]')).toHaveCount(
    1,
  );
  await expect(button).toHaveAttribute("aria-current", "page");
  await expect(button).toHaveAttribute("aria-controls", `workspace-${id}`);
  await expect(page.locator(".workspace-panel:not([hidden])")).toHaveCount(1);
  await expect(page.locator(`#workspace-${id}`)).toBeVisible();
  expect(
    await button.evaluate(
      (element) => getComputedStyle(element).backgroundColor,
    ),
  ).toBe("rgb(87, 80, 199)");
}

async function expectFocusedWithOutline(button: Locator) {
  await expect(button).toBeFocused();
  expect(
    await button.evaluate((element) => {
      const style = getComputedStyle(element);
      return `${style.outlineStyle} ${Number.parseFloat(style.outlineWidth)}px ${style.outlineColor}`;
    }),
  ).toBe("solid 3px rgb(137, 129, 237)");
}

async function activate(
  page: Page,
  button: Locator,
  key: "Enter" | "Space",
  id: Destination,
) {
  await expectFocusedWithOutline(button);
  await page.keyboard.press(key);
  await expectCurrent(page, id);
  await expectFocusedWithOutline(button);
}

test("認証なしでも5機能を表示し、TabとEnter・Spaceで往復できる", async ({
  page,
}) => {
  await page.route("**/api/me", (route) =>
    route.fulfill({ status: 401, json: {} }),
  );
  await page.goto("/");
  await expect(
    page.getByRole("button", { name: "Discordでログイン", exact: true }),
  ).toBeVisible();

  const nav = navigation(page);
  await expect(nav.getByRole("button")).toHaveText(
    destinations.map(([, label]) => label),
  );
  const divider = nav.locator(".workspace-divider");
  await expect(divider).toHaveCount(1);
  expect(
    await divider.evaluate((element) => {
      const style = getComputedStyle(element);
      return [
        element.previousElementSibling?.textContent,
        element.nextElementSibling?.textContent,
        `${style.borderTopStyle} ${Number.parseFloat(style.borderTopWidth)}px`,
      ];
    }),
  ).toEqual(["環境統計", "データ管理", "solid 1px"]);
  await expectCurrent(page, "battle");

  const buttons = Object.fromEntries(
    destinations.map(([id]) => [id, destinationButton(page, id)]),
  ) as Record<Destination, Locator>;

  for (let attempts = 0; attempts < 12; attempts++) {
    await page.keyboard.press("Tab");
    if (
      await buttons.battle.evaluate(
        (element) => element === document.activeElement,
      )
    )
      break;
    if (attempts === 11) throw new Error("対戦ボタンへTabで到達できません");
  }
  await expectFocusedWithOutline(buttons.battle);

  for (const [index, [id]] of destinations.slice(1).entries()) {
    await page.keyboard.press("Tab");
    await activate(page, buttons[id], index % 2 ? "Space" : "Enter", id);
  }
  for (const [index, [id]] of [...destinations].reverse().slice(1).entries()) {
    await page.keyboard.press("Shift+Tab");
    await activate(page, buttons[id], index % 2 ? "Space" : "Enter", id);
  }
});

test("環境統計の入力は同じDOMのまま保持され、390px幅でも操作できる", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mockOwner(page, "workspace-navigation");
  await page.route("**/api/meta?*", (route) =>
    route.fulfill({ status: 503, json: {} }),
  );
  await page.goto("/");

  const statisticsButton = destinationButton(page, "statistics");
  await statisticsButton.click();
  await expectCurrent(page, "statistics");
  const statisticsPanel = page.locator("#workspace-statistics");
  const input = statisticsPanel.getByLabel("種族・フォルムのShowdown ID", {
    exact: true,
  });
  await expect(input).toBeVisible();
  await input.fill("retained-form");
  await input.evaluate((element) =>
    element.setAttribute("data-e2e-retained", "same-dom"),
  );

  await destinationButton(page, "battle").click();
  await expectCurrent(page, "battle");
  await expect(input).toHaveAttribute("data-e2e-retained", "same-dom");
  await expect(input).toHaveValue("retained-form");
  await expect(input).toBeHidden();

  await statisticsButton.click();
  await expectCurrent(page, "statistics");
  await expect(input).toBeVisible();
  await expect(input).toHaveAttribute("data-e2e-retained", "same-dom");
  await expect(input).toHaveValue("retained-form");

  const boxes = await navigation(page)
    .getByRole("button")
    .evaluateAll((buttons) =>
      buttons.map((button) => {
        const rect = button.getBoundingClientRect();
        const style = getComputedStyle(button);
        return {
          left: rect.left,
          right: rect.right,
          width: rect.width,
          height: rect.height,
          display: style.display,
          visibility: style.visibility,
        };
      }),
    );
  expect(boxes).toHaveLength(destinations.length);
  for (const box of boxes) {
    expect(box.left).toBeGreaterThanOrEqual(0);
    expect(box.right).toBeLessThanOrEqual(390);
    expect(box.width).toBeGreaterThan(0);
    expect(box.height).toBeGreaterThanOrEqual(44);
    expect(box.display).not.toBe("none");
    expect(box.visibility).not.toBe("hidden");
  }
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(390);

  await page.keyboard.press("Tab");
  await activate(page, destinationButton(page, "data"), "Space", "data");
  await page.keyboard.press("Shift+Tab");
  await activate(page, statisticsButton, "Enter", "statistics");
  await expect(input).toBeVisible();
  await expect(input).toHaveAttribute("data-e2e-retained", "same-dom");
  await expect(input).toHaveValue("retained-form");
});
