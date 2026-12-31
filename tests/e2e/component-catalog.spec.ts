import { expect, type Locator, type Page, test } from "@playwright/test";

const imageRoot =
  "https://raw.githubusercontent.com/PokeAPI/sprites/d7b009d97244ac1454f6ef44ed808ad5b9f8edab/sprites/pokemon";
const imagePattern = new RegExp(
  `^${imageRoot.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/(?:versions/generation-ix/champions/icons|other/official-artwork)/[0-9]+[.]png$`,
);
const exampleNames = [
  "button",
  "WorkspaceNavigation",
  "PokemonFrame",
  "PartySelection",
  "BattlefieldPreview",
  "BattleDamageDisplay",
  "BattleStateFields",
  "BattleWorkspace",
  "OpponentInference",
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

test(`部品一覧に${exampleNames.length}例を契約順に表示する`, async ({
  page,
}) => {
  await mockPokemonImages(page);
  await page.goto(new URL("/components.html", process.env.PC_DEV_URL).href);

  const catalog = page.getByRole("region", { name: "部品名・状態" });
  await expect(catalog).toBeVisible();
  const entries = catalog.locator(":scope > .component-catalog-entry");
  await expect(entries).toHaveCount(exampleNames.length);
  await expect(entries.locator(":scope > h3")).toHaveText([...exampleNames]);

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

function catalogEntry(page: Page, name: string) {
  return page.getByRole("region", { name, exact: true });
}

function catalogState(entry: ReturnType<typeof catalogEntry>, name: string) {
  return entry
    .getByRole("heading", { level: 4, name, exact: true })
    .locator("..");
}

async function waitForCatalogBattleWorkspaces(page: Page) {
  const entry = catalogEntry(page, "BattleWorkspace");
  const readonly = catalogState(entry, "読み取り専用").getByRole("region", {
    name: "対戦ワークスペース",
    exact: true,
  });
  await expect(readonly).toBeVisible();
  await expect(readonly).toContainText(
    "この対戦は保存・同期しない初期表示です。手動操作はできません。",
  );
  await expect(
    readonly.getByLabel("最大HP", { exact: true }).first(),
  ).toBeDisabled();
  await expect(readonly).toContainText("この表示例では計算を実行しません。");

  const editable = catalogState(entry, "メモリ内保存").getByRole("region", {
    name: "対戦ワークスペース",
    exact: true,
  });
  await expect(editable).toBeVisible();
  await expect(editable).toContainText(
    "手動編集をメモリ内のデモ記録へ保存します。デモ終了時に破棄されます。",
  );
  await expect(
    editable.getByLabel("最大HP", { exact: true }).first(),
  ).toBeEnabled();
  await expect(editable).toContainText("この表示例では計算を実行しません。");
  return { readonly, editable };
}

async function reopenCatalogBattle(editable: Locator, id: string) {
  const input = editable.getByLabel("保存対戦ID", { exact: true });
  if (!(await input.isVisible())) {
    await editable
      .getByText("保存対戦IDを確認・入力する", { exact: true })
      .click();
  }
  await input.fill(id);
  await editable.getByRole("button", { name: "開く", exact: true }).click();
  await expect(editable).toContainText(
    "保存内容をメモリ内のデモ記録から復元しました。デモ終了時に破棄されます。",
  );
}

async function saveCatalogBattle(editable: Locator) {
  await editable.getByLabel("最大HP", { exact: true }).first().fill("156");
  await editable
    .getByRole("heading", {
      name: "対戦ワークスペース",
      exact: true,
    })
    .click();
  await expect(editable).toContainText(
    "メモリ内のデモ記録に保存しました。デモ終了時に破棄されます。",
  );
}

test("BattleWorkspaceは合成初期状態を表示し、状態に応じて編集を制御する", async ({
  page,
}) => {
  await mockPokemonImages(page);
  await page.goto(new URL("/components.html", process.env.PC_DEV_URL).href);

  const { readonly, editable } = await waitForCatalogBattleWorkspaces(page);
  const readonlyWorkspace = readonly;
  await expect(readonlyWorkspace).toContainText("ガブリアス");
  await expect(readonlyWorkspace).toContainText("ウォッシュロトム");

  const editableWorkspace = editable;
  await saveCatalogBattle(editableWorkspace);
});

test("PartySelectionの選出・解除・選出順を各状態内だけで更新し通知する", async ({
  page,
}) => {
  await mockPokemonImages(page);
  await page.goto(new URL("/components.html", process.env.PC_DEV_URL).href);

  const entry = catalogEntry(page, "PartySelection");
  await expect(entry).toBeVisible();
  const empty = catalogState(entry, "空");
  const partial = catalogState(entry, "選出途中");
  const complete = catalogState(entry, "3体選出");
  const field = catalogState(
    catalogEntry(page, "BattlefieldPreview"),
    "交代後",
  );

  const summary = (state: ReturnType<typeof catalogState>) =>
    state.locator(".battle-selection-summary");
  await expect(summary(empty)).toHaveText("先発: 未指定 / 選出順: 未指定");
  await expect(summary(empty)).toHaveCSS("border-left-width", "3px");
  await expect(summary(empty)).toHaveCSS("border-left-style", "solid");
  await expect(summary(empty)).toHaveCSS(
    "border-left-color",
    "rgb(87, 80, 199)",
  );
  await expect(summary(empty)).toHaveCSS(
    "background-color",
    "rgb(238, 241, 250)",
  );
  await expect(empty.locator(".pokemon-frame")).toHaveCount(6);
  await expect(empty.getByRole("button", { name: /を選出する$/ })).toHaveCount(
    6,
  );
  const partialBefore = await summary(partial).textContent();
  const completeBefore = await summary(complete).textContent();
  const fieldBefore = await field.locator(".battle-side").allTextContents();

  const select = empty.getByRole("button", { name: /を選出する$/ }).first();
  const selectedName = (await select.getAttribute("aria-label"))?.replace(
    /を選出する$/,
    "",
  );
  if (!selectedName) throw new Error("Missing selected name");
  await select.click();
  await expect(summary(empty)).toHaveText(
    `先発: ${selectedName} / 選出順: 1. ${selectedName}`,
  );
  await expect(
    empty.getByRole("button", {
      name: `${selectedName}の選出を解除`,
      exact: true,
    }),
  ).toHaveAttribute("aria-pressed", "true");
  await expect(empty.locator("output")).toContainText(selectedName);
  await expect(empty.locator("output")).toContainText("1");
  await expect(summary(partial)).toHaveText(partialBefore ?? "");
  await expect(summary(complete)).toHaveText(completeBefore ?? "");
  await expect(field.locator(".battle-side")).toHaveText(fieldBefore ?? []);

  await empty
    .getByRole("button", {
      name: `${selectedName}の選出を解除`,
      exact: true,
    })
    .click();
  await expect(summary(empty)).toHaveText("先発: 未指定 / 選出順: 未指定");
  await expect(empty.locator("output")).toContainText(selectedName);
  await expect(empty.locator("output")).toContainText("解除");

  const partialSelected = partial
    .locator('button[aria-pressed="true"]')
    .first();
  const releasedName = (
    await partialSelected.getAttribute("aria-label")
  )?.replace(/の選出を解除$/, "");
  if (!releasedName) throw new Error("Missing released name");
  await partialSelected.click();
  await expect(partial.locator('button[aria-pressed="true"]')).toHaveCount(1);
  await expect(partial.locator("output")).toContainText(releasedName);
  await expect(partial.locator("output")).toContainText("解除");
  await expect(summary(empty)).toHaveText("先発: 未指定 / 選出順: 未指定");

  const disabled = complete.getByRole("button", { name: /を選出する$/ });
  await expect(disabled).toHaveCount(3);
  for (let index = 0; index < 3; index += 1) {
    await expect(disabled.nth(index)).toBeDisabled();
  }
  const middle = complete.locator('button[aria-pressed="true"]').nth(1);
  const middleName = (await middle.getAttribute("aria-label"))?.replace(
    /の選出を解除$/,
    "",
  );
  if (!middleName) throw new Error("Missing middle name");
  await middle.click();
  await expect(summary(complete)).toHaveText(
    /先発: .+ \/ 選出順: 1\. .+、3\. .+/,
  );
  await expect(complete.locator("output")).toContainText(middleName);
  await expect(complete.locator("output")).toContainText("解除");
  await expect(summary(partial)).not.toHaveText(partialBefore ?? "");

  const next = complete.getByRole("button", { name: /を選出する$/ }).first();
  await expect(next).toBeEnabled();
  const nextName = (await next.getAttribute("aria-label"))?.replace(
    /を選出する$/,
    "",
  );
  if (!nextName) throw new Error("Missing next name");
  await next.click();
  await expect(summary(complete)).toContainText(`2. ${nextName}`);
  await expect(summary(complete)).toContainText("3. ");
  await expect(complete.locator("output")).toContainText(nextName);
  await expect(complete.locator("output")).toContainText("2");
});

test("BattlefieldPreviewの交代後を自分・相手の対面と固定画像で表示する", async ({
  page,
}) => {
  await mockPokemonImages(page);
  await page.goto(new URL("/components.html", process.env.PC_DEV_URL).href);

  const entry = catalogEntry(page, "BattlefieldPreview");
  await expect(entry).toBeVisible();
  const state = catalogState(entry, "交代後");
  const field = state.getByRole("region", { name: "実際の場" });
  await expect(field).toBeVisible();
  await expect(field.locator(".battle-side-own h4")).toHaveText("自分の場");
  await expect(field.locator(".battle-side-opponent h4")).toHaveText(
    "相手の場",
  );
  await expect(field.locator(".pokemon-frame")).toHaveCount(2);
  await expect(field.locator(".battle-side-own .pokemon-frame")).toContainText(
    "ガブリアス",
  );
  await expect(
    field.locator(".battle-side-opponent .pokemon-frame"),
  ).toContainText("ゴリランダー");
  await expect(state).not.toContainText("未知のポケモン");
  const sources = await field
    .locator("img")
    .evaluateAll((images) =>
      images.map((image) => image.getAttribute("src") ?? ""),
    );
  expect(sources).toHaveLength(2);
  expect(sources.every((src) => src.includes("/other/official-artwork/"))).toBe(
    true,
  );
  expect(sources.filter((src) => !imagePattern.test(src))).toEqual([]);
});

test("BattleDamageDisplayの5状態・ダメージ範囲・警告を表示する", async ({
  page,
}) => {
  await mockPokemonImages(page);
  await page.goto(new URL("/components.html", process.env.PC_DEV_URL).href);

  const entry = catalogEntry(page, "BattleDamageDisplay");
  await expect(entry).toBeVisible();
  const states = entry.locator(".component-catalog-state");
  await expect(states.locator(":scope > h4")).toHaveText([
    "通常範囲",
    "計算中",
    "未対応",
    "失敗",
    "未検証警告",
  ]);

  const title = "表示例: 実際の状態で計算";
  const expectRows = async (
    stateName: string,
    ownDamage: string,
    opponentDamage: string,
  ) => {
    const display = catalogState(entry, stateName).getByRole("region", {
      name: title,
      exact: true,
    });
    await expect(display).toBeVisible();
    const rows = display.locator("tbody tr");
    await expect(rows).toHaveCount(2);
    await expect(rows.nth(0).locator("td")).toHaveText([
      "与ダメージ",
      "10まんボルト",
      "通常",
      ownDamage,
    ]);
    await expect(rows.nth(1).locator("td")).toHaveText([
      "被ダメージ",
      "フレアドライブ",
      "急所",
      opponentDamage,
    ]);
    return display;
  };

  const normal = await expectRows("通常範囲", "185–211", "42–56");
  await expect(normal.getByRole("alert")).toHaveCount(0);

  const calculating = await expectRows("計算中", "—", "—");
  await expect(calculating).toContainText("計算中");
  await expect(calculating).not.toContainText("185–211");
  await expect(calculating).not.toContainText("42–56");

  const unsupported = await expectRows(
    "未対応",
    "未対応・候補を除外しません",
    "未対応・候補を除外しません",
  );
  await expect(
    unsupported.getByText("未対応・候補を除外しません", { exact: true }),
  ).toHaveCount(2);
  await expect(unsupported.getByRole("alert")).toHaveCount(0);

  const failed = await expectRows("失敗", "—", "—");
  await expect(failed.getByRole("alert")).toContainText(
    "計算できませんでした。",
  );
  await expect(failed).not.toContainText("185–211");
  await expect(failed).not.toContainText("42–56");

  const warning = await expectRows("未検証警告", "170–196", "36–48");
  await expect(warning.getByRole("alert")).toHaveText(
    "未検証の条件を含みます。計算結果は参考値です。",
  );
  await expect(warning).not.toContainText("185–211");
  await expect(warning).not.toContainText("42–56");
});

test("BattleStateFieldsの仮想条件編集を実際の状態・未観測・別の例へ伝播させない", async ({
  page,
}) => {
  await mockPokemonImages(page);
  await page.goto(new URL("/components.html", process.env.PC_DEV_URL).href);

  const entry = catalogEntry(page, "BattleStateFields");
  const actual = catalogState(entry, "実際の状態");
  const virtual = catalogState(entry, "仮想条件");
  const unknown = catalogState(entry, "未観測");
  const preview = catalogState(
    catalogEntry(page, "BattlefieldPreview"),
    "交代後",
  );
  const knownInfo = catalogState(
    catalogEntry(page, "OpponentInference"),
    "判明情報",
  );
  const stateSnapshot = (state: Locator) =>
    state.evaluate((element) => ({
      text: element.textContent,
      controls: Array.from(
        element.querySelectorAll("input, select"),
        (control) =>
          control instanceof HTMLInputElement
            ? { type: control.type, value: control.value }
            : {
                value: (control as HTMLSelectElement).value,
                text:
                  (control as HTMLSelectElement).selectedOptions[0]
                    ?.textContent ?? "",
              },
      ),
    }));
  const previewSnapshot = (field: Locator) =>
    field.evaluate((element) => ({
      text: element.textContent,
      progress: Array.from(
        element.querySelectorAll("progress"),
        (progress) => ({
          label: progress.getAttribute("aria-label"),
          value: progress.value,
          max: progress.max,
        }),
      ),
      images: Array.from(element.querySelectorAll("img"), (image) =>
        image.getAttribute("src"),
      ),
    }));
  const expectUnknownState = async (state: Locator) => {
    const weather = state.getByLabel("天候");
    await expect(weather).toHaveValue("");
    await expect(weather.locator("option:checked")).toHaveText("不明");
    for (const [side, labels] of [
      ["自分の壁", ["リフレクター", "ひかりのかべ", "オーロラベール"]],
      ["相手の壁", ["リフレクター", "ひかりのかべ", "オーロラベール"]],
    ] as const) {
      const fieldset = state.getByRole("group", { name: side, exact: true });
      for (const label of labels) {
        const screen = fieldset.getByLabel(label);
        await expect(screen).toHaveValue("unknown");
        await expect(screen.locator("option:checked")).toHaveText("不明");
      }
    }
    for (const label of ["最大HP", "正確HP", "割合HP（%）"]) {
      const inputs = state.getByLabel(label, { exact: true });
      const count = await inputs.count();
      expect(count).toBeGreaterThan(0);
      for (let index = 0; index < count; index += 1) {
        await expect(inputs.nth(index)).toHaveValue("");
      }
    }
    await expect(state.locator('input[type="range"]')).toHaveCount(0);
  };
  const actualBefore = await stateSnapshot(actual);
  const unknownBefore = await stateSnapshot(unknown);
  const previewBefore = await previewSnapshot(preview);
  const knownInfoBefore = await stateSnapshot(knownInfo);
  await expectUnknownState(unknown);

  const weather = virtual.getByLabel("天候");
  const ownReflect = virtual
    .getByRole("group", { name: "自分の壁" })
    .getByLabel("リフレクター");
  const garchompHp = virtual
    .getByRole("group", { name: /ガブリアス/ })
    .getByLabel("正確HP");
  await expect(weather).toHaveValue("rain");
  await expect(ownReflect).toHaveValue("true");
  await expect(garchompHp).toHaveValue("61");

  await weather.selectOption("snow");
  await ownReflect.selectOption("unknown");
  await garchompHp.fill("45");
  await garchompHp.blur();

  await expect(weather).toHaveValue("snow");
  await expect(ownReflect).toHaveValue("unknown");
  await expect(garchompHp).toHaveValue("45");
  await garchompHp.fill("200");
  await garchompHp.blur();
  await expect(garchompHp).toHaveValue("45");
  expect(await stateSnapshot(actual)).toEqual(actualBefore);
  expect(await stateSnapshot(unknown)).toEqual(unknownBefore);
  expect(await previewSnapshot(preview)).toEqual(previewBefore);
  expect(await stateSnapshot(knownInfo)).toEqual(knownInfoBefore);
  await expectUnknownState(unknown);
});

test("OpponentInferenceの5状態と判明・未観測・候補の表示差を確認する", async ({
  page,
}) => {
  await mockPokemonImages(page);
  await page.goto(new URL("/components.html", process.env.PC_DEV_URL).href);

  const entry = catalogEntry(page, "OpponentInference");
  await expect(entry).toBeVisible();
  await expect(entry.locator(".component-catalog-state > h4")).toHaveText([
    "判明情報",
    "未観測",
    "推定中",
    "候補あり",
    "候補なし",
  ]);

  const known = catalogState(entry, "判明情報");
  const knownMoves = known.locator("p").filter({ hasText: "技:" });
  await expect(knownMoves).toContainText("ねこだまし、はたきおとす");
  await expect(knownMoves.locator(".battle-known-status")).toHaveText("判明");
  const knownAbility = known.locator("p").filter({ hasText: "特性:" });
  await expect(knownAbility).toContainText("いかく");
  await expect(knownAbility.locator(".battle-known-status")).toHaveText("判明");
  const knownItem = known.locator("p").filter({ hasText: "持ち物:" });
  await expect(knownItem.locator(".battle-known-status")).toHaveText("判明");
  await expect(knownItem.locator("span").nth(1)).toHaveText("なし");
  await expect(known.locator(".battle-known-status")).toHaveCount(3);
  await expect(known).toContainText("判明・なし");
  await expect(known).toContainText("推定結果なし");

  const unknown = catalogState(entry, "未観測");
  await expect(unknown.locator(".battle-unknown-status")).toHaveText([
    "未判明",
    "未判明",
    "未判明",
  ]);
  await expect(unknown).toContainText("推定結果なし");
  await expect(unknown).not.toContainText("推定候補なし");

  const loading = catalogState(entry, "推定中");
  await expect(loading).toContainText("推定結果を読み込み中です。");
  await expect(loading).not.toContainText("推定結果なし");

  const candidate = catalogState(entry, "候補あり");
  await expect(candidate).toContainText("ガオガエン");
  await expect(candidate.locator(".battle-inference-tag")).toHaveText("推定");
  await expect(candidate).toContainText("探索済み候補内の近似スコア: 75%");
  await expect(candidate).toContainText("環境確率: 未取得");

  const none = catalogState(entry, "候補なし");
  await expect(none).toContainText("推定候補なし。");
  await expect(none).not.toContainText("未判明");
  await expect(none).not.toContainText("推定結果なし");
});

const focusableSelector = [
  "a[href]",
  "button",
  'input:not([type="hidden"])',
  "select",
  "textarea",
  "details > summary:first-of-type",
  "[tabindex]",
].join(", ");

for (const viewport of [
  { width: 1440, height: 900 },
  { width: 390, height: 844 },
] as const) {
  test(`部品一覧の${exampleNames.length}例を${viewport.width}pxで回帰確認する`, async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const apiRequests: string[] = [];
    await page.addInitScript(() => {
      const started: string[] = [];
      (
        window as unknown as { __task130StartedWorkers: string[] }
      ).__task130StartedWorkers = started;
      class BlockedWorker {
        constructor(url: string | URL) {
          started.push(String(url));
        }
        postMessage() {}
        terminate() {}
        addEventListener() {}
        removeEventListener() {}
        dispatchEvent() {
          return false;
        }
      }
      Object.defineProperty(window, "Worker", {
        configurable: true,
        value: BlockedWorker,
      });
    });
    await page.route("**/api/**", (route) => {
      apiRequests.push(route.request().url());
      return route.abort();
    });
    await page.setViewportSize(viewport);
    await mockPokemonImages(page);
    await page.goto(new URL("/components.html", process.env.PC_DEV_URL).href);

    const catalog = page.getByRole("region", { name: "部品名・状態" });
    const entries = catalog.locator(":scope > .component-catalog-entry");
    await expect(catalog).toBeVisible();
    await expect(entries).toHaveCount(exampleNames.length);
    const { readonly, editable } = await waitForCatalogBattleWorkspaces(page);
    for (const entry of await entries.all()) {
      await expect(entry).toBeVisible();
      const states = await entry.locator(".component-catalog-state").all();
      expect(states.length).toBeGreaterThan(0);
      for (const state of states) {
        await expect(state).toBeVisible();
        const preview = state.locator(":scope > .component-catalog-preview");
        await expect(preview).toBeVisible();
        expect(
          await preview.evaluate((element) =>
            Array.from(element.children).some((child) =>
              child.checkVisibility({
                checkOpacity: true,
                checkVisibilityCSS: true,
              }),
            ),
          ),
        ).toBe(true);
      }
    }

    const images = catalog.locator("img");
    for (const workspace of [readonly, editable]) {
      await expect(workspace.locator("img")).toHaveCount(10);
    }
    await expect(images).toHaveCount(25 + 2 * 10);
    for (const image of await images.all())
      await image.scrollIntoViewIfNeeded();
    const imageSources = await images.evaluateAll((elements) =>
      elements.map((image) => image.getAttribute("src") ?? ""),
    );
    expect(imageSources.filter((src) => !imagePattern.test(src))).toEqual([]);
    await expect
      .poll(() =>
        images.evaluateAll((elements) =>
          elements.every(
            (image) =>
              image instanceof HTMLImageElement &&
              image.complete &&
              image.naturalWidth > 0,
          ),
        ),
      )
      .toBe(true);

    const overflowingContainers = await catalog.evaluate(
      (element) =>
        [
          document.documentElement,
          element,
          ...Array.from(
            element.querySelectorAll<HTMLElement>(
              ".component-catalog-entry, .component-catalog-state, .component-catalog-preview",
            ),
          ),
        ].filter(
          (container) => container.scrollWidth > container.clientWidth + 1,
        ).length,
    );
    expect(overflowingContainers).toBe(0);

    const lineCount = await catalog
      .getByText(
        "とても長い名前のポケモンでカードの折り返しを確認するための見本",
        { exact: true },
      )
      .evaluate((element) => {
        const range = document.createRange();
        range.selectNodeContents(element);
        return new Set(
          Array.from(range.getClientRects(), (rect) => Math.round(rect.top)),
        ).size;
      });
    expect(lineCount).toBeGreaterThan(1);

    await page.evaluate(() => window.scrollTo(0, 0));
    await page.screenshot({
      path: test.info().outputPath(`task-130-catalog-${viewport.width}.png`),
      fullPage: true,
    });

    const controls = await catalog
      .locator(focusableSelector)
      .evaluateAll((elements) => {
        const visible = elements.filter((element) => {
          const rect = element.getBoundingClientRect();
          const style = getComputedStyle(element);
          const nativeControl = element.matches(
            'a[href], button, input:not([type="hidden"]), select, textarea, details > summary:first-of-type',
          );
          return (
            element.checkVisibility({
              checkOpacity: true,
              checkVisibilityCSS: true,
            }) &&
            !element.closest("details:not([open]) > :not(summary)") &&
            !element.matches(":disabled") &&
            (nativeControl || (element as HTMLElement).tabIndex >= 0) &&
            rect.width > 0 &&
            rect.height > 0 &&
            style.display !== "none" &&
            style.visibility !== "hidden"
          );
        });
        visible.forEach((element, index) => {
          element.setAttribute("data-task-130-focus", String(index));
        });
        return visible.map((_element, index) => index);
      });
    expect(controls.length).toBeGreaterThan(0);

    const visited = new Set<number>();
    let firstVisited: number | null = null;
    for (let attempt = 0; attempt <= controls.length * 2 + 2; attempt += 1) {
      await page.keyboard.press("Tab");
      const activeIndex = await page.evaluate(() => {
        const value = document.activeElement?.getAttribute(
          "data-task-130-focus",
        );
        return value === null || value === undefined ? null : Number(value);
      });
      if (activeIndex === null) continue;
      if (firstVisited === null) firstVisited = activeIndex;
      else if (activeIndex === firstVisited && visited.size > 0) break;
      visited.add(activeIndex);
      if (visited.size === controls.length) break;
    }
    expect(Array.from(visited).sort((left, right) => left - right)).toEqual(
      controls,
    );

    const partyState = catalogState(catalogEntry(page, "PartySelection"), "空");
    const partySummary = partyState.locator(".battle-selection-summary");
    const firstPartyButton = partyState
      .getByRole("button", { name: /を選出する$/ })
      .first();
    const selectedPartyName = (
      await firstPartyButton.getAttribute("aria-label")
    )?.replace(/を選出する$/, "");
    if (!selectedPartyName) throw new Error("Missing selected party name");
    await firstPartyButton.focus();
    await page.keyboard.press("Space");
    await expect(
      partyState.getByRole("button", {
        name: `${selectedPartyName}の選出を解除`,
        exact: true,
      }),
    ).toHaveAttribute("aria-pressed", "true");
    await expect(partySummary).toContainText("選出順: 1.");

    const historyButton = catalogEntry(page, "WorkspaceNavigation").getByRole(
      "button",
      { name: "対戦履歴", exact: true },
    );
    await historyButton.focus();
    await page.keyboard.press("Enter");
    await expect(historyButton).toHaveAttribute("aria-current", "page");
    await expect(
      page.getByLabel("履歴の未送信入力", { exact: true }),
    ).toBeVisible();

    await reopenCatalogBattle(editable, "00000000-0000-4000-8000-000000000201");
    await editable.getByText("選出中の計算を表示", { exact: true }).click();
    const calculationTargets = editable.getByRole("region", {
      name: "計算対象",
      exact: true,
    });
    const targetButtons = (name: string) =>
      calculationTargets
        .getByRole("group", { name, exact: true })
        .getByRole("button");
    const own = targetButtons("自分の計算対象");
    const opponent = targetButtons("相手の計算対象");
    await expect(own).toHaveCount(6);
    await expect(opponent).toHaveCount(1);
    await own.first().click();
    await opponent.first().click();
    await expect(own.first()).toHaveAttribute("aria-pressed", "true");
    await expect(opponent.first()).toHaveAttribute("aria-pressed", "true");
    await expect(editable).toContainText("この表示例では計算を実行しません。");

    await reopenCatalogBattle(editable, "00000000-0000-4000-8000-000000000101");
    const reopenedTargets = editable.getByRole("region", {
      name: "計算対象",
      exact: true,
    });
    await expect(
      reopenedTargets
        .getByRole("group", { name: "自分の計算対象", exact: true })
        .getByRole("button")
        .first(),
    ).toHaveAttribute("aria-pressed", "true");
    await expect(
      reopenedTargets
        .getByRole("group", { name: "相手の計算対象", exact: true })
        .getByRole("button")
        .first(),
    ).toHaveAttribute("aria-pressed", "true");
    await saveCatalogBattle(editable);

    expect(apiRequests).toEqual([]);
    expect(
      await page.evaluate(
        () =>
          (window as unknown as { __task130StartedWorkers: string[] })
            .__task130StartedWorkers,
      ),
    ).toEqual([]);
    const storageSizes = await page.evaluate(async () => ({
      localStorage: localStorage.length,
      sessionStorage: sessionStorage.length,
      indexedDB: (await indexedDB.databases()).length,
    }));
    expect(storageSizes).toEqual({
      localStorage: 0,
      sessionStorage: 0,
      indexedDB: 0,
    });
  });
}
