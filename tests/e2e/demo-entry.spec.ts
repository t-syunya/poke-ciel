import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import type { WorkerResponse } from "../../packages/domain/src/index.ts";

const label = "開発用デモ・合成データ";
const battleId = "00000000-0000-4000-8000-000000000101";
const imageRoot =
  "https://raw.githubusercontent.com/PokeAPI/sprites/d7b009d97244ac1454f6ef44ed808ad5b9f8edab/sprites/pokemon";
const garchompIcon = `${imageRoot}/versions/generation-ix/champions/icons/445.png`;
const rotomWashIcon = `${imageRoot}/versions/generation-ix/champions/icons/10009.png`;
const garchompArtwork = `${imageRoot}/other/official-artwork/445.png`;
const rotomWashArtwork = `${imageRoot}/other/official-artwork/10009.png`;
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
            export * from "/src/demo/catalog.ts?original";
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
      await expect(workspace).toContainText("ガブリアス");
      await expect(workspace).toContainText("ウォッシュロトム");
      const sources = (name: string) =>
        workspace
          .getByRole("region", { name, exact: true })
          .locator("img")
          .evaluateAll((images) =>
            images.map((image) => image.getAttribute("src")),
          );
      expect(await sources("自分の6枠")).toEqual(
        Array(3).fill([garchompIcon, rotomWashIcon]).flat(),
      );
      expect(await sources("相手の6枠")).toEqual([rotomWashIcon, garchompIcon]);
      expect(await sources("実際の場")).toEqual([
        garchompArtwork,
        rotomWashArtwork,
      ]);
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

test("開発用デモは画像通信失敗時も名前と代替表示を残す", async ({ page }) => {
  await page.route(
    "https://raw.githubusercontent.com/PokeAPI/sprites/**",
    (route) => route.abort(),
  );
  await page.goto(new URL("demo.html", process.env.PC_DEV_URL).href);
  const workspace = page.getByRole("region", {
    name: "対戦ワークスペース",
    exact: true,
  });
  await expect(workspace).toContainText("ガブリアス");
  await expect(workspace).toContainText("ウォッシュロトム");
  for (const frame of await workspace.locator(".pokemon-frame").all())
    await frame.scrollIntoViewIfNeeded();
  await expect(
    workspace.getByText("画像を表示できません", { exact: true }),
  ).toHaveCount(10);
  await expect(workspace.locator("img")).toHaveCount(0);
});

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
  await expect(page.getByText("ガブリアス")).toHaveCount(0);
  await expect(page.getByText("ウォッシュロトム")).toHaveCount(0);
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
          content.includes("3体を選出してください。") ||
          content.includes("syntheticdemo") ||
          content.includes(battleId),
        file,
      ).toBe(false);
    }
  }
});

test("開発用デモの選出画面で6枠から3体を順に選び、開始する", async ({
  page,
}) => {
  await mockPokemonImages(page);
  await page.goto(new URL("demo.html", process.env.PC_DEV_URL).href);
  const workspace = page.getByRole("region", {
    name: "対戦ワークスペース",
    exact: true,
  });
  await expect(workspace).toContainText("対戦状況: 対戦中");
  await page
    .getByRole("button", { name: "デモの保存対戦を表示", exact: true })
    .click();
  const saved = page.getByRole("combobox", {
    name: "デモの保存対戦",
    exact: true,
  });
  const preparing = saved.locator("option").filter({ hasText: "選出中" });
  await saved.selectOption(await preparing.getAttribute("value"));
  await page.getByRole("button", { name: "開く", exact: true }).click();

  const own = page.getByRole("region", { name: "自分の6枠", exact: true });
  await expect(own).toBeVisible();
  await expect(workspace).toContainText("対戦状況: 選出中");
  const selects = own.getByRole("combobox", { name: "選出", exact: true });
  await expect(selects).toHaveCount(6);
  const start = page.getByRole("button", { name: "対戦開始", exact: true });
  await expect(start).toBeDisabled();

  await selects.nth(2).selectOption("selected");
  await selects.nth(0).selectOption("selected");
  await expect(start).toBeDisabled();
  await selects.nth(4).selectOption("selected");
  await expect(start).toBeEnabled();
  await expect(selects.nth(1)).toBeDisabled();
  await expect(own.locator("fieldset").nth(2)).toContainText("選出順: 1番目");
  await expect(own.locator("fieldset").nth(0)).toContainText("選出順: 2番目");
  await expect(own.locator("fieldset").nth(4)).toContainText("選出順: 3番目");

  const opponent = page.getByRole("region", { name: "相手の6枠", exact: true });
  const opponentSlot1 = opponent.getByRole("combobox", {
    name: "相手枠1",
    exact: true,
  });
  const opponentSpecies = await opponentSlot1.inputValue();
  await opponentSlot1.selectOption("");
  await expect(start).toBeDisabled();
  await expect(workspace).toContainText("相手を1体以上入力してください。");
  await expect(selects.nth(2)).toHaveValue("selected");
  await expect(selects.nth(0)).toHaveValue("selected");
  await expect(selects.nth(4)).toHaveValue("selected");
  await opponentSlot1.selectOption(opponentSpecies);
  await expect(start).toBeEnabled();

  await selects.nth(0).selectOption("not-selected");
  await expect(start).toBeDisabled();
  await expect(own.locator("fieldset").nth(4)).toContainText("選出順: 2番目");
  await selects.nth(1).selectOption("selected");
  await expect(start).toBeEnabled();
  await start.click();
  await expect(workspace).toContainText("対戦状況: 対戦中");
});

