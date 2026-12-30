import { expect, type Locator, test } from "@playwright/test";
import { normalizeSynthetic } from "../../packages/meta/src/index";

async function expectMetaLabels(region: Locator) {
  const moveCard = region.locator('.meta-category[aria-label="技"]');
  const missingCard = region.locator('.meta-category[aria-label="持ち物"]');
  const unpublishedCard = region.locator('.meta-category[aria-label="特性"]');
  await expect(moveCard).toHaveAttribute("data-state", "fresh");
  await expect(moveCard.getByText("合成技: 0%")).toBeVisible();
  await expect(missingCard).toHaveAttribute("data-state", "missing");
  const missingStatus = missingCard.getByText("欠損あり", { exact: true });
  await expect(missingStatus).toHaveAttribute("data-tone", "missing");
  await expect(missingStatus).toBeVisible();
  await expect(missingCard.getByText("割合不明")).toBeVisible();
  await expect(
    missingCard.getByText(
      "欠損を含む長い日本語の名前が環境統計カードから横に溢れないことを確かめる持ち物",
    ),
  ).toBeVisible();
  await expect(unpublishedCard).toHaveAttribute("data-state", "unpublished");
  const unpublishedStatus = unpublishedCard.getByText("掲載データなし", {
    exact: true,
  });
  await expect(unpublishedStatus).toHaveAttribute("data-tone", "neutral");
  await expect(unpublishedStatus).toBeVisible();
  await expect(unpublishedCard).not.toContainText("0%");
  await expect(unpublishedCard).not.toContainText("0件");
}

async function expectMetaLayout(region: Locator, width: number) {
  await expectMetaLabels(region);
  const columns = await region
    .locator(".meta-categories")
    .evaluate(
      (element) =>
        getComputedStyle(element).gridTemplateColumns.trim().split(/\s+/)
          .length,
    );
  expect(columns).toBe(width > 800 ? 2 : 1);
  const cards = region.locator(".meta-category");
  await expect(cards).toHaveCount(6);
  const boxes = [];
  for (let index = 0; index < 6; index++) {
    const box = await cards.nth(index).boundingBox();
    if (!box) throw new Error("Missing category card");
    boxes.push(box);
  }
  if (width > 800) {
    for (let index = 0; index < boxes.length; index += 2) {
      const left = boxes[index];
      const right = boxes[index + 1];
      if (!left || !right) throw new Error("Missing category card");
      expect(Math.abs(left.y - right.y)).toBeLessThanOrEqual(2);
      expect(left.x + left.width).toBeLessThanOrEqual(right.x + 1);
    }
  } else {
    for (let index = 1; index < boxes.length; index++) {
      const previous = boxes[index - 1];
      const current = boxes[index];
      if (!previous || !current) throw new Error("Missing category card");
      expect(Math.abs(previous.x - current.x)).toBeLessThanOrEqual(2);
      expect(previous.y + previous.height).toBeLessThanOrEqual(current.y + 1);
    }
  }
  const fit = await region.locator(".meta-content").evaluate((content) => {
    const elements = [
      content,
      ...Array.from(
        content.querySelectorAll<HTMLElement>(".meta-summary, .meta-category"),
      ),
    ];
    return {
      documentWidth: document.documentElement.scrollWidth,
      overflows: elements.flatMap((element) => {
        const overflow = element.scrollWidth - element.clientWidth;
        return overflow > 1 ? [`${element.className}:${overflow}`] : [];
      }),
    };
  });
  expect(fit.documentWidth).toBeLessThanOrEqual(width);
  expect(fit.overflows).toEqual([]);
}

