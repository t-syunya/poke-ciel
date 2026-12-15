import { expect, test } from "@playwright/test";
import build from "../fixtures/domain/build-v1.json";
import catalog from "../fixtures/m04-catalog.json";

test("新規ボックスを作成しゴミ箱状態を再読込後も保持して復元する", async ({
  page,
}) => {
  let saved: Record<string, unknown> | null = null;
  let revision = 0;
  let deleted = false;
  let connected = true;
  const lease = "10000000-0000-4000-8000-000000000002";
  await page.route("**/api/me", (route) =>
    connected ? route.fulfill({ json: { id: "m04-trash-ui" } }) : route.abort(),
  );
  await page.route("**/api/resources?*", (route) =>
    route.fulfill({
      json: {
        items:
          saved && !deleted
            ? [
                {
                  resourceId: saved.id,
                  revision,
                  payload: { ...saved, revision },
                },
              ]
            : [],
        nextCursor: null,
      },
    }),
  );
  await page.route("**/api/resources", (route) => {
    saved = route.request().postDataJSON();
    return route.fulfill({
      status: 201,
      json: { resourceId: saved?.id, revision: 0 },
    });
  });
  await page.route(/\/api\/resources\/[0-9a-f-]+$/, (route) =>
    route.fulfill({
      status: deleted ? 410 : 200,
      json: {
        resourceId: saved?.id,
        revision,
        payload: { ...saved, revision },
      },
    }),
  );
  await page.route("**/api/resources/*/lease", (route) =>
    route.fulfill({ json: { token: lease } }),
  );
  for (const operation of ["trash", "restore"])
    await page.route(`**/api/resources/*/${operation}`, (route) => {
      const body = route.request().postDataJSON();
      expect(body.baseRevision).toBe(revision);
      expect(body.leaseToken).toBe(lease);
      deleted = operation === "trash";
      revision++;
      return route.fulfill({ json: { resourceId: saved?.id, revision } });
    });
  await page.goto("/");
  await page
    .getByRole("navigation", { name: "機能切り替え" })
    .getByRole("button", { name: "個体・パーティ管理", exact: true })
    .click();
  const view = page.getByRole("region", {
    name: "個体・ボックス・パーティ管理",
    exact: true,
  });
  await view
    .getByRole("combobox", { name: "種類", exact: true })
    .selectOption("box");
  await view.getByRole("button", { name: "新規作成", exact: true }).click();
  await view.getByLabel("名前", { exact: true }).fill("新しい箱");
  await view.getByRole("button", { name: "端末に保存して同期" }).click();
  await expect(view).toContainText("端末に保存しました");
  await view.getByRole("button", { name: "一覧を取得" }).click();
  await view.getByRole("button", { name: "編集", exact: true }).click();
  connected = false;
  await view
    .getByRole("button", {
      name: "保存済みの内容をゴミ箱へ移動（編集中の変更は破棄）",
      exact: true,
    })
    .click();
  await expect(view).toContainText("ゴミ箱への移動を端末に保存しました");
  expect(deleted).toBe(false);
  connected = true;
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect.poll(() => deleted).toBe(true);
  await page
    .getByRole("navigation", { name: "機能切り替え" })
    .getByRole("button", { name: "データ管理", exact: true })
    .click();
  await expect(page.getByText("未同期 0 件", { exact: true })).toBeVisible();
  await page.reload();
  await page
    .getByRole("navigation", { name: "機能切り替え" })
    .getByRole("button", { name: "個体・パーティ管理", exact: true })
    .click();
  await view
    .getByRole("combobox", { name: "種類", exact: true })
    .selectOption("box");
  await view
    .getByRole("button", { name: "端末の保存内容を表示（オフライン可）" })
    .click();
  await expect(view).toContainText("同期状態: trashed");
  await view.locator("details summary").click();
  connected = false;
  await view
    .getByRole("button", { name: "ゴミ箱から復元", exact: true })
    .click();
  await expect(view).toContainText("復元を端末に保存しました");
  expect(deleted).toBe(true);
  connected = true;
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect.poll(() => deleted).toBe(false);
  expect(revision).toBe(2);
  await view.getByRole("button", { name: "一覧を取得" }).click();
  await expect(view).toContainText("新しい箱");
});