test("開発用デモの合成観測を既定の推定Workerへ渡す", async ({ page }) => {
  await mockPokemonImages(page);
  const apiRequests: string[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.pathname.startsWith("/api/"))
      apiRequests.push(`${url.pathname}${url.search}`);
  });
  await page.goto(new URL("demo.html", process.env.PC_DEV_URL).href);
  await expect(
    page.getByRole("region", { name: "対戦ワークスペース", exact: true }),
  ).toBeVisible();
  const report = await page.evaluate(async () => {
    const battlesPath = "/src/demo/battles.ts";
    const inferencePath = "/src/demo/inference.ts";
    const { createDemoBattleStore } = await import(battlesPath);
    const { runDemoInference } = await import(inferencePath);
    const store = await createDemoBattleStore();
    let stop = () => {};
    try {
      return await new Promise<{
        observationIds: string[];
        candidates: number;
        retainedEvidence: boolean;
      }>((resolve, reject) => {
        stop = runDemoInference(
          store,
          (response: WorkerResponse) => {
            if (
              response.kind === "result" &&
              "targetPokemonId" in response.payload
            )
              resolve({
                observationIds: response.payload.observationIds,
                candidates: response.payload.candidates.length,
                retainedEvidence:
                  response.payload.evidence?.some(
                    (entry) =>
                      entry.observationId ===
                        "11111111-1111-4111-8111-111111111111" &&
                      entry.reason === "unverified-observation",
                  ) ?? false,
              });
            else if (response.kind === "error")
              reject(new Error(response.payload.code));
          },
          () => reject(new Error("Inference failed")),
        );
      });
    } finally {
      stop();
      store.close();
    }
  });
  expect(report.observationIds).toEqual([
    "11111111-1111-4111-8111-111111111111",
  ]);
  expect(report.candidates).toBeGreaterThan(0);
  expect(report.retainedEvidence).toBe(true);
  expect(apiRequests).toEqual([]);
});

test("開発用デモの双方の技と対象を既定の計算Workerで再計算する", async ({
  page,
}) => {
  const workers: string[] = [];
  page.on("worker", (worker) => workers.push(worker.url()));
  await mockPokemonImages(page);
  await page.goto(new URL("demo.html", process.env.PC_DEV_URL).href);
  const workspace = page.getByRole("region", {
    name: "対戦ワークスペース",
    exact: true,
  });
  const targets = workspace.getByRole("region", {
    name: "計算対象",
    exact: true,
  });
  const actual = targets.getByRole("region", {
    name: "実際の状態で計算",
    exact: true,
  });
  const rows = actual.locator("tbody tr");
  const names = rows.locator("td:nth-child(2)");
  const damages = rows.locator("td:last-child");
  const ranges = (count: number) =>
    Array.from({ length: count }, () => /\d+–\d+/);
  const calculationWorkers = () =>
    workers.filter((url) => url.includes("worker-entry")).length;

  await expect(rows).toHaveCount(8);
  await expect(damages).toHaveText(ranges(8));
  await expect.poll(calculationWorkers).toBe(1);
  await expect(names).toHaveText([
    "試験技一",
    "試験技一",
    "試験技二",
    "試験技二",
    "試験技一",
    "試験技一",
    "試験技二",
    "試験技二",
  ]);
  expect(await damages.nth(0).textContent()).not.toBe(
    await damages.nth(2).textContent(),
  );
  expect(await damages.nth(4).textContent()).not.toBe(
    await damages.nth(6).textContent(),
  );
  const initialOwn = await damages.nth(2).textContent();
  const initialOpponent = await damages.nth(6).textContent();

  await targets
    .getByRole("button", { name: "2: ウォッシュロトム", exact: true })
    .click();
  await expect(rows).toHaveCount(6);
  await expect(names).toHaveText([
    "試験技二",
    "試験技二",
    "試験技一",
    "試験技一",
    "試験技二",
    "試験技二",
  ]);
  await expect(damages).toHaveText(ranges(6));
  await expect.poll(calculationWorkers).toBe(2);
  await expect(damages.nth(0)).not.toHaveText(initialOwn ?? "");
  await expect(damages.nth(4)).not.toHaveText(initialOpponent ?? "");

  const switchedOpponent = await damages.nth(4).textContent();
  await targets
    .getByRole("button", { name: "2: ガブリアス", exact: true })
    .click();
  await expect(rows).toHaveCount(4);
  await expect(names).toHaveText([
    "試験技二",
    "試験技二",
    "試験技二",
    "試験技二",
  ]);
  await expect(damages).toHaveText(ranges(4));
  await expect.poll(calculationWorkers).toBe(3);
  await expect(damages.nth(2)).not.toHaveText(switchedOpponent ?? "");

  await targets.getByLabel("相手の全習得技を展開（未対応技も表示）").check();
  await expect(rows).toHaveCount(6);
  await expect(names).toHaveText([
    "試験技二",
    "試験技二",
    "試験技二",
    "試験技二",
    "試験技一",
    "試験技一",
  ]);
  await expect(damages).toHaveText(ranges(6));
  await expect.poll(calculationWorkers).toBe(4);
  expect(await damages.nth(2).textContent()).not.toBe(
    await damages.nth(4).textContent(),
  );
});