test("TASK-116 認証後だけ環境統計を表示し、フォルム切替と未確認ソースを安全に扱う", async ({
  page,
}) => {
  const now = Date.now();
  await page.clock.install({ time: now });
  await page.clock.pauseAt(now + 1000);
  let authenticated = false;
  await page.route("**/api/me", (route) =>
    route.fulfill({
      status: authenticated ? 200 : 401,
      json: authenticated
        ? { id: "meta-ui-owner" }
        : { code: "unauthenticated" },
    }),
  );
  const requests: string[] = [];
  let currentVersion = "a".repeat(64);
  let currentStatus = "stale";
  await page.route("**/api/meta?*", (route) => {
    const id = new URL(route.request().url()).searchParams.get("speciesId");
    requests.push(id ?? "");
    return route.fulfill({
      json:
        id === "exampleform"
          ? {
              status: "fresh",
              version: "unreviewed",
              data: { attribution: "未確認の実統計" },
            }
          : {
              status: currentStatus,
              version: currentVersion,
              data: normalizeSynthetic(
                {
                  showdownId: "example",
                  format: "Singles",
                  season: "Current",
                  date: null,
                  rows: [
                    {
                      category: "move",
                      name: "sample",
                      rank: 1,
                      percentage: "0%",
                      percentage_value: 0,
                    },
                    {
                      category: "held_item",
                      name: "missing",
                      rank: 1,
                      percentage: "",
                      percentage_value: null,
                    },
                  ],
                },
                "example",
                {
                  species: { example: "合成" },
                  move: { sample: "合成技" },
                  held_item: {
                    missing:
                      "欠損を含む長い日本語の名前が環境統計カードから横に溢れないことを確かめる持ち物",
                  },
                  ability: {},
                  stat_alignment: {},
                  teammate: {},
                },
                now,
              ),
            },
    });
  });
  await page.goto("/");
  await page
    .getByRole("navigation", { name: "機能切り替え" })
    .getByRole("button", { name: "環境統計", exact: true })
    .click();
  const region = page.getByRole("region", { name: "環境統計", exact: true });
  await expect(region).toHaveCount(0);
  authenticated = true;
  await page.clock.runFor(5000);
  const input = region.getByLabel("種族・フォルムのShowdown ID");
  await expect(input).toBeVisible();
  await input.fill("example");
  await expect(region).toContainText("合成技: 0%");
  await expect(region).toContainText("実統計ではありません");
  await expect(region).toContainText("旧正常版");
  const summary = region.locator(".meta-summary");
  const details = summary.getByText("環境統計の詳細", { exact: true });
  const version = summary.locator("code");
  await expect(version).toBeHidden();
  await details.click();
  await expect(version).toBeVisible();
  await expect(version).toContainText(currentVersion);
  const staleStatus = region.locator(".meta-summary .ui-status");
  await expect(staleStatus).toContainText("旧正常版");
  await expect(staleStatus).toHaveAttribute("data-tone", /.+/);
  const staleTone = await staleStatus.getAttribute("data-tone");
  await page.setViewportSize({ width: 1440, height: 900 });
  await expectMetaLayout(region, 1440);
  await page.screenshot({
    path: test.info().outputPath("task-116-statistics-1440.png"),
    fullPage: true,
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await expectMetaLayout(region, 390);
  await page.screenshot({
    path: test.info().outputPath("task-116-statistics-390.png"),
    fullPage: true,
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  currentVersion = "c".repeat(64);
  currentStatus = "fresh";
  await page.clock.runFor(5000);
  await expect(version).toContainText(currentVersion);
  await expect(version).toBeHidden();
  await details.click();
  await expect(version).toBeVisible();
  await expect(region).not.toContainText("旧正常版");
  const freshStatus = region.locator(".meta-summary .ui-status");
  await expect(freshStatus).toBeVisible();
  await expect(freshStatus).toContainText("正常");
  await expect(freshStatus).toHaveAttribute("data-tone", /.+/);
  expect(await freshStatus.getAttribute("data-tone")).not.toBe(staleTone);
  await page.setViewportSize({ width: 1440, height: 900 });
  await expectMetaLayout(region, 1440);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(freshStatus).toBeVisible();
  await expect(freshStatus).toContainText("正常");
  await expect(region).not.toContainText("旧正常版");
  await expectMetaLayout(region, 390);
  await page.setViewportSize({ width: 1440, height: 900 });
  currentStatus = "stale";
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(region).toContainText("旧正常版");
  currentStatus = "fresh";
  await page.evaluate(() =>
    document.dispatchEvent(new Event("visibilitychange")),
  );
  await expect(region).not.toContainText("旧正常版");
  const battleId = "00000000-0000-4000-8000-000000000001";
  let serverRevision = 0;
  let finishedAt: number | null = null;
  let authorityDelay: Promise<void> | undefined;
  let authorityWaiting = false;
  let authorityAvailable = true;
  let authorityRequests = 0;
  await page.route(`**/api/temporary/${battleId}`, async (route) => {
    authorityRequests++;
    authorityWaiting = true;
    await authorityDelay;
    if (!authorityAvailable)
      return route.fulfill({ status: 503, json: { code: "unavailable" } });
    return route.fulfill({
      json: {
        schemaVersion: 1,
        battleId,
        ownerId: "meta-ui-owner",
        revision: serverRevision,
        lastAcceptedEditAt: now,
        finishedAt,
        deletedAt: null,
        payload: {
          schemaVersion: 1,
          revision: 0,
          pokemonId: battleId,
          moves: [],
          abilityId: null,
          itemId: null,
        },
      },
    });
  });
  let retained = false;
  await page.route(`**/api/temporary/${battleId}/meta**`, async (route) => {
    const request = route.request();
    if (request.method() === "POST") {
      expect(request.postDataJSON()).toEqual({
        speciesId: "example",
        revision: 0,
      });
      retained = true;
    } else {
      expect(new URL(request.url()).searchParams.get("revision")).toBe("0");
    }
    return route.fulfill({ status: 404, json: { code: "not_found" } });
  });
  await region.getByLabel("対戦ID", { exact: true }).fill(battleId);
  await region.getByRole("button", { name: "現在版を対戦に保持" }).click();
  await expect.poll(() => retained).toBe(true);
  await expect(region).toContainText("対戦ID・版・期限を確認してください");
  await region.getByRole("button", { name: "保存参照を復元" }).click();
  await expect(region).toContainText("対戦ID・版・期限を確認してください");
  const referenceVersion = "b".repeat(64);
  let available = true;
  let delay: Promise<void> | undefined;
  let waiting = false;
  const referenceMethods: string[] = [];
  let referenceStatus = "fresh";
  await page.route(`**/api/temporary/${battleId}/meta**`, async (route) => {
    referenceMethods.push(route.request().method());
    const query = new URL(route.request().url()).searchParams;
    expect(query.get("speciesId")).toBe("example");
    expect(query.get("revision")).toMatch(/^(0|1)$/);
    waiting = true;
    await delay;
    return route.fulfill(
      available
        ? {
            json: {
              status: referenceStatus,
              version: referenceVersion,
              data: normalizeSynthetic(
                {
                  showdownId: "example",
                  format: "Singles",
                  season: "Current",
                  date: null,
                  rows: [],
                },
                "example",
                {
                  species: { example: "合成" },
                  move: {},
                  held_item: {},
                  ability: {},
                  stat_alignment: {},
                  teammate: {},
                },
                now,
              ),
            },
          }
        : { status: 404, json: { code: "not_found" } },
    );
  });
  const restore = region.getByRole("button", { name: "保存参照を復元" });
  const success = "保存済みの必要参照を復元しました。";
  await restore.click();
  await expect(region).toContainText(referenceVersion);
  await expect(region).toContainText(success);
  const currentRequests = requests.length;
  referenceStatus = "stale";
  await page.clock.runFor(5000);
  await expect(region).toContainText("旧正常版");
  referenceStatus = "fresh";
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(region).not.toContainText("旧正常版");
  await expect(region).toContainText(referenceVersion);
  referenceStatus = "stale";
  await page.evaluate(() =>
    document.dispatchEvent(new Event("visibilitychange")),
  );
  await expect(region).toContainText("旧正常版");
  expect(requests).toHaveLength(currentRequests);
  expect(referenceMethods).toEqual(["GET", "GET", "GET", "GET"]);
  // Successful meta responses cannot restore a revoked battle authority.
  authorityAvailable = false;
  for (let poll = 0; poll < 3; poll++) {
    const previousAuthorityRequests = authorityRequests;
    const previousMetaRequests = referenceMethods.length;
    await page.clock.runFor(5000);
    await expect
      .poll(() => authorityRequests)
      .toBeGreaterThan(previousAuthorityRequests);
    await expect
      .poll(() => referenceMethods.length)
      .toBeGreaterThan(previousMetaRequests);
    await expect(region).toContainText("環境統計は利用できません");
    await expect(region).not.toContainText(referenceVersion);
  }
  authorityAvailable = true;
  const previousAuthorityRequests = authorityRequests;
  await page.clock.runFor(5000);
  await expect
    .poll(() => authorityRequests)
    .toBeGreaterThan(previousAuthorityRequests);
  await expect(region).toContainText(referenceVersion);
  // The reopened authority must continue to be verified on subsequent polls.
  authorityAvailable = false;
  await page.clock.runFor(5000);
  await expect(region).not.toContainText(referenceVersion);
  authorityAvailable = true;
  await region
    .getByLabel("対戦ID", { exact: true })
    .fill("00000000-0000-4000-8000-000000000002");
  await expect(region).not.toContainText(referenceVersion);
  await expect(region).not.toContainText(success);
  await region.getByLabel("対戦ID", { exact: true }).fill(battleId);
  await restore.click();
  await expect(region).toContainText(referenceVersion);
  serverRevision = 1;
  await region.getByLabel("対戦のrevision").fill("1");
  await expect(region).not.toContainText(referenceVersion);
  await expect(region).not.toContainText(success);
  await restore.click();
  await expect(region).toContainText(referenceVersion);
  serverRevision = 2;
  await page.clock.runFor(5000);
  await expect(region).not.toContainText(referenceVersion);
  serverRevision = 1;
  finishedAt = now;
  await restore.click();
  await expect(region).toContainText(referenceVersion);
  let releaseAuthority = () => {};
  authorityDelay = new Promise<void>((resolve) => {
    releaseAuthority = resolve;
  });
  authorityWaiting = false;
  await restore.click();
  await expect.poll(() => authorityWaiting).toBe(true);
  await expect(region).not.toContainText(referenceVersion);
  await page.clock.fastForward(7 * 86_400_000);
  await expect(region).not.toContainText(referenceVersion);
  await expect(region).not.toContainText(success);
  releaseAuthority();
  authorityDelay = undefined;
  await expect(restore).toBeEnabled();
  await expect(region).not.toContainText(referenceVersion);
  finishedAt = await page.evaluate(() => Date.now());
  await restore.click();
  await expect(region).toContainText(referenceVersion);
  // Selection changes must retain the clock reached before wall rollback.
  await page.clock.setSystemTime(now - 1000);
  await input.fill("exampleform");
  await input.fill("example");
  await region
    .getByLabel("対戦ID", { exact: true })
    .fill("00000000-0000-4000-8000-000000000002");
  await region.getByLabel("対戦ID", { exact: true }).fill(battleId);
  await region.getByLabel("対戦のrevision").fill("0");
  await region.getByLabel("対戦のrevision").fill("1");
  let release = () => {};
  delay = new Promise<void>((resolve) => {
    release = resolve;
  });
  waiting = false;
  await restore.click();
  await expect.poll(() => waiting).toBe(true);
  // The delayed response crosses the deadline despite the earlier rollback.
  await page.clock.fastForward(7 * 86_400_000);
  await expect(region).not.toContainText(referenceVersion);
  await expect(region).not.toContainText(success);
  release();
  delay = undefined;
  await expect(restore).toBeEnabled();
  await expect(region).not.toContainText(referenceVersion);
  available = false;
  await restore.click();
  await expect(region).toContainText("対戦ID・版・期限を確認してください");
  await expect(region).toContainText("環境統計は利用できません");
  const unavailableStatus = region.locator(".meta-content .ui-status");
  await expect(unavailableStatus).toContainText("候補の除外は行いません");
  await expect(unavailableStatus).toHaveAttribute("data-tone", /.+/);
  await expect(region).not.toContainText(referenceVersion);
  await expect(region).not.toContainText(success);
  await input.fill("exampleform");
  await expect.poll(() => requests.includes("exampleform")).toBe(true);
  await expect(region).toContainText("環境統計は利用できません");
  await expect(region).not.toContainText("未確認の実統計");
  await input.fill("invalid id");
  await expect(region).toContainText("IDの形式を確認してください");
  expect(requests).not.toContain("invalid id");
  authenticated = false;
  await page.clock.runFor(5000);
  await expect(region).toHaveCount(0);
});