test("新規登録をオフラインで端末保存し、再読込・応答消失後も同じ個体だけを登録する", async ({
  page,
}) => {
  const owner = "m04-create-retry-ui";
  let connected = true;
  let saved: Record<string, unknown> | null = null;
  const posts: Record<string, unknown>[] = [];
  await page.route("**/api/me", (route) =>
    connected ? route.fulfill({ json: { id: owner } }) : route.abort(),
  );
  await page.route("**/api/catalog**", (route) =>
    route.fulfill({ status: 503, json: {} }),
  );
  await page.route("**/api/resources", (route) => {
    const input = route.request().postDataJSON();
    posts.push(input);
    if (!saved) {
      saved = input;
      return route.abort();
    }
    return route.fulfill({ status: 409, json: { error: "already_exists" } });
  });
  await page.route(/\/api\/resources\/[0-9a-f-]+$/, (route) =>
    route.fulfill({
      json: { resourceId: saved?.id, revision: 0, payload: saved },
    }),
  );
  await page.goto("/");
  await page
    .getByRole("navigation", { name: "機能切り替え" })
    .getByRole("button", { name: "個体・パーティ管理", exact: true })
    .click();
  const view = page.getByRole("region", {
    name: "個体・ボックス・パーティ管理",
    exact: true,
  });
  await view.getByRole("button", { name: "新規作成", exact: true }).click();
  await view.getByLabel("種族・フォルム", { exact: true }).fill("alpha");
  await view.getByLabel("メモ", { exact: true }).fill("オフラインの新規個体");
  connected = false;
  await view.getByRole("button", { name: "端末に保存して同期" }).click();
  await expect(view).toContainText("端末に保存しました");
  expect(posts).toHaveLength(0);
  await view
    .getByRole("button", { name: "端末の保存内容を表示（オフライン可）" })
    .click();
  await expect(view).toContainText("同期状態: pending");
  connected = true;
  await page.reload();
  await page
    .getByRole("navigation", { name: "機能切り替え" })
    .getByRole("button", { name: "個体・パーティ管理", exact: true })
    .click();
  await expect.poll(() => posts.length, { timeout: 15000 }).toBe(2);
  await page
    .getByRole("navigation", { name: "機能切り替え" })
    .getByRole("button", { name: "データ管理", exact: true })
    .click();
  await expect(page.getByText("未同期 0 件", { exact: true })).toBeVisible();
  await page
    .getByRole("navigation", { name: "機能切り替え" })
    .getByRole("button", { name: "個体・パーティ管理", exact: true })
    .click();
  expect(posts[1]).toEqual(posts[0]);
  expect(saved).toMatchObject({
    kind: "individual",
    revision: 0,
    memo: "オフラインの新規個体",
    build: { speciesId: "alpha", revision: 0 },
  });
  await view
    .getByRole("button", { name: "端末の保存内容を表示（オフライン可）" })
    .click();
  await expect(view).toContainText("同期状態: synced");
  await page.reload();
  await page
    .getByRole("navigation", { name: "機能切り替え" })
    .getByRole("button", { name: "個体・パーティ管理", exact: true })
    .click();
  await view
    .getByRole("button", { name: "端末の保存内容を表示（オフライン可）" })
    .click();
  await expect(view).toContainText("同期状態: synced");
  expect(posts).toHaveLength(2);
});

test("個体の性格を日本語で検索し、不明への変更を保存する", async ({ page }) => {
  const resource = {
    schemaVersion: 1,
    revision: 0,
    id: build.id,
    kind: "individual",
    build: {
      ...build,
      natureId: "futurenature",
      statPoints: { hp: 0, atk: 0, def: 0, spa: 0, spd: 0, spe: 0 },
    },
    memo: "性格編集",
    boxId: null,
  };
  const item = { resourceId: resource.id, revision: 0, payload: resource };
  let sent: Record<string, unknown> | undefined;
  await page.route("**/api/me", (route) =>
    route.fulfill({ json: { id: "m04-nature-ui" } }),
  );
  await page.route("**/api/catalog**", (route) =>
    route.fulfill({ status: 503, json: {} }),
  );
  await page.route("**/api/resources?*", (route) =>
    route.fulfill({ json: { items: [item], nextCursor: null } }),
  );
  await page.route(`**/api/resources/${resource.id}`, (route) =>
    route.fulfill({ json: item }),
  );
  await page.route(`**/api/resources/${resource.id}/lease`, (route) =>
    route.fulfill({
      json: { token: "10000000-0000-4000-8000-000000000002" },
    }),
  );
  await page.route("**/api/sync", (route) => {
    sent = route.request().postDataJSON();
    return route.fulfill({ status: 409, json: { error: "revision_conflict" } });
  });
  await page.goto("/");
  await page
    .getByRole("navigation", { name: "機能切り替え" })
    .getByRole("button", { name: "個体・パーティ管理", exact: true })
    .click();
  const view = page.getByRole("region", {
    name: "個体・ボックス・パーティ管理",
    exact: true,
  });
  await view.getByRole("button", { name: "一覧を取得" }).click();
  await view.getByRole("button", { name: "編集", exact: true }).click();
  const choice = view.getByRole("combobox", { name: "性格", exact: true });
  await expect(choice).toHaveValue("futurenature");
  await view.getByLabel("性格を検索", { exact: true }).fill("ｲｼﾞｯﾊﾟﾘ");
  await choice.selectOption("adamant");
  await view.getByLabel("性格を検索", { exact: true }).fill("該当なし");
  await expect(choice).toHaveValue("adamant");
  await choice.selectOption("");
  await view.getByRole("button", { name: "端末に保存して同期" }).click();
  await expect(view).toContainText("端末に保存しました");
  await expect
    .poll(() => sent)
    .toMatchObject({
      resourceId: resource.id,
      payload: { ...resource, build: { ...resource.build, natureId: null } },
    });
  expect(resource.build.natureId).toBe("futurenature");
});

