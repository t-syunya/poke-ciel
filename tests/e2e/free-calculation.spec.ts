import { createHash } from "node:crypto";
import { expect, test } from "@playwright/test";
import { encode } from "../../packages/master/src/catalog.mjs";
import catalog from "../fixtures/m04-catalog.json";
import { mockOwner, switchWorkspace } from "./helpers/workspace";

test("自由計算の下書き保存失敗は再保存または確認した破棄まで更新を抑止する", async ({
  page,
}) => {
  await mockOwner(page, "draft-safety");
  await page.route("**/api/catalog", (route) =>
    route.fulfill({ json: catalog }),
  );
  await page.addInitScript(() => {
    const container = Object.assign(new EventTarget(), {
      controller: {},
      register: async () =>
        Object.assign(new EventTarget(), {
          waiting: Object.assign(new EventTarget(), { postMessage() {} }),
        }),
    });
    Object.defineProperty(navigator, "serviceWorker", { value: container });
  });
  await page.goto("/");
  await switchWorkspace(page, "自由計算");
  const view = page.getByRole("region", { name: "自由計算", exact: true });
  const apply = page.getByRole("button", { name: "保存を終えて更新を適用" });
  await expect(
    view.getByRole("group", { name: "攻撃側", exact: true }),
  ).toBeVisible();
  await expect(apply).toBeEnabled();
  await page.evaluate(() => {
    sessionStorage.setItem("fail-calculation-save", "true");
    const original = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (
        key.includes("poke-ciel-calculation-v1") &&
        sessionStorage.getItem("fail-calculation-save")
      )
        throw new DOMException("quota", "QuotaExceededError");
      original.call(this, key, value);
    };
  });
  const attack = view.getByRole("group", { name: "攻撃側", exact: true });
  await attack.getByLabel("攻撃ランク", { exact: true }).fill("2");
  await expect(view).toContainText("下書きを保存できません");
  await expect(
    view.getByRole("combobox", { name: "保存済み下書き", exact: true }),
  ).toBeDisabled();
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect(apply).toBeDisabled();
  await expect(view.getByRole("button", { name: "版を読み込む" })).toHaveCount(
    0,
  );
  page.once("dialog", (dialog) => dialog.accept());
  await view.getByRole("button", { name: "未保存の変更を破棄" }).click();
  await expect(attack.getByLabel("攻撃ランク", { exact: true })).toHaveValue(
    "0",
  );
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect(apply).toBeEnabled();
  await attack.getByLabel("攻撃ランク", { exact: true }).fill("3");
  await expect(apply).toBeDisabled();
  await page.evaluate(() => sessionStorage.removeItem("fail-calculation-save"));
  await view.getByRole("button", { name: "下書きの保存を再試行" }).click();
  await expect(view).toContainText("下書きをこの端末に保存しました");
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect(apply).toBeEnabled();
  await page.reload();
  await switchWorkspace(page, "自由計算");
  await expect(attack.getByLabel("攻撃ランク", { exact: true })).toHaveValue(
    "3",
  );
});

