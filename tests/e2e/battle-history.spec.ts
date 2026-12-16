import { expect, test } from "@playwright/test";
import { finishBattle, setOpponent } from "../../packages/domain/src/battle";
import { battleResource } from "../fixtures/battle-resource.mjs";

const owner = "poke-ciel-private-trial";
const url = "http://127.0.0.1:45174/";
const payload = finishBattle(
  setOpponent(battleResource(), 5, "ditto", crypto.randomUUID()),
  {
    outcome: "win",
    reason: "",
    tags: ["初戦"],
    memo: "本人メモ",
    finishedAt: "2026-12-06T01:00:00.000Z",
  },
);
const items = [{ resourceId: payload.id, revision: payload.revision, payload }];

test.beforeEach(async ({ page }) => {
  await page.route("**/api/me", (route) =>
    route.fulfill({ json: { id: owner } }),
  );
});

test("本人一覧を開始日時の両端と全条件で検索し詳細・空・入力エラーを区別する", async ({
  page,
}) => {
  let requests = 0;
  await page.route("**/api/resources?kind=battle", (route) => {
    expect(route.request().headers()["x-expected-owner"]).toBe(owner);
    requests++;
    return route.fulfill({ json: { items, nextCursor: null } });
  });
  await page.goto(url);
  await page.getByRole("button", { name: "対戦履歴" }).click();
  const view = page.locator("#workspace-history");
  const search = view.getByText("履歴を検索");
  const summary = view.locator("summary");
  await expect(summary).toContainText(payload.startedAt);
  await view.getByLabel("下限").fill("2026-12-06T09:00:00+09:00");
  await view.getByLabel("上限").fill(payload.startedAt);
  await view.getByLabel("勝敗").selectOption("win");
  await view.getByLabel("構築UUID").fill(payload.partyId.toUpperCase());
  await view.getByLabel("相手の種族ID").fill("ditto");
  await view.getByLabel("ルールID").fill("test");
  await view.getByLabel("タグ").fill("初戦");
  await search.click();
  await summary.click();
  await expect(view.getByText("メモ：本人メモ")).toBeVisible();
  await view.getByLabel("下限").clear();
  await view.getByLabel("上限").clear();
  const mismatches = [
    ["下限", "2026-12-06T00:00:00.001Z"],
    ["上限", "2026-12-05T23:59:59.999Z"],
    ["構築UUID", crypto.randomUUID()],
    ["相手の種族ID", "mew"],
    ["ルールID", "other"],
    ["タグ", "初"],
    ["勝敗", "loss"],
  ] as const;
  for (const [label, value] of mismatches) {
    const input = view.getByLabel(label);
    const change = (text: string) =>
      label === "勝敗" ? input.selectOption(text) : input.fill(text);
    const original = await input.inputValue();
    await change(value);
    await search.click();
    await expect(view.getByText(/終了した対戦はありません/)).toBeVisible();
    await change(original);
  }
  await view.getByLabel("下限").fill(payload.startedAt);
  await view.getByLabel("上限").fill("2026-12-05T23:59:59.999Z");
  await search.click();
  await expect(view.getByRole("alert")).toBeVisible();
  expect(requests).toBe(2 + mismatches.length);
});

for (const action of ["再検索", "履歴離脱", "ログアウト"]) {
  test(`${action}で中止し遅延成功でも本人情報を戻さない`, async ({ page }) => {
    await page.route("**/api/auth/sign-out", (route) =>
      route.fulfill({ json: {} }),
    );
    await page.addInitScript((items) => {
      const request = window.fetch;
      let first = true;
      window.fetch = async (url, init) => {
        if (url !== "/api/resources?kind=battle") return request(url, init);
        if (!first) return Response.json({ items: [], nextCursor: null });
        first = false;
        document.title = "pending";
        init?.signal?.addEventListener("abort", () => {
          document.title = "aborted";
        });
        return new Promise<Response>((resolve) => {
          window.addEventListener("finish", () =>
            resolve(Response.json({ items, nextCursor: null })),
          );
        });
      };
    }, items);
    await page.goto(url);
    const history = page.getByRole("button", { name: "対戦履歴" });
    await history.click();
    await expect(page).toHaveTitle("pending");
    const name =
      action === "履歴離脱"
        ? "環境統計"
        : action === "再検索"
          ? "履歴を検索"
          : action;
    await page.getByRole("button", { name, exact: true }).click();
    await expect(page).toHaveTitle("aborted");
    if (action === "履歴離脱") await history.click();
    const empty = page.getByText(/終了した対戦はありません/);
    if (action !== "ログアウト") await expect(empty).toBeVisible();
    await page.evaluate(() => window.dispatchEvent(new Event("finish")));
    await expect(page.getByText(/本人メモ/)).toHaveCount(0);
    if (action === "ログアウト") await expect(history).toHaveCount(0);
    else await expect(empty).toBeVisible();
  });
}
