import type { Page } from "@playwright/test";

export async function mockOwner(page: Page, id: string) {
  await page.route("**/api/me", (route) => route.fulfill({ json: { id } }));
}

export async function switchWorkspace(page: Page, name: string) {
  await page
    .getByRole("navigation", { name: "機能切り替え" })
    .getByRole("button", { name, exact: true })
    .click();
}
