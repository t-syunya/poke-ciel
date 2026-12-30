import { expect, type Locator, test } from "@playwright/test";
import build from "../fixtures/domain/build-v1.json";
import { mockOwner, switchWorkspace } from "./helpers/workspace";

const viewports = [
  { label: "広幅", width: 1440, height: 900 },
  { label: "狭幅", width: 390, height: 844 },
] as const;

async function expectDataManagementLayout(
  management: Locator,
  width: number,
  expectConflictGrid = true,
) {
  const layout = await management.evaluate((element) => {
    const container = element.getBoundingClientRect();
    const cards = Array.from(
      element.querySelectorAll<HTMLElement>(
        ":scope > section:not([hidden]), :scope > fieldset:not([hidden])",
      ),
    ).map((card) => {
      const rect = card.getBoundingClientRect();
      const style = getComputedStyle(card);
      return {
        className: card.className,
        background: style.backgroundColor,
        borderRadius: style.borderRadius,
        left: rect.left,
        right: rect.right,
        top: rect.top,
        bottom: rect.bottom,
        overflow: card.scrollWidth - card.clientWidth,
      };
    });
    const conflicts = element.querySelector<HTMLElement>(
      ".data-management-conflicts",
    );
    return {
      documentWidth: document.documentElement.scrollWidth,
      containerOverflow: element.scrollWidth - element.clientWidth,
      containerLeft: container.left,
      containerRight: container.right,
      conflictColumns: conflicts
        ? getComputedStyle(conflicts).gridTemplateColumns.trim().split(/\s+/)
            .length
        : null,
      cards,
    };
  });
  expect(layout.documentWidth).toBeLessThanOrEqual(width);
  expect(layout.containerOverflow).toBeLessThanOrEqual(1);
  expect(layout.cards.length).toBeGreaterThanOrEqual(2);
  if (expectConflictGrid)
    expect(layout.conflictColumns).toBe(width > 800 ? 2 : 1);
  for (const card of layout.cards) {
    expect(card.background).toBe("rgb(255, 255, 255)");
    expect(card.borderRadius).toBe("13px");
    expect(card.left).toBeGreaterThanOrEqual(layout.containerLeft - 1);
    expect(card.right).toBeLessThanOrEqual(layout.containerRight + 1);
    expect(card.overflow).toBeLessThanOrEqual(1);
  }
  for (let index = 1; index < layout.cards.length; index++) {
    expect(layout.cards[index]?.top).toBeGreaterThanOrEqual(
      (layout.cards[index - 1]?.bottom ?? 0) - 1,
    );
  }
}

for (const viewport of viewports) {
  test(`TASK-116 データ管理のカードと同期失敗後の再試行を保持する（${viewport.label}）`, async ({
    page,
  }) => {
    const now = Date.now();
    await page.clock.install({ time: now });
    await page.clock.pauseAt(now + 1000);
    await page.setViewportSize({
      width: viewport.width,
      height: viewport.height,
    });
    const ownerId = `data-management-${viewport.width}`;
    let authority: "ready" | "failed" | "delayed" = "ready";
    let releaseRetry = () => {};
    const retryGate = new Promise<void>((resolve) => {
      releaseRetry = resolve;
    });
    await page.route("**/api/me", async (route) => {
      if (authority === "failed")
        return route.fulfill({ status: 503, json: {} });
      if (authority === "delayed") await retryGate;
      return route.fulfill({ json: { id: ownerId } });
    });

    await page.goto("/");
    await switchWorkspace(page, "データ管理");
    const management = page.locator(".data-management");
    await expect(management).toBeVisible();
    await expect(page.getByText("未同期 0 件", { exact: true })).toBeVisible();
    await expectDataManagementLayout(management, viewport.width, false);

    const draft = management.getByLabel("新規保存する情報のJSON");
    const retained = '{"kind":"observation","draft":"保存前の下書き"}';
    await draft.fill(retained);
    authority = "failed";
    await page.clock.runFor(5000);
    const status = page.getByRole("region", { name: "同期状態", exact: true });
    await expect(status).toContainText("同期失敗");
    await expect(status.locator(".ui-status").first()).toHaveAttribute(
      "data-tone",
      "missing",
    );
    const retry = status.getByRole("button", {
      name: "同期を再試行",
      exact: true,
    });
    await expect(retry).toBeEnabled();
    await expect(draft).toBeHidden();
    await expect(draft).toHaveValue(retained);
    await expectDataManagementLayout(management, viewport.width, false);
    await page.screenshot({
      path: test
        .info()
        .outputPath(`task-116-data-management-${viewport.width}.png`),
      fullPage: true,
    });

    authority = "delayed";
    await retry.click();
    const syncing = status.getByRole("button", {
      name: "同期中…",
      exact: true,
    });
    await expect(syncing).toBeDisabled();
    await expect(syncing).toHaveAttribute("aria-busy", "true");
    await expect(draft).toHaveValue(retained);
    releaseRetry();
    await expect(status).toContainText("同期済み");
    await expect(status.locator(".ui-status").first()).toHaveAttribute(
      "data-tone",
      "success",
    );
    await expect(page.getByText("未同期 0 件", { exact: true })).toBeVisible();
    await expect(draft).toBeVisible();
    await expect(draft).toHaveValue(retained);
    await expectDataManagementLayout(management, viewport.width);
  });
}

test("保存要求の503後、再送可能時刻を過ぎた手動再試行で同期済みにする", async ({
  page,
}) => {
  const now = Date.now();
  await page.clock.install({ time: now });
  await page.clock.pauseAt(now + 1000);
  const ownerId = "data-management-save-retry";
  let saveRequests = 0;
  await mockOwner(page, ownerId);
  await page.route(`**/api/resources/${build.id}`, (route) =>
    route.fulfill({
      json: { resourceId: build.id, revision: build.revision, payload: build },
    }),
  );
  await page.route(`**/api/resources/${build.id}/lease`, (route) =>
    route.fulfill({
      json: { token: "10000000-0000-4000-8000-000000000002" },
    }),
  );
  await page.route("**/api/sync", (route) => {
    saveRequests++;
    if (saveRequests === 1) return route.fulfill({ status: 503, json: {} });
    return route.fulfill({
      json: { resourceId: build.id, revision: build.revision + 1 },
    });
  });

  await page.goto("/");
  await switchWorkspace(page, "データ管理");
  const buildId = page.getByLabel("構築ID", { exact: true });
  await buildId.fill(build.id);
  await page.getByRole("button", { name: "構築を開く", exact: true }).click();
  await page.getByLabel("レベル", { exact: true }).fill("51");
  await page
    .getByRole("button", { name: "端末に保存して同期", exact: true })
    .click();

  const status = page.getByRole("region", { name: "同期状態", exact: true });
  await expect(
    page.getByRole("button", { name: "端末に保存して同期", exact: true }),
  ).toBeHidden();
  await expect(buildId).toBeEnabled();
  await expect(status).toContainText("同期待ち");
  await expect(page.getByText("未同期 1 件", { exact: true })).toBeVisible();
  expect(saveRequests).toBe(1);
  const retry = status.getByRole("button", {
    name: "同期を再試行",
    exact: true,
  });
  await expect(retry).toBeEnabled();

  await page.clock.runFor(1000);
  await retry.click();
  await expect(status).toContainText("同期済み");
  await expect(page.getByText("未同期 0 件", { exact: true })).toBeVisible();
  expect(saveRequests).toBe(2);
});
