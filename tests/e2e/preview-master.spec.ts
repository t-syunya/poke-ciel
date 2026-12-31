import { createHash } from "node:crypto";
import { expect, test } from "@playwright/test";
import { encode } from "../../packages/master/src/catalog.mjs";
import master from "../../preview/master.json";
import { mockOwner, switchWorkspace } from "./helpers/workspace";

test("本人試用のマスターでガブリアスを検索し、通常のフォームを選択できる", async ({
  page,
}) => {
  await mockOwner(page, "poke-ciel-private-trial");
  await page.route("**/api/catalog", (route) =>
    route.fulfill({
      json: {
        schemaVersion: 1,
        dataVersion: master.dataVersion,
        sha256: createHash("sha256").update(encode(master)).digest("hex"),
        master,
      },
    }),
  );
  await page.goto("/");
  await switchWorkspace(page, "個体・パーティ管理");
  const view = page.getByRole("region", {
    name: "個体・ボックス・パーティ管理",
  });
  await view.getByRole("button", { name: "新規作成" }).click();
  await view
    .getByLabel("種族・フォルムを検索", { exact: true })
    .fill("ガブリアス");
  const list = view.getByRole("listbox", { name: "種族・フォルムの候補" });
  await expect(
    list.getByRole("option", { name: "メガガブリアス", exact: true }),
  ).toBeVisible();
  await list.getByRole("option", { name: "ガブリアス", exact: true }).click();
  const dialog = view.getByRole("dialog", { name: "個体の詳細入力" });
  await expect(
    dialog.getByRole("combobox", { name: "種族・フォルム", exact: true }),
  ).toHaveValue("garchomp");
});
