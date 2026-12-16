import { expect, test } from "@playwright/test";

test("履歴離脱で中止し遅延完了後の再訪で再取得する", async ({ page }) => {
  await page.route("**/api/me", (route) =>
    route.fulfill({ json: { id: "poke-ciel-private-trial" } }),
  );
  await page.addInitScript(() => {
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
        window.addEventListener("finish", () => resolve(Response.error()));
      });
    };
  });
  await page.goto("http://127.0.0.1:45174/");
  const history = page.getByRole("button", { name: "対戦履歴" });
  await history.click();
  await expect(page).toHaveTitle("pending");
  await page.getByRole("button", { name: "環境統計" }).click();
  await expect(page).toHaveTitle("aborted");
  await page.evaluate(() => window.dispatchEvent(new Event("finish")));
  await history.click();
  await expect(page.getByText(/終了した対戦はありません/)).toBeVisible();
});
