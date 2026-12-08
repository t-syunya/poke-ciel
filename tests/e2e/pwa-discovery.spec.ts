import { expect, test } from "@playwright/test";

test("適用中の待機Worker消失後も失敗通知を受け取り画面を再開する", async ({
  page,
}) => {
  await page.route("**/api/me", (route) =>
    route.fulfill({ json: { id: "shell-consent-user" } }),
  );
  await page.addInitScript(() => {
    const worker = Object.assign(new EventTarget(), {
      postMessage() {
        registration.waiting = null;
        worker.dispatchEvent(new Event("statechange"));
        window.setTimeout(() => {
          const event = new MessageEvent("message", {
            data: { type: "activation-failed" },
          });
          Object.defineProperty(event, "source", { value: worker });
          container.dispatchEvent(event);
        }, 100);
      },
    });
    const registration = Object.assign(new EventTarget(), {
      installing: null,
      waiting: worker as EventTarget | null,
    });
    const container = Object.assign(new EventTarget(), {
      controller: {},
      async register() {
        return registration;
      },
    });
    Object.defineProperty(navigator, "serviceWorker", { value: container });
  });
  await page.goto("/");
  const apply = page.getByRole("button", { name: "保存を終えて更新を適用" });
  await expect(apply).toBeEnabled();
  await apply.click();
  await expect(apply).toHaveCount(0);
  await expect(page.getByLabel("接続と更新")).toContainText(
    "更新を適用できませんでした。もう一度お試しください。",
  );
  await expect(
    page.getByRole("navigation", { name: "機能切り替え" }),
  ).toBeVisible();
});

test("再接続と画面復帰は更新を確認するが自動適用しない", async ({ page }) => {
  await page.route("**/api/me", (route) =>
    route.fulfill({ status: 401, json: { code: "unauthorized" } }),
  );
  await page.addInitScript(() => {
    const state = { checks: 0, activations: 0, cache: "", registered: false };
    Object.defineProperty(window, "shellDiscovery", { value: state });
    const registration = Object.assign(new EventTarget(), {
      waiting: Object.assign(new EventTarget(), {
        postMessage() {
          state.activations++;
        },
      }),
      async update() {
        state.checks++;
        if (state.checks === 1) throw new Error("temporary discovery failure");
        return registration;
      },
    });
    const container = Object.assign(new EventTarget(), {
      controller: {},
      async register(_url: string, options: RegistrationOptions) {
        state.cache = options.updateViaCache ?? "";
        state.registered = true;
        return registration;
      },
    });
    Object.defineProperty(navigator, "serviceWorker", { value: container });
  });
  await page.goto("/");
  const state = () =>
    page.evaluate(
      () =>
        (
          window as unknown as {
            shellDiscovery: {
              checks: number;
              activations: number;
              cache: string;
              registered: boolean;
            };
          }
        ).shellDiscovery,
    );
  await expect.poll(state).toMatchObject({ registered: true, cache: "none" });
  await expect(
    page.getByRole("button", { name: "保存を終えて更新を適用" }),
  ).toBeVisible();
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect.poll(state).toMatchObject({ checks: 1, activations: 0 });
  await page.evaluate(() =>
    document.dispatchEvent(new Event("visibilitychange")),
  );
  await expect.poll(state).toMatchObject({ checks: 2, activations: 0 });
  await expect(page.getByLabel("接続と更新")).toContainText("更新があります");
});

test("待機版が消えたら古いWorkerの適用ボタンを除去し、新しい待機版を表示する", async ({
  page,
}) => {
  await page.route("**/api/me", (route) =>
    route.fulfill({ status: 401, json: { code: "unauthorized" } }),
  );
  await page.addInitScript(() => {
    const installer = new EventTarget();
    const registration = Object.assign(new EventTarget(), {
      installing: installer,
      waiting: Object.assign(new EventTarget(), {
        postMessage() {},
      }) as EventTarget | null,
    });
    Object.defineProperty(window, "replaceWaitingShell", {
      value: (available: boolean) => {
        registration.waiting = available
          ? Object.assign(new EventTarget(), { postMessage() {} })
          : null;
        installer.dispatchEvent(new Event("statechange"));
      },
    });
    Object.defineProperty(navigator, "serviceWorker", {
      value: Object.assign(new EventTarget(), {
        controller: {},
        async register() {
          return registration;
        },
      }),
    });
  });
  await page.goto("/");
  const apply = page.getByRole("button", { name: "保存を終えて更新を適用" });
  await expect(apply).toBeVisible();
  await page.evaluate(() => {
    (
      window as unknown as { replaceWaitingShell: (value: boolean) => void }
    ).replaceWaitingShell(false);
  });
  await expect(apply).toHaveCount(0);
  await expect(page.getByLabel("接続と更新")).not.toContainText(
    "更新があります",
  );
  await page.evaluate(() => {
    (
      window as unknown as { replaceWaitingShell: (value: boolean) => void }
    ).replaceWaitingShell(true);
  });
  await expect(apply).toBeVisible();
});