test("認証済みcatalogから専用Workerで自由計算し、入力変更・交換・未対応・再読込を扱う", async ({
  page,
}) => {
  let available = true;
  await mockOwner(page, "m04-calculation-ui");
  await page.route("**/api/catalog", (route) =>
    available ? route.fulfill({ json: catalog }) : route.abort(),
  );
  await page.goto("/");
  await switchWorkspace(page, "自由計算");
  const view = page.getByRole("region", { name: "自由計算", exact: true });
  await expect(
    view.getByRole("heading", { name: "通常（命中時）", exact: true }),
  ).toBeVisible();
  const normal = view.getByRole("region", {
    name: "通常（命中時）",
    exact: true,
  });
  await expect(normal).toContainText("ダメージ");
  await expect(normal).toContainText("実機未検証");
  const attack = view.getByRole("group", { name: "攻撃側", exact: true });
  const defense = view.getByRole("group", { name: "防御側", exact: true });
  await defense.getByLabel("リフレクター", { exact: true }).check();
  await normal
    .getByText("適用補正の内訳（実機未検証）", { exact: true })
    .click();
  await expect(
    normal.getByText(/補正内訳（通常・各打）: やけど/),
  ).toContainText("壁 ×0.5（重複なし）");
  const critical = view.getByRole("region", {
    name: "急所（命中時）",
    exact: true,
  });
  await critical
    .getByText("適用補正の内訳（実機未検証）", { exact: true })
    .click();
  await expect(
    critical.getByText(/補正内訳（急所・各打）: やけど/),
  ).toContainText("壁 急所で無視");
  await defense.getByLabel("リフレクター", { exact: true }).uncheck();
  await expect(
    attack.getByRole("combobox", { name: "種族・フォルム", exact: true }),
  ).toContainText("試験甲");
  const selectedSpecies = await attack
    .getByRole("combobox", { name: "種族・フォルム", exact: true })
    .inputValue();
  await attack
    .getByLabel("種族・フォルムを検索", { exact: true })
    .fill("該当なし");
  await expect(attack).toContainText("検索結果はありません");
  await expect(
    attack.getByRole("combobox", { name: "種族・フォルム", exact: true }),
  ).toHaveValue(selectedSpecies);
  await attack.getByLabel("種族・フォルムを検索", { exact: true }).fill("試験");
  const combined = view.getByRole("region", {
    name: "命中・急所率を含む無条件分布",
    exact: true,
  });
  await expect(combined).toContainText("最終命中率（実機未検証）: 100.00%");
  await attack.getByLabel("命中ランク", { exact: true }).fill("-1");
  await expect(combined).toContainText("最終命中率（実機未検証）: 75.00%");
  await expect(combined).toContainText("有限回では保証なし");
  await attack.getByLabel("命中ランク", { exact: true }).fill("0");
  await attack.getByLabel("攻撃ランク", { exact: true }).fill("6");
  await defense.getByLabel("現在HP（空欄は満タン）", { exact: true }).fill("0");
  await expect(normal).toContainText("HP 0 / 155");
  await view.getByRole("button", { name: "攻守を入れ替え" }).click();
  await expect(defense.getByLabel("攻撃ランク", { exact: true })).toHaveValue(
    "6",
  );
  await expect(
    attack.getByLabel("現在HP（空欄は満タン）", { exact: true }),
  ).toHaveValue("0");
  const terrain = view.getByRole("combobox", {
    name: "フィールド",
    exact: true,
  });
  await terrain.selectOption("grassyterrain");
  await expect(normal).toContainText("数値未対応");
  await expect(normal).not.toContainText("ダメージ");
  await expect(combined).not.toContainText("最終命中率");
  await expect(normal).not.toContainText("適用補正の内訳");
  await terrain.selectOption("none");
  await expect(normal).toContainText("ダメージ");
  available = false;
  await page.reload();
  await switchWorkspace(page, "自由計算");
  await expect(
    page.getByRole("region", { name: "自由計算", exact: true }),
  ).toContainText("端末の保存版・オフライン");
  await expect(
    page.getByRole("region", { name: "通常（命中時）", exact: true }),
  ).toContainText("ダメージ");
  await expect(view).toContainText("この端末の下書きを復元しました");
  await expect(defense.getByLabel("攻撃ランク", { exact: true })).toHaveValue(
    "6",
  );
  await expect(
    attack.getByLabel("現在HP（空欄は満タン）", { exact: true }),
  ).toHaveValue("0");
  await mockOwner(page, "m04-other-owner");
  available = true;
  await page.reload();
  await switchWorkspace(page, "自由計算");
  await expect(view).toContainText("未保存の下書き");
  await expect(defense.getByLabel("攻撃ランク", { exact: true })).toHaveValue(
    "0",
  );
  await expect(
    attack.getByLabel("現在HP（空欄は満タン）", { exact: true }),
  ).toHaveValue("");
  await page.route("**/api/auth/sign-out", (route) =>
    route.fulfill({ json: {} }),
  );
  await page.getByRole("button", { name: "ログアウト", exact: true }).click();
  await expect(
    page.getByRole("region", { name: "自由計算", exact: true }),
  ).toHaveCount(0);
});

