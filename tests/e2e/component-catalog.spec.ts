import { expect, test } from "@playwright/test";

test("部品一覧に本体ボタンと独立したWorkspaceNavigationの例を表示する", async ({
  page,
}) => {
  await page.goto(new URL("/components.html", process.env.PC_DEV_URL).href);

  const catalog = page.getByRole("region", { name: "部品名・状態" });
  await expect(catalog).toBeVisible();
  const entries = catalog.getByRole("region");
  await expect(entries).toHaveCount(2);
  await expect(entries.locator("h3")).toHaveText([
    "button",
    "WorkspaceNavigation",
  ]);

  const buttonEntry = entries.nth(0);
  await expect(buttonEntry.getByRole("heading", { level: 4 })).toHaveText([
    "通常",
    "無効",
  ]);
  const buttons = buttonEntry.getByRole("button", {
    name: "保存する",
    exact: true,
  });
  await expect(buttons).toHaveCount(2);
  await expect(buttons.nth(0)).toBeEnabled();
  await expect(buttons.nth(0)).toHaveAttribute("type", "button");
  await expect(buttons.nth(1)).toBeDisabled();
  await expect(buttons.nth(1)).toHaveAttribute("type", "button");

  const workspaceEntry = entries.nth(1);
  await expect(workspaceEntry.getByRole("heading", { level: 4 })).toHaveText(
    "通常",
  );
  const navigation = workspaceEntry.getByRole("navigation", {
    name: "機能切り替え",
  });
  await expect(navigation).toBeVisible();
  await expect(navigation.getByRole("button")).toHaveText([
    "対戦ワークスペース",
    "対戦履歴",
    "個体・パーティ管理",
    "自由計算",
    "環境統計",
    "データ管理",
  ]);
  await expect(navigation.locator('[aria-current="page"]')).toHaveText(
    "対戦ワークスペース",
  );
});
