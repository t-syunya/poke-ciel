import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";

const heading = "開発用部品一覧・合成データ";

for (const fail of [false, true]) {
  test(`開発用部品一覧は通常起動から独立する（${fail ? "読み込み失敗" : "成功"}）`, async ({
    page,
  }) => {
    const requests: string[] = [];
    page.on("request", (request) =>
      requests.push(new URL(request.url()).pathname),
    );
    if (fail)
      await page.route("**/src/components/start.tsx*", (route) =>
        route.abort(),
      );
    await page.goto(new URL("components.html", process.env.PC_DEV_URL).href);
    await expect(page.getByRole("heading", { name: heading })).toBeVisible();
    if (fail) {
      await expect(page.getByRole("status")).toHaveText(
        "部品一覧を開始できませんでした。",
      );
    } else {
      await expect(page.locator(".workspace-shell")).toHaveCSS(
        "display",
        "grid",
      );
      const navigation = page.getByRole("navigation", {
        name: "機能切り替え",
      });
      await expect(navigation.getByRole("button")).toHaveText([
        "対戦ワークスペース",
        "対戦履歴",
        "個体・パーティ管理",
        "自由計算",
        "環境統計",
        "データ管理",
      ]);
      await expect(navigation.locator('[aria-current="page"]')).toHaveCount(1);
      await expect(
        navigation.getByRole("button", {
          name: "対戦ワークスペース",
          exact: true,
        }),
      ).toHaveAttribute("aria-current", "page");
    }
    expect(
      requests.filter((path) =>
        /^\/(api\/|src\/(main|shellGate)\.|sw\.js)/.test(path),
      ),
    ).toEqual([]);
  });
}

test("通常起動と本番の配信物に部品一覧を含めない", async ({ page }) => {
  await page.goto(new URL("/", process.env.PC_DEV_URL).href);
  await expect(
    page.getByRole("heading", { name: "PokéCiel", exact: true }),
  ).toBeVisible();
  await expect(page.getByText(heading)).toHaveCount(0);
  await expect(page.locator('a[href*="components.html"]')).toHaveCount(0);
  const dist = "apps/web/dist";
  const files = readdirSync(dist, { recursive: true, withFileTypes: true })
    .filter((file) => file.isFile())
    .map((file) => join(file.parentPath, file.name));
  expect(files).toContain(join(dist, "sw.js"));
  expect(files).toContain(join(dist, "index.html"));
  for (const file of files) {
    expect(file).not.toMatch(/components\.html$/);
    if (/\.(js|html|json|webmanifest|css)$/.test(file)) {
      const content = readFileSync(file, "utf8");
      expect(
        content.includes(heading) ||
          content.includes("components.html") ||
          content.includes("src/components/"),
        file,
      ).toBe(false);
      if (file.endsWith(".css"))
        expect(content.includes(".component-catalog"), file).toBe(false);
    }
  }
});