test("パーティの合法性と開始時コピーを確認し、編集・参照失敗では古いコピーを隠す", async ({
  page,
}) => {
  const individual = {
    schemaVersion: 1,
    revision: 0,
    id: build.id,
    kind: "individual",
    build: {
      ...build,
      speciesId: "alpha",
      abilityId: "pressure",
      natureId: "hardy",
      moves: ["tackle"],
      statPoints: { hp: 0, atk: 0, def: 0, spa: 0, spd: 0, spe: 0 },
    },
    boxId: null,
    memo: "原本",
  };
  const party = {
    schemaVersion: 1,
    revision: 0,
    kind: "party",
    name: "構築",
    id: "10000000-0000-4000-8000-000000000003",
    dataVersion: catalog.dataVersion,
    rulesetId: "synthetic",
    engineVersion: "m02-v2",
    slots: [individual.id, null, null, null, null, null],
  };
  await page.route("**/api/me", (route) =>
    route.fulfill({ json: { id: "m04-review-ui" } }),
  );
  await page.route("**/api/catalog**", (route) =>
    route.fulfill({ json: catalog }),
  );
  await page.route("**/api/resources?*", (route) =>
    route.fulfill({
      json: {
        items: [{ resourceId: party.id, revision: 0, payload: party }],
        nextCursor: null,
      },
    }),
  );
  await page.route(`**/api/resources/${party.id}`, (route) =>
    route.fulfill({
      json: { resourceId: party.id, revision: 0, payload: party },
    }),
  );
  await page.route(`**/api/resources/${individual.id}`, (route) =>
    route.fulfill({
      json: { resourceId: individual.id, revision: 0, payload: individual },
    }),
  );
  await page.goto("/");
  await page
    .getByRole("navigation", { name: "機能切り替え" })
    .getByRole("button", { name: "個体・パーティ管理", exact: true })
    .click();
  const view = page.getByRole("region", {
    name: "個体・ボックス・パーティ管理",
    exact: true,
  });
  await view
    .getByRole("combobox", { name: "種類", exact: true })
    .selectOption("party");
  await view.getByRole("button", { name: "一覧を取得" }).click();
  await view.getByRole("button", { name: "編集", exact: true }).click();
  await expect(view.getByLabel("ルールを検索", { exact: true })).toBeVisible();
  await view
    .getByLabel("ルールを検索", { exact: true })
    .fill("存在しないルール");
  await expect(
    view.getByRole("combobox", { name: "ルール", exact: true }),
  ).toHaveValue("synthetic");
  await expect(view).toContainText("検索結果はありません");
  const review = view.getByRole("region", { name: "保存前の合法性検査" });
  const verify = review.getByRole("button", {
    name: "合法性を検査して開始時コピーを作る",
  });
  await verify.click();
  await expect(review.locator("pre")).toContainText(catalog.dataVersion);
  await view
    .getByLabel("枠2 個体ID（空欄で空枠）", { exact: true })
    .fill(individual.id);
  await expect(review.locator("pre")).toHaveCount(0);
  await verify.click();
  await expect(review).toContainText("Duplicate individual");
  await expect(review.locator("pre")).toHaveCount(0);
  await view.getByLabel("枠2 個体ID（空欄で空枠）", { exact: true }).fill("");
  let copied: typeof individual | null = null;
  await page.route("**/api/resources", (route) => {
    copied = route.request().postDataJSON();
    return route.fulfill({
      status: 201,
      json: { resourceId: copied?.id, revision: 0 },
    });
  });
  await expect(
    view.getByRole("button", { name: "枠2の個体を複製して差し替える" }),
  ).toBeDisabled();
  await view
    .getByRole("button", { name: "枠1の個体を複製して差し替える" })
    .click();
  await expect(view).toContainText("複製した個体を端末に保存しました");
  const copiedId = await view
    .getByLabel("枠1 個体ID（空欄で空枠）", { exact: true })
    .inputValue();
  expect(copiedId).not.toBe(individual.id);
  await expect
    .poll(() => copied)
    .toMatchObject({
      ...individual,
      id: copiedId,
      build: { ...individual.build, id: copiedId },
    });
  expect(party.slots[0]).toBe(individual.id);
  await view
    .getByLabel("枠1 個体ID（空欄で空枠）", { exact: true })
    .fill(individual.id);
  await page.route(`**/api/resources/${individual.id}`, (route) =>
    route.fulfill({ status: 404, json: {} }),
  );
  await verify.click();
  await expect(review).toContainText("検査できません");
  await expect(review.locator("pre")).toHaveCount(0);
  await expect(view.getByLabel("名前", { exact: true })).toHaveValue("構築");
});

