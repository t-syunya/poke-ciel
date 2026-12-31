import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";

const label = "開発用デモ・合成データ";

for (const fail of [false, true]) {
  test(`開発用デモは通常起動から独立する（${fail ? "読み込み失敗" : "成功"}）`, async ({
    page,
  }) => {
    const requests: string[] = [];
    page.on("request", (request) =>
      requests.push(new URL(request.url()).pathname),
    );
    if (fail)
      await page.route("**/src/demo/start.ts*", (route) => route.abort());
    await page.goto(new URL("demo.html", process.env.PC_DEV_URL).href);
    await expect(page.getByRole("heading", { name: label })).toBeVisible();
    await expect(page.getByRole("status")).toHaveText(
      fail ? "デモを開始できませんでした。" : "デモの準備ができました。",
    );
    expect(
      requests.filter((path) =>
        /^\/(api\/|src\/(main|shellGate)\.|sw\.js)/.test(path),
      ),
    ).toEqual([]);
  });
}

test("通常起動と本番の配信物にデモを含めない", async ({ page }) => {
  const main = page.waitForRequest("**/src/main.tsx*");
  await page.goto(new URL("/", process.env.PC_DEV_URL).href);
  await main;
  await expect(page.getByText(label)).toHaveCount(0);
  await expect(page.locator('a[href*="demo.html"]')).toHaveCount(0);
  const dist = "apps/web/dist";
  const files = readdirSync(dist, { recursive: true, withFileTypes: true })
    .filter((file) => file.isFile())
    .map((file) => join(file.parentPath, file.name));
  expect(files).toContain(join(dist, "sw.js"));
  expect(files).toContain(join(dist, "index.html"));
  for (const file of files) {
    expect(file).not.toMatch(/demo\.html$/);
    if (/\.(js|html|json)$/.test(file)) {
      const content = readFileSync(file, "utf8");
      expect(
        content.includes(label) ||
          content.includes("demo.html") ||
          content.includes("src/demo/"),
        file,
      ).toBe(false);
    }
  }
});
