import { expect, type Page, test } from "@playwright/test";

const imageRoot =
  "https://raw.githubusercontent.com/PokeAPI/sprites/d7b009d97244ac1454f6ef44ed808ad5b9f8edab/sprites/pokemon";
const imagePattern = new RegExp(
  `^${imageRoot.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/(?:versions/generation-ix/champions/icons|other/official-artwork)/[0-9]+[.]png$`,
);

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

test("部品一覧に本体ボタン・WorkspaceNavigation・PokemonFrameの例を表示する", async ({
  page,
}) => {
  await mockPokemonImages(page);
  await page.goto(new URL("/components.html", process.env.PC_DEV_URL).href);

  const catalog = page.getByRole("region", { name: "部品名・状態" });
  await expect(catalog).toBeVisible();
  const entries = catalog.getByRole("region");
  await expect(entries).toHaveCount(3);
  await expect(entries.locator("h3")).toHaveText([
    "button",
    "WorkspaceNavigation",
    "PokemonFrame",
  ]);

  const buttonEntry = entries.nth(0);
  await expect(buttonEntry.getByRole("heading", { level: 4 })).toHaveText([
    "通常",
    "無効",
  ]);
  const buttons = buttonEntry.getByRole("button", {
    name: "保存する",
    exact: true,
  });
  await expect(buttons).toHaveCount(2);
  await expect(buttons.nth(0)).toBeEnabled();
  await expect(buttons.nth(0)).toHaveAttribute("type", "button");
  await expect(buttons.nth(1)).toBeDisabled();
  await expect(buttons.nth(1)).toHaveAttribute("type", "button");

  const workspaceEntry = entries.nth(1);
  await expect(workspaceEntry.getByRole("heading", { level: 4 })).toHaveText(
    "通常",
  );
  const navigation = workspaceEntry.getByRole("navigation", {
    name: "機能切り替え",
  });
  await expect(navigation).toBeVisible();
  await expect(navigation.getByRole("button")).toHaveText([
    "対戦ワークスペース",
    "対戦履歴",
    "個体・パーティ管理",
    "自由計算",
    "環境統計",
    "データ管理",
  ]);
  await expect(navigation.locator('[aria-current="page"]')).toHaveText(
    "対戦ワークスペース",
  );
});

test("PokemonFrameの6状態・HPゲージ・名前代替・本体スタイルを表示する", async ({
  page,
}) => {
  await mockPokemonImages(page);
  await page.goto(new URL("/components.html", process.env.PC_DEV_URL).href);

  const entry = page
    .getByRole("region", { name: "部品名・状態" })
    .getByRole("region", { name: "PokemonFrame" });
  await expect(entry).toBeVisible();
  const states = entry.locator(".component-catalog-state");
  await expect(states.locator("h4")).toHaveText([
    "満タン",
    "残り1",
    "瀕死",
    "HP不明",
    "長い名前",
    "画像欠損",
  ]);
  const frame = (index: number) => states.nth(index).locator(".pokemon-frame");
  for (const [index, label, value] of [
    [0, "HP: 200 / 200", "200"],
    [1, "HP: 1 / 200", "1"],
    [2, "HP: 0 / 200", "0"],
  ] as const) {
    await expect(frame(index)).toContainText(label);
    expect(
      await frame(index)
        .locator("progress")
        .evaluate((node: HTMLProgressElement) => ({
          value: node.value,
          max: node.max,
        })),
    ).toEqual({ value: Number(value), max: 200 });
  }
  const unknown = frame(3);
  await expect(unknown).toContainText("HP: 不明");
  await expect(unknown).toContainText("HPゲージ未確認");
  await expect(unknown.locator("progress")).toHaveCount(0);
  await expect(frame(2)).not.toContainText("HP: 不明");

  const longNameFrame = frame(4);
  await expect(longNameFrame).toContainText(
    "とても長い名前のポケモンでカードの折り返しを確認するための見本",
  );
  const longNameLayout = await longNameFrame.evaluate((element) => {
    const preview = element.closest(".component-catalog-preview");
    const frameStyle = getComputedStyle(element);
    return {
      display: frameStyle.display,
      flexWrap: frameStyle.flexWrap,
      fits:
        element.scrollWidth <= element.clientWidth + 1 &&
        (preview?.scrollWidth ?? 0) <= (preview?.clientWidth ?? 0) + 1,
    };
  });
  expect(longNameLayout).toMatchObject({
    display: "flex",
    flexWrap: "wrap",
    fits: true,
  });

  const missing = frame(5);
  await expect(missing).toContainText("ガブリアス");
  await expect(missing).toContainText("◇");
  await expect(missing).toContainText("画像を表示できません");
  await expect(missing.locator("img")).toHaveCount(0);
  const placeholder = missing.locator(".pokemon-placeholder");
  await expect(placeholder).toBeVisible();
  expect(
    await placeholder.evaluate((node) => {
      const rect = node.getBoundingClientRect();
      const style = getComputedStyle(node);
      return [
        Math.round(rect.width),
        Math.round(rect.height),
        style.display,
        style.borderStyle,
      ];
    }),
  ).toEqual([64, 64, "grid", "dashed"]);

  const sources = await entry
    .locator("img")
    .evaluateAll((images) =>
      images.map((image) => image.getAttribute("src") ?? ""),
    );
  expect(sources).toHaveLength(5);
  expect(sources.filter((src) => !imagePattern.test(src))).toEqual([]);
  await expect(states.nth(0).locator(".pokemon-image")).toBeVisible();
  await expect(states.nth(1).locator(".pokemon-image")).toBeVisible();
  await expect(states.nth(2).locator(".pokemon-image")).toBeVisible();
  await expect(states.nth(3).locator(".pokemon-image")).toBeVisible();
  await expect(states.nth(4).locator(".pokemon-image")).toBeVisible();
});
