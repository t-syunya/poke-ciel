import { expect, type Locator, test } from "@playwright/test";
import { mockOwner, switchWorkspace } from "./helpers/workspace";

async function controlStyle(locator: Locator) {
  return locator.evaluate((element) => {
    const style = getComputedStyle(element);
    return {
      backgroundColor: style.backgroundColor,
      borderColor: style.borderColor,
      borderRadius: style.borderRadius,
      color: style.color,
      cursor: style.cursor,
      opacity: Number(style.opacity),
      outline: `${style.outlineStyle} ${Number.parseFloat(style.outlineWidth)}px ${style.outlineColor}`,
    };
  });
}

test("配色・カード・フォーカス・エラーを表示し、狭幅でナビを折り返す", async ({
  page,
}) => {
  let releaseSignIn = () => {};
  const signInPending = new Promise<void>((resolve) => {
    releaseSignIn = resolve;
  });
  await page.route("**/api/me", (route) =>
    route.fulfill({ status: 401, json: {} }),
  );
  await page.route("**/api/auth/sign-in/social", async (route) => {
    await signInPending;
    await route.abort();
  });
  await page.goto("/");
  await expect(page.locator("main.app-main")).toBeVisible();
  for (const [selector, color] of [
    ["body", "rgb(247, 248, 252)"],
    [".workspace-sidebar", "rgb(32, 37, 54)"],
    ['.workspace-sidebar [aria-current="page"]', "rgb(87, 80, 199)"],
    [".workspace-panel.ui-card:not([hidden])", "rgb(255, 255, 255)"],
  ] as const) {
    expect(
      await page
        .locator(selector)
        .evaluate((element) => getComputedStyle(element).backgroundColor),
    ).toBe(color);
  }

  const discord = page.getByRole("button", {
    name: "Discordでログイン",
    exact: true,
  });
  await expect(discord).toBeVisible();
  await page.keyboard.press("Tab");
  await expect(discord).toBeFocused();
  expect((await controlStyle(discord)).outline).toBe(
    "solid 3px rgb(137, 129, 237)",
  );
  try {
    await discord.click();
    await expect(discord).toBeDisabled();
    const disabled = await controlStyle(discord);
    expect([disabled.cursor, disabled.opacity < 1]).toEqual([
      "not-allowed",
      true,
    ]);
    await page.setViewportSize({ width: 390, height: 844 });
    const layout = await page.evaluate(() => {
      const nav = document.querySelector<HTMLElement>(".workspace-sidebar");
      const body = document.querySelector<HTMLElement>(".workspace-page");
      if (!nav || !body) return null;
      const style = getComputedStyle(nav);
      return [
        style.flexDirection,
        style.flexWrap,
        nav.getBoundingClientRect().bottom <= body.getBoundingClientRect().top,
      ];
    });
    expect(layout).toEqual(["row", "wrap", true]);
  } finally {
    releaseSignIn();
  }

  const alert = page.getByRole("alert");
  await expect(alert).toContainText("認証操作を完了できませんでした");
  const state = await alert.evaluate((element) => {
    const range = document.createRange();
    range.selectNodeContents(element);
    const style = getComputedStyle(element);
    return {
      backgroundColor: style.backgroundColor,
      borderLeftColor: style.borderLeftColor,
      color: style.color,
      lineCount: new Set(
        Array.from(range.getClientRects()).map((rect) => Math.round(rect.top)),
      ).size,
      overflows: element.scrollWidth > element.clientWidth,
    };
  });
  expect(state).toMatchObject({
    backgroundColor: "rgb(255, 245, 245)",
    borderLeftColor: "rgb(187, 51, 51)",
    color: "rgb(140, 36, 36)",
  });
  expect(state.lineCount).toBeGreaterThan(1);
  expect(state.overflows).toBe(false);
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(390);
});

test("入力とボタンの通常・無効・フォーカスを共通スタイルで表示する", async ({
  page,
}) => {
  const battleId = "00000000-0000-4000-8000-000000000044";
  let releaseRequest = () => {};
  const requestPending = new Promise<void>((resolve) => {
    releaseRequest = resolve;
  });
  await mockOwner(page, "common-ui-controls");
  await page.route("**/api/meta?*", (route) =>
    route.fulfill({ status: 503, json: {} }),
  );
  await page.route(`**/api/temporary/${battleId}`, async (route) => {
    await requestPending;
    await route.abort();
  });
  await page.goto("/");
  await switchWorkspace(page, "環境統計");
  const statistics = page.getByRole("region", { name: "環境統計" });
  await statistics
    .getByLabel("種族・フォルムのShowdown ID", { exact: true })
    .fill("example");
  const battle = statistics.getByLabel("対戦ID", { exact: true });
  await battle.fill(battleId);
  expect(await controlStyle(battle)).toMatchObject({
    backgroundColor: "rgb(255, 255, 255)",
    borderColor: "rgb(209, 213, 229)",
    borderRadius: "10px",
    color: "rgb(21, 24, 38)",
    outline: "solid 3px rgb(137, 129, 237)",
  });
  const retain = statistics.getByRole("button", {
    name: "現在版を対戦に保持",
    exact: true,
  });
  await expect(retain).toBeEnabled();
  const normalButton = await controlStyle(retain);
  expect(normalButton).toMatchObject({
    backgroundColor: "rgb(243, 244, 250)",
    borderColor: "rgb(209, 213, 229)",
    borderRadius: "10px",
    opacity: 1,
  });
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  await expect(retain).toBeFocused();
  expect((await controlStyle(retain)).outline).toBe(
    "solid 3px rgb(137, 129, 237)",
  );
  try {
    await retain.click();
    await expect(retain).toBeDisabled();
    const disabledButton = await controlStyle(retain);
    expect(disabledButton.cursor).toBe("not-allowed");
    expect(disabledButton.opacity).toBeLessThan(normalButton.opacity);
    await expect(battle).toBeDisabled();
    expect((await controlStyle(battle)).cursor).toBe("not-allowed");
  } finally {
    releaseRequest();
  }
  await expect(retain).toBeEnabled();
});