test("自由計算の項目・名称・分布条件を日本語で表示し内部IDを露出しない", async ({
  page,
}) => {
  const owner = "m04-japanese-labels";
  const multiRuleCatalog = structuredClone(catalog);
  const firstRule = multiRuleCatalog.master.rulesets[0];
  if (!firstRule) throw new Error("Missing ruleset");
  multiRuleCatalog.master.rulesets.push({ ...firstRule, id: "synthetic2" });
  multiRuleCatalog.sha256 = createHash("sha256")
    .update(encode(multiRuleCatalog.master))
    .digest("hex");
  await mockOwner(page, owner);
  await page.route("**/api/catalog", (route) =>
    route.fulfill({ json: multiRuleCatalog }),
  );
  await page.goto("/");
  await switchWorkspace(page, "自由計算");
  const view = page.getByRole("region", { name: "自由計算", exact: true });
  const attack = view.getByRole("group", { name: "攻撃側", exact: true });
  const defense = view.getByRole("group", { name: "防御側", exact: true });
  for (const label of [
    "HP配分",
    "攻撃配分",
    "防御配分",
    "特攻配分",
    "特防配分",
    "素早さ配分",
  ])
    await expect(attack.getByLabel(label, { exact: true })).toBeVisible();
  for (const label of [
    "攻撃ランク",
    "防御ランク",
    "特攻ランク",
    "特防ランク",
    "素早さランク",
    "命中ランク",
    "回避ランク",
  ])
    await expect(attack.getByLabel(label, { exact: true })).toBeVisible();
  for (const label of ["リフレクター", "ひかりのかべ", "オーロラベール"])
    await expect(defense.getByLabel(label, { exact: true })).toBeVisible();
  const status = attack.getByRole("combobox", {
    name: "状態",
    exact: true,
  });
  await expect(status.locator("option")).toHaveText([
    "状態なし",
    "やけど",
    "まひ",
    "ねむり",
    "どく",
    "もうどく",
    "こおり",
    "不明",
  ]);
  const weather = view.getByRole("combobox", {
    name: "天候",
    exact: true,
  });
  await expect(weather.locator("option")).toHaveText([
    "なし",
    "にほんばれ",
    "あまごい",
    "すなあらし",
    "ゆき",
    "不明",
  ]);
  const terrain = view.getByRole("combobox", {
    name: "フィールド",
    exact: true,
  });
  await expect(terrain.locator("option")).toHaveText([
    "なし",
    "エレキフィールド",
    "グラスフィールド",
    "サイコフィールド",
    "ミストフィールド",
    "不明",
  ]);
  const rule = view.getByRole("combobox", { name: "ルール", exact: true });
  await expect(rule).toHaveValue("synthetic");
  await expect(rule.locator("option")).toHaveText([
    "名称不明（1）",
    "名称不明（2）",
  ]);
  await expect(rule.locator("option:checked")).toHaveText("名称不明（1）");
  await rule.selectOption("synthetic2");
  await expect(rule).toHaveValue("synthetic2");
  await expect(rule.locator("option:checked")).toHaveText("名称不明（2）");
  await expect(view.getByText(/実数値（実機未検証）:/).first()).toContainText(
    /HP.*攻撃.*防御.*特攻.*特防.*素早さ/,
  );
  await expect(view).toContainText("無条件分布は計算時に判定します");
  await status.selectOption("brn");
  await expect(status).toHaveValue("brn");
  await expect(status.locator("option:checked")).toHaveText("やけど");
  await weather.selectOption("sun");
  await expect(weather).toHaveValue("sun");
  await expect(weather.locator("option:checked")).toHaveText("にほんばれ");
  const item = attack.getByRole("combobox", {
    name: "持ち物",
    exact: true,
  });
  await item.selectOption("choiceband");
  await expect(item).toHaveValue("choiceband");
  await expect(item.locator("option:checked")).toHaveText("試験道具");
  await defense.getByLabel("リフレクター", { exact: true }).check();
  const normal = view.getByRole("region", {
    name: "通常（命中時）",
    exact: true,
  });
  await expect(normal).toContainText("分布条件: 通常（命中時）");
  await expect(
    view.getByRole("region", { name: "急所（命中時）", exact: true }),
  ).toContainText("分布条件: 急所（命中時）");
  await expect(
    view.getByRole("region", {
      name: "命中・急所率を含む無条件分布",
      exact: true,
    }),
  ).toContainText("分布条件: 命中・急所率を含む無条件分布");
  await expect(normal).toContainText(/補正入力:[\s\S]*天候 にほんばれ/);
  await expect(normal).toContainText("特性 試験特性 → 試験特性");
  await expect(normal).toContainText("持ち物 試験道具 → なし");
  await expect(normal).toContainText(/壁.*リフレクター/);
  const forbidden = [
    "hp",
    "atk",
    "def",
    "spa",
    "spd",
    "spe",
    "accuracy",
    "evasion",
    "legal",
    "illegal",
    "healthy",
    "brn",
    "sun",
    "none",
    "on-hit",
    "unconditional",
    "abilityId",
    "itemId",
    "screens",
    "reflect",
    "lightScreen",
    "auroraVeil",
    "pressure",
    "choiceband",
    "bodyslam",
    "Worker",
  ];
  const visible = await view.innerText();
  for (const token of forbidden) expect(visible).not.toContain(token);
  const draftKey = JSON.stringify([
    "poke-ciel-calculation-v1",
    owner,
    "m04-synthetic",
  ]);
  const missingIds = {
    ability: "missingability",
    item: "missingitem",
    move: "missingmove",
    nature: "missingnature",
    weather: "fog",
    terrain: "unknownterrain",
  };
  await page.evaluate(
    ({ key, ids }) => {
      const raw = localStorage.getItem(key);
      if (!raw) throw new Error("Missing saved draft");
      const saved = JSON.parse(raw);
      saved.context.attacker.abilityId = ids.ability;
      saved.context.attackerState.abilityId = ids.ability;
      saved.context.attacker.itemId = ids.item;
      saved.context.attackerState.itemId = ids.item;
      saved.context.attacker.moves = [ids.move];
      saved.context.moveId = ids.move;
      saved.context.attacker.natureId = ids.nature;
      saved.context.weather = ids.weather;
      saved.context.terrain = ids.terrain;
      localStorage.setItem(key, JSON.stringify(saved));
    },
    { key: draftKey, ids: missingIds },
  );
  await page.reload();
  await switchWorkspace(page, "自由計算");
  await expect(view).toContainText("この端末の下書きを復元しました");
  for (const [label, value] of [
    ["特性", missingIds.ability],
    ["持ち物", missingIds.item],
    ["使用技", missingIds.move],
    ["性格", missingIds.nature],
  ] as const) {
    const select = attack.getByRole("combobox", { name: label, exact: true });
    await expect(select).toHaveValue(value);
    await expect(select.locator("option:checked")).toHaveText("名称不明");
  }
  await expect(weather).toHaveValue(missingIds.weather);
  await expect(weather.locator("option:checked")).toHaveText("名称不明");
  await expect(terrain).toHaveValue(missingIds.terrain);
  await expect(terrain.locator("option:checked")).toHaveText("名称不明");
  await expect(
    attack.getByRole("combobox", { name: "種族・フォルム", exact: true }),
  ).toContainText("試験甲");
  const retained = await page.evaluate((key) => {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : null;
  }, draftKey);
  expect(retained.context.attacker.abilityId).toBe(missingIds.ability);
  expect(retained.context.moveId).toBe(missingIds.move);
  expect(retained.context.weather).toBe(missingIds.weather);
  expect(retained.context.terrain).toBe(missingIds.terrain);
  const restored = await view.innerText();
  for (const token of [
    missingIds.ability,
    missingIds.item,
    missingIds.move,
    missingIds.nature,
    missingIds.weather,
    missingIds.terrain,
    ...forbidden,
  ])
    expect(restored).not.toContain(token);
  const restoredLower = restored.toLowerCase();
  for (const token of ["unavailable", "unsupported", "invalid", "attacker"])
    expect(restoredLower).not.toContain(token);
  await page.evaluate((key) => {
    const raw = localStorage.getItem(key);
    if (!raw) throw new Error("Missing saved draft");
    const saved = JSON.parse(raw);
    saved.context.moveId = "tackle";
    localStorage.setItem(key, JSON.stringify(saved));
  }, draftKey);
  await page.reload();
  await switchWorkspace(page, "自由計算");
  const useMove = attack.getByRole("combobox", {
    name: "使用技",
    exact: true,
  });
  await expect(useMove).toHaveValue("tackle");
  await expect(useMove.locator("option:checked")).toHaveText("試験技一");
  const invalidSaved = await page.evaluate(
    ({ key, ability }) => {
      const raw = localStorage.getItem(key);
      if (!raw) throw new Error("Missing saved draft");
      const saved = JSON.parse(raw);
      saved.context.attacker.abilityId = ability;
      const invalid = JSON.stringify(saved);
      localStorage.setItem(key, invalid);
      return invalid;
    },
    { key: draftKey, ability: "missing_ability" },
  );
  await page.reload();
  await switchWorkspace(page, "自由計算");
  await expect(view).toContainText(
    "下書きを復元できません。以前の保存値は保持しています",
  );
  await expect(
    attack.getByRole("combobox", { name: "特性", exact: true }),
  ).toHaveValue("pressure");
  await expect
    .poll(() => page.evaluate((key) => localStorage.getItem(key), draftKey))
    .toBe(invalidSaved);
});

