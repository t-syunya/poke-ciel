import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";

const label = "開発用デモ・合成データ";
const battleId = "00000000-0000-4000-8000-000000000101";
const cases = [
  ["成功", null],
  ["読み込み失敗", "start"],
  ["初期化失敗", "data"],
  ["対戦データ初期化失敗", "battles"],
  ["カタログ初期化失敗", "catalog"],
] as const;

async function mockPokemonImages(page: Page) {
  const pixel = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
    "base64",
  );
  await page.route(
    "https://raw.githubusercontent.com/PokeAPI/sprites/**",
    (route) =>
      route.fulfill({ status: 200, contentType: "image/png", body: pixel }),
  );
}

for (const [name, fail] of cases) {
  test(`開発用デモは通常起動から独立する（${name}）`, async ({ page }) => {
    await mockPokemonImages(page);
    const requests: string[] = [];
    page.on("request", (request) =>
      requests.push(new URL(request.url()).pathname),
    );
    if (fail === "start")
      await page.route("**/src/demo/start.ts*", (route) => route.abort());
    if (fail === "data")
      await page.route("**/src/demo/data.ts*", (route) =>
        route.fulfill({
          contentType: "text/javascript",
          body: 'export const createDemoData = () => Promise.reject(new Error("invalid demo data"));',
        }),
      );
    if (fail === "battles")
      await page.route("**/src/demo/battles.ts*", (route) =>
        route.fulfill({
          contentType: "text/javascript",
          body: 'export const createDemoBattleStore = () => Promise.reject(new Error("invalid demo battles"));',
        }),
      );
    if (fail === "catalog")
      await page.route("**/src/demo/catalog.ts*", (route) => {
        if (new URL(route.request().url()).searchParams.has("original"))
          return route.continue();
        return route.fulfill({
          contentType: "text/javascript",
          body: `
            import { validateDemoBattleCatalog } from "/src/demo/catalog.ts?original";
            export { validateDemoBattleCatalog };
            export const createDemoBattleCatalog = () => {
              Reflect.set(window, "demoCreateBattleCatalogCalled", true);
              return Promise.reject(new Error("invalid demo catalog"));
            };
          `,
        });
      });
    await page.goto(new URL("demo.html", process.env.PC_DEV_URL).href);
    const workspace = page.getByRole("region", {
      name: "対戦ワークスペース",
      exact: true,
    });
    if (fail) {
      await expect(page.locator("main#demo[role=status]")).toHaveText(
        "デモを開始できませんでした。",
      );
      await expect(workspace).toHaveCount(0);
    } else {
      await expect(workspace).toBeVisible();
      await expect(workspace).toContainText(
        "手動編集をメモリ内のデモ記録へ保存します。デモ終了時に破棄されます。",
      );
      await expect(
        workspace.getByLabel("最大HP", { exact: true }).first(),
      ).toBeEnabled();
      await expect(workspace).toContainText("試験甲");
      await expect(workspace).toContainText("試験乙");
    }
    if (fail !== "start") expect(requests).toContain("/src/demo/start.ts");
    if (fail === "battles") expect(requests).toContain("/src/demo/battles.ts");
    if (fail === "catalog") {
      expect(requests).toContain("/src/demo/catalog.ts");
      expect(
        await page.evaluate(() =>
          Reflect.get(window, "demoCreateBattleCatalogCalled"),
        ),
      ).toBe(true);
    }
    expect(
      requests.filter((path) =>
        /^\/(api\/|src\/(main|shellGate)\.|sw\.js)/.test(path),
      ),
    ).toEqual([]);
  });
}

test("通常起動と本番の配信物にデモを含めない", async ({ page }) => {
  await page.route("**/api/me", (route) =>
    route.fulfill({ status: 401, json: {} }),
  );
  const main = page.waitForRequest("**/src/main.tsx*");
  await page.goto(new URL("/", process.env.PC_DEV_URL).href);
  await main;
  await expect(
    page.getByRole("button", { name: "Discordでログイン", exact: true }),
  ).toBeVisible();
  await expect(page.getByText(label)).toHaveCount(0);
  await expect(page.getByText("試験甲")).toHaveCount(0);
  await expect(page.getByText("試験乙")).toHaveCount(0);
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
          content.includes("src/demo/") ||
          content.includes(battleId),
        file,
      ).toBe(false);
    }
  }
});