test("保存済みボックスの編集を端末保存し、リース競合の比較・再送・ログアウトを扱う", async ({
  page,
}) => {
  const resource = {
    kind: "box",
    schemaVersion: 1,
    revision: 0,
    id: "10000000-0000-4000-8000-000000000001",
    name: "試験ボックス",
  };
  const item = { resourceId: resource.id, revision: 0, payload: resource };
  let leaseAvailable = false;
  let sent: Record<string, unknown> | undefined;
  await page.route("**/api/me", (route) =>
    route.fulfill({ json: { id: "m04-collection-ui" } }),
  );
  await page.route("**/api/catalog", (route) =>
    route.fulfill({ status: 503, json: {} }),
  );
  await page.route("**/api/resources?*", (route) => {
    const url = new URL(route.request().url());
    expect(url.searchParams.get("kind")).toBe("box");
    return route.fulfill({
      json: url.searchParams.has("cursor")
        ? { items: [], nextCursor: null }
        : { items: [item], nextCursor: "next+/=" },
    });
  });
  await page.route(`**/api/resources/${resource.id}`, (route) =>
    route.fulfill({ json: item }),
  );
  await page.route(`**/api/resources/${resource.id}/lease`, (route) =>
    leaseAvailable
      ? route.fulfill({
          json: { token: "10000000-0000-4000-8000-000000000002" },
        })
      : route.fulfill({ status: 409, json: { error: "lease_conflict" } }),
  );
  await page.route("**/api/sync", (route) => {
    sent = route.request().postDataJSON();
    return route.fulfill({ status: 409, json: { error: "revision_conflict" } });
  });
  await page.goto("/");
  await page
    .getByRole("navigation", { name: "機能切り替え" })
    .getByRole("button", { name: "個体・パーティ管理", exact: true })
    .click();
  const view = page.getByRole("region", {
    name: "個体・ボックス・パーティ管理",
    exact: true,
  });
  await expect(view).toBeVisible();
  await view
    .getByRole("combobox", { name: "種類", exact: true })
    .selectOption("box");
  await view.getByRole("button", { name: "一覧を取得" }).click();
  await expect(view).toContainText("試験ボックス");
  await view.getByRole("button", { name: "次のページ" }).click();
  await expect(view.getByRole("button", { name: "次のページ" })).toHaveCount(0);
  await view.getByRole("button", { name: "一覧を取得" }).click();
  await view.getByRole("button", { name: "編集", exact: true }).click();
  await view.getByLabel("名前", { exact: true }).fill("編集を保持");
  await view.getByRole("button", { name: "端末に保存して同期" }).click();
  await expect(view).toContainText("端末に保存しました");
  await page
    .getByRole("navigation", { name: "機能切り替え" })
    .getByRole("button", { name: "データ管理", exact: true })
    .click();
  await expect(page.getByText(/競合 1 件/)).toBeVisible();
  expect(sent).toBeUndefined();
  leaseAvailable = true;
  await page.getByRole("button", { name: "最新版と比較", exact: true }).click();
  await page
    .getByRole("button", {
      name: "修正した内容を比較した版へ再送",
      exact: true,
    })
    .click();
  await expect
    .poll(() => sent)
    .toMatchObject({
      resourceId: resource.id,
      baseRevision: 0,
      payload: { ...resource, name: "編集を保持" },
    });
  await expect(page.getByText(/競合 1 件/)).toBeVisible();
  await page
    .getByRole("navigation", { name: "機能切り替え" })
    .getByRole("button", { name: "個体・パーティ管理", exact: true })
    .click();
  await page.context().setOffline(true);
  await view
    .getByRole("button", { name: "端末の保存内容を表示（オフライン可）" })
    .click();
  const local = view.locator("details");
  await expect(local).toContainText("同期状態: conflict");
  await local.locator("summary").click();
  await expect(local.getByLabel("名前", { exact: true })).toHaveValue(
    "編集を保持",
  );
  await expect(local.getByLabel("名前", { exact: true })).toBeDisabled();
  await page.context().setOffline(false);
  await page.route("**/api/auth/sign-out", (route) =>
    route.fulfill({ json: {} }),
  );
  await page.getByRole("button", { name: "ログアウト", exact: true }).click();
  await expect(view).toHaveCount(0);
});