test("installerなしで起動した待機版の消失でも適用ボタンを除去する", async ({
  page,
}) => {
  await page.route("**/api/me", (route) =>
    route.fulfill({ status: 401, json: { code: "unauthorized" } }),
  );
  await page.addInitScript(() => {
    const waiting = Object.assign(new EventTarget(), { postMessage() {} });
    const registration = Object.assign(new EventTarget(), {
      installing: null,
      waiting: waiting as EventTarget | null,
    });
    Object.defineProperty(window, "retireWaitingShell", {
      value: () => {
        registration.waiting = null;
        waiting.dispatchEvent(new Event("statechange"));
      },
    });
    Object.defineProperty(navigator, "serviceWorker", {
      value: Object.assign(new EventTarget(), {
        controller: {},
        async register() {
          return registration;
        },
      }),
    });
  });
  await page.goto("/");
  const apply = page.getByRole("button", { name: "保存を終えて更新を適用" });
  await expect(apply).toBeVisible();
  await page.evaluate(() => {
    (
      window as unknown as { retireWaitingShell: () => void }
    ).retireWaitingShell();
  });
  await expect(apply).toHaveCount(0);
  await expect(page.getByLabel("接続と更新")).not.toContainText(
    "更新があります",
  );
});

test("実Service Workerは単一タブの同意と所有確認lockで更新を適用する", async ({
  page,
}) => {
  await page.route("**/api/me", (route) =>
    route.fulfill({ json: { id: "shell-consent-user" } }),
  );
  await page.goto("/");
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null);
  const script = "/sw.js?consent-test=owner-witness";
  await page.evaluate(async (script) => {
    // A different script URL starts a real waiting worker without changing the
    // release bytes or bypassing the normal activation message handler.
    await navigator.serviceWorker.register(script, {
      scope: "/",
      updateViaCache: "none",
    });
  }, script);
  const apply = page.getByRole("button", { name: "保存を終えて更新を適用" });
  await expect(apply).toBeEnabled();
  await apply.click();
  await page.waitForFunction(() =>
    navigator.serviceWorker.controller?.scriptURL.includes(
      "consent-test=owner-witness",
    ),
  );
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
});

test("未終了対戦は終了確認まで更新を止め、ログアウト後も更新を許可しない", async ({
  page,
}) => {
  const battleId = "33333333-3333-4333-8333-333333333333";
  let finished = false;
  await page.route("**/api/me", (route) =>
    route.fulfill({ json: { id: "guard-user" } }),
  );
  await page.route(`**/api/temporary/${battleId}`, (route) =>
    route.fulfill({
      json: {
        schemaVersion: 1,
        battleId,
        ownerId: "guard-user",
        revision: finished ? 1 : 0,
        lastAcceptedEditAt: Date.now(),
        finishedAt: finished ? Date.now() : null,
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
    }),
  );
  await page.addInitScript(() => {
    const registration = Object.assign(new EventTarget(), {
      waiting: Object.assign(new EventTarget(), { postMessage() {} }),
    });
    Object.defineProperty(navigator, "serviceWorker", {
      value: Object.assign(new EventTarget(), {
        controller: {},
        async register() {
          return registration;
        },
      }),
    });
  });
  await page.goto("/");
  await page
    .getByRole("navigation", { name: "機能切り替え" })
    .getByRole("button", { name: "データ管理", exact: true })
    .click();
  const apply = page.getByRole("button", { name: "保存を終えて更新を適用" });
  await expect(apply).toBeEnabled();
  await page
    .getByRole("region", { name: "対戦の一時情報", exact: true })
    .getByLabel("対戦ID", { exact: true })
    .fill(battleId);
  const open = page.getByRole("button", {
    name: "一時情報を確認",
    exact: true,
  });
  await open.click();
  await expect(apply).toBeDisabled();
  await page
    .getByRole("region", { name: "対戦の一時情報", exact: true })
    .getByLabel("対戦ID", { exact: true })
    .fill("");
  await expect(apply).toBeDisabled();
  finished = true;
  await page
    .getByRole("region", { name: "対戦の一時情報", exact: true })
    .getByLabel("対戦ID", { exact: true })
    .fill(battleId);
  await open.click();
  await expect(apply).toBeEnabled();
  await page.evaluate(() => {
    const channel = new BroadcastChannel("poke-ciel-session");
    channel.postMessage("signed_out");
    channel.close();
  });
  await expect(
    page.getByText("同期には承認済みアカウントでのログインが必要です。"),
  ).toBeVisible();
  await expect(apply).toBeDisabled();
});
