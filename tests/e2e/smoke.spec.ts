import { expect, test } from "@playwright/test";

test("ビルドした画面がJavaScriptエラーなく起動する", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const response = await page.goto("/");
  expect(response?.status()).toBe(200);
  await expect(page).toHaveTitle("PokéCiel");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("PokéCiel");
  await expect(
    page.getByText("計算・推定機能はまだ利用できません。", { exact: false }),
  ).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute("lang", "ja");
  await page.reload();
  await expect(page.getByRole("main")).toBeVisible();
  expect(errors).toEqual([]);
});