test("同期済みボックスをオフライン編集して再読込し、保存したトークンと同じ要求で再送する", async ({
  page,
}) => {
  let saved: Record<string, unknown> | null = null;
  let acknowledge = false;
  let connected = true;
  const sends: string[] = [];
  const token = "10000000-0000-4000-8000-000000000002";
  await page.route("**/api/me", (route) =>
    connected
      ? route.fulfill({ json: { id: "m04-offline-edit-ui" } })
      : route.abort(),
  );
  await page.route("**/api/resources", (route) => {
    saved = route.request().postDataJSON();
    return route.fulfill({
      status: 201,
      json: { resourceId: saved?.id, revision: 0 },
    });
  });
  await page.route("**/api/resources/*/lease", (route) =>
    route.fulfill({ json: { token } }),
  );
  await page.route("**/api/sync", (route) => {
    sends.push(route.request().postData() ?? "");
    const request = route.request().postDataJSON();
    expect(request.leaseToken).toBe(token);
    expect(request.schemaVersion).toBe(1);
    expect(request.payload.name).toBe("オフラインで変更");
    return acknowledge
      ? route.fulfill({ json: { resourceId: saved?.id, revision: 1 } })
      : route.abort();
  });
  await page.goto("/");
  await page
    .getByRole("navigation", { name: "機能切り替え" })
    .getByRole("button", { name: "個体・パーティ管理", exact: true })
    .click();
  const view = page.getByRole("region", {
    name: "個体・ボックス・パーティ管理",
    exact: true,
  });
  await view
    .getByRole("combobox", { name: "種類", exact: true })
    .selectOption("box");
  await view.getByRole("button", { name: "新規作成", exact: true }).click();
  await view.getByRole("button", { name: "端末に保存して同期" }).click();
  await view
    .getByRole("button", { name: "端末の保存内容を表示（オフライン可）" })
    .click();
  await expect(view).toContainText("同期状態: synced");
  await view.locator("details summary").click();
  connected = false;
  await page.context().setOffline(true);
  await view
    .getByRole("button", { name: "端末の保存版を編集（オフライン可）" })
    .click();
  await view
    .getByRole("textbox", { name: "名前", exact: true })
    .and(view.locator("input:enabled"))
    .fill("オフラインで変更");
  await view.getByRole("button", { name: "端末に保存して同期" }).click();
  await expect(view).toContainText("端末に保存しました");
  expect(sends).toHaveLength(0);
  connected = true;
  await page.context().setOffline(false);
  await page.reload();
  await page
    .getByRole("navigation", { name: "機能切り替え" })
    .getByRole("button", { name: "個体・パーティ管理", exact: true })
    .click();
  await expect.poll(() => sends.length, { timeout: 15000 }).toBeGreaterThan(0);
  // Restart once the capability has been persisted and the reply was lost.
  await page.reload();
  await page
    .getByRole("navigation", { name: "機能切り替え" })
    .getByRole("button", { name: "個体・パーティ管理", exact: true })
    .click();
  acknowledge = true;
  await page
    .getByRole("navigation", { name: "機能切り替え" })
    .getByRole("button", { name: "データ管理", exact: true })
    .click();
  await expect(page.getByText("未同期 0 件", { exact: true })).toBeVisible({
    timeout: 20000,
  });
  expect(sends.length).toBeGreaterThan(1);
  expect(new Set(sends).size).toBe(1);
});