test("登録個体の読込失敗は日本語で通知し入力を保持する", async ({ page }) => {
  const owner = "m04-import-failure";
  const individualId = crypto.randomUUID();
  const internalError = "resource-unavailable-detail";
  await mockOwner(page, owner);
  await page.route("**/api/catalog", (route) =>
    route.fulfill({ json: catalog }),
  );
  await page.route(`**/api/resources/${individualId}`, (route) =>
    route.fulfill({ status: 500, json: { error: internalError } }),
  );
  await page.goto("/");
  await switchWorkspace(page, "自由計算");
  const view = page.getByRole("region", { name: "自由計算", exact: true });
  const attack = view.getByRole("group", { name: "攻撃側", exact: true });
  await attack.getByLabel("攻撃ランク", { exact: true }).fill("2");
  await expect(view).toContainText("下書きをこの端末に保存しました");
  const draftKey = JSON.stringify([
    "poke-ciel-calculation-v1",
    owner,
    "m04-synthetic",
  ]);
  const savedBefore = await page.evaluate(
    (key) => localStorage.getItem(key),
    draftKey,
  );
  expect(savedBefore).not.toBeNull();
  const idInput = view.getByLabel("個体ID", { exact: true });
  await idInput.fill(individualId);
  await view
    .getByRole("button", { name: "個体を仮想下書きへ読み込む", exact: true })
    .click();
  await expect(
    view.getByRole("alert").filter({ hasText: "個体を読み込めません" }),
  ).toHaveText(
    "個体を読み込めません。個体ID・接続・ログインを確認してください。入力は保持しています。",
  );
  expect(await view.innerText()).not.toContain(internalError);
  await expect(idInput).toHaveValue(individualId);
  await expect(attack.getByLabel("攻撃ランク", { exact: true })).toHaveValue(
    "2",
  );
  const savedAfter = await page.evaluate(
    (key) => localStorage.getItem(key),
    draftKey,
  );
  expect(savedAfter).toBe(savedBefore);
  expect(JSON.parse(savedAfter ?? "{}").context.attackerState.ranks.atk).toBe(
    2,
  );
});
