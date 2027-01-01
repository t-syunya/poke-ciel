import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";

const label = "開発用デモ・合成データ";
const battleId = "00000000-0000-4000-8000-000000000101";
const preparingBattleId = "00000000-0000-4000-8000-000000000201";
const lateBattleId = "00000000-0000-4000-8000-000000000301";
const imageRoot =
  "https://raw.githubusercontent.com/PokeAPI/sprites/d7b009d97244ac1454f6ef44ed808ad5b9f8edab/sprites/pokemon";
const garchompIcon = `${imageRoot}/versions/generation-ix/champions/icons/445.png`;
const rotomWashIcon = `${imageRoot}/versions/generation-ix/champions/icons/10009.png`;
const garchompArtwork = `${imageRoot}/other/official-artwork/445.png`;
const rotomWashArtwork = `${imageRoot}/other/official-artwork/10009.png`;
const spriteDirectories = {
  icon: "versions/generation-ix/champions/icons",
  artwork: "other/official-artwork",
} as const;
const spriteForms = JSON.parse(
  readFileSync("apps/web/src/pokeApiSprites.json", "utf8"),
) as Record<keyof typeof spriteDirectories, Record<string, number>>;
const fixedImageUrls = new Set(
  Object.entries(spriteDirectories).flatMap(([use, directory]) =>
    Object.values(spriteForms[use as keyof typeof spriteDirectories]).map(
      (id) => `${imageRoot}/${directory}/${id}.png`,
    ),
  ),
);
type RecordedRequest = { url: string; resourceType: string };
function disallowedImageRequests(requests: readonly RecordedRequest[]) {
  return requests.filter(
    ({ url, resourceType }) =>
      resourceType === "image" && !fixedImageUrls.has(url),
  );
}
const normalStorageSeed = {
  localStorage: {
    "poke-ciel:battle-columns:v1": '{"own":31,"opponent":22}',
    [`poke-ciel-battle-start-v1:${JSON.stringify(["normal-owner", "normal-party"])}`]:
      '{"kind":"sentinel","partyId":"normal-party"}',
  },
  indexedDB: {
    name: "poke-ciel-battle-editor-v1:normal-owner",
    version: 1,
    store: "editors",
    record: {
      id: "00000000-0000-4000-8000-000000000901",
      sequence: 7,
      marker: "normal-save-sentinel",
    },
  },
};
const cases = [
  ["成功", null],
  ["読み込み失敗", "start"],
  ["初期化失敗", "data"],
  ["対戦データ初期化失敗", "battles"],
  ["カタログ初期化失敗", "catalog"],
] as const;

type DemoCalculationWorkerMode = "pass" | "fail" | "delay";
type DemoCalculationBlocker = "terminated" | "detached" | null;

type DemoCalculationMessage = {
  weather: string | null;
  attackerHp: number | null;
  defenderHp: number | null;
  attackerReflect: boolean | null;
  defenderReflect: boolean | null;
};

type DemoCalculationTestApi = {
  mode: DemoCalculationWorkerMode;
  delayed: { range: string | null }[];
  blockers(): DemoCalculationBlocker[];
  messages: DemoCalculationMessage[];
  release(): void;
};

type DemoBattleSaveTestApi = {
  failSave: boolean;
  saves: string[];
};

type DemoInferenceWorker = {
  terminated: boolean;
  observations: string[];
  results: number;
  errors: number;
  resultObservationIds: string[] | null;
  candidates: number | null;
  retainedEvidence: boolean;
};

type DemoInferenceWorkerMode = "pass" | "fail" | "hold";

type DemoInferenceTestApi = {
  mode: DemoInferenceWorkerMode;
  workers: DemoInferenceWorker[];
  release(): void;
};

const damageRanges = (count: number) =>
  Array.from({ length: count }, () => /\d+–\d+/);

async function installDemoCalculationWorker(page: Page) {
  await page.addInitScript(() => {
    type Mode = "pass" | "fail" | "delay";
    type CurrentHp = { kind?: string; value?: unknown };
    type Blocker = "terminated" | "detached" | null;
    const NativeWorker = window.Worker;
    const api = {
      mode: "pass" as Mode,
      delayed: [] as {
        range: string | null;
        run: () => void;
        blocker: () => Blocker;
      }[],
      blockers(): Blocker[] {
        return this.delayed.map((entry) => entry.blocker());
      },
      messages: [] as DemoCalculationMessage[],
      release() {
        for (const entry of this.delayed.splice(0)) entry.run();
      },
    };
    Object.defineProperty(window, "__demoCalculation", { value: api });
    const hp = (state?: { currentHp?: CurrentHp }) =>
      state?.currentHp?.kind === "exact" &&
      typeof state.currentHp.value === "number"
        ? state.currentHp.value
        : null;
    class ControlledWorker extends NativeWorker {
      constructor(url: string | URL, options?: WorkerOptions) {
        super(url, options);
        if (
          !String(url).includes("worker-entry") ||
          String(url).includes("inference")
        )
          return;
        const listeners = new Set<EventListenerOrEventListenerObject>();
        const add = this.addEventListener.bind(this);
        const remove = this.removeEventListener.bind(this);
        const post = this.postMessage.bind(this);
        const terminate = this.terminate.bind(this);
        let terminated = false;
        this.addEventListener = ((
          type: string,
          listener: EventListenerOrEventListenerObject | null,
          options?: boolean | AddEventListenerOptions,
        ) => {
          if (type !== "message") {
            if (listener) add(type, listener, options);
            return;
          }
          if (listener) listeners.add(listener);
        }) as Worker["addEventListener"];
        this.removeEventListener = ((
          type: string,
          listener: EventListenerOrEventListenerObject | null,
          options?: boolean | EventListenerOptions,
        ) => {
          if (type === "message") {
            if (listener) listeners.delete(listener);
            return;
          }
          if (listener) remove(type, listener, options);
        }) as Worker["removeEventListener"];
        add(
          "message",
          (event) => {
            if (terminated) return;
            const data = (event as MessageEvent).data as {
              kind?: string;
              payload?: {
                distribution?: {
                  outcomes?: { damage: number; probability: number }[];
                };
              };
            };
            const recipients = Array.from(listeners);
            const blocker = (): Blocker =>
              terminated
                ? "terminated"
                : recipients.some((listener) => !listeners.has(listener))
                  ? "detached"
                  : null;
            const deliver = () => {
              if (terminated) return;
              for (const listener of recipients) {
                if (!listeners.has(listener)) continue;
                if (typeof listener === "function") listener.call(this, event);
                else listener.handleEvent(event);
              }
            };
            if (api.mode === "delay" && data?.kind === "result") {
              const outcomes = (data.payload?.distribution?.outcomes ?? [])
                .filter((outcome) => outcome.probability > 0)
                .map((outcome) => outcome.damage);
              api.delayed.push({
                range: outcomes.length
                  ? `${Math.min(...outcomes)}–${Math.max(...outcomes)}`
                  : null,
                run: deliver,
                blocker,
              });
              return;
            }
            deliver();
          },
          false,
        );
        this.postMessage = ((message: unknown) => {
          const request = message as {
            kind?: string;
            payload?: {
              weather?: string | null;
              attackerState?: { currentHp?: CurrentHp };
              defenderState?: { currentHp?: CurrentHp };
              attackerScreens?: { reflect?: boolean | null };
              defenderScreens?: { reflect?: boolean | null };
            };
          };
          if (request?.kind === "calculate") {
            const payload = request.payload;
            api.messages.push({
              weather: payload?.weather ?? null,
              attackerHp: hp(payload?.attackerState),
              defenderHp: hp(payload?.defenderState),
              attackerReflect: payload?.attackerScreens?.reflect ?? null,
              defenderReflect: payload?.defenderScreens?.reflect ?? null,
            });
            if (api.mode === "fail") {
              queueMicrotask(() => {
                if (!terminated) this.dispatchEvent(new Event("error"));
              });
              return;
            }
          }
          return post(message);
        }) as Worker["postMessage"];
        this.terminate = () => {
          terminated = true;
          listeners.clear();
          return terminate();
        };
      }
    }
    Object.defineProperty(window, "Worker", {
      value: ControlledWorker,
      configurable: true,
      writable: true,
    });
  });
}

async function setDemoCalculationWorkerMode(
  page: Page,
  mode: DemoCalculationWorkerMode,
) {
  await page.evaluate((nextMode) => {
    (
      window as unknown as { __demoCalculation: DemoCalculationTestApi }
    ).__demoCalculation.mode = nextMode;
  }, mode);
}

async function installDemoInferenceWorker(
  page: Page,
  initialMode: DemoInferenceWorkerMode = "pass",
) {
  await page.addInitScript((mode) => {
    const NativeWorker = window.Worker;
    const pending: (() => void)[] = [];
    const api: DemoInferenceTestApi = {
      mode,
      workers: [],
      release() {
        for (const send of pending.splice(0)) send();
      },
    };
    Object.defineProperty(window, "__demoInference", { value: api });
    class ObservedWorker extends NativeWorker {
      constructor(url: string | URL, options?: WorkerOptions) {
        super(url, options);
        if (!String(url).includes("inference")) return;
        const worker: DemoInferenceWorker = {
          terminated: false,
          observations: [],
          results: 0,
          errors: 0,
          resultObservationIds: null,
          candidates: null,
          retainedEvidence: false,
        };
        api.workers.push(worker);
        const post = this.postMessage.bind(this);
        const terminate = this.terminate.bind(this);
        this.postMessage = ((message: unknown) => {
          const request = message as {
            kind?: string;
            payload?: { observations?: { id?: string }[] };
          };
          if (request?.kind === "infer") {
            worker.observations.push(
              ...(request.payload?.observations ?? []).map(
                (observation) => observation.id ?? "",
              ),
            );
            if (api.mode === "fail") {
              queueMicrotask(() => {
                if (!worker.terminated) this.dispatchEvent(new Event("error"));
              });
              return;
            }
            if (api.mode === "hold") {
              pending.push(() => {
                if (!worker.terminated) post(message);
              });
              return;
            }
          }
          return post(message);
        }) as Worker["postMessage"];
        this.terminate = () => {
          worker.terminated = true;
          return terminate();
        };
        this.addEventListener("message", (event) => {
          const data = (event as MessageEvent).data as {
            kind?: string;
            payload?: {
              observationIds?: string[];
              candidates?: unknown[];
              evidence?: { observationId?: string; reason?: string }[];
            };
          };
          if (data?.kind === "result") {
            worker.results += 1;
            worker.resultObservationIds = data.payload?.observationIds ?? null;
            worker.candidates = data.payload?.candidates?.length ?? null;
            worker.retainedEvidence =
              data.payload?.evidence?.some(
                (entry) =>
                  entry.observationId ===
                    "11111111-1111-4111-8111-111111111111" &&
                  entry.reason === "unverified-observation",
              ) ?? false;
          } else if (data?.kind === "error") {
            worker.errors += 1;
          }
        });
      }
    }
    Object.defineProperty(window, "Worker", {
      value: ObservedWorker,
      configurable: true,
      writable: true,
    });
  }, initialMode);
}

async function setDemoInferenceWorkerMode(
  page: Page,
  mode: DemoInferenceWorkerMode,
) {
  await page.evaluate((nextMode) => {
    (
      window as unknown as { __demoInference: DemoInferenceTestApi }
    ).__demoInference.mode = nextMode;
  }, mode);
}

async function releaseDemoInferenceRequests(page: Page) {
  await page.evaluate(() => {
    (
      window as unknown as { __demoInference: DemoInferenceTestApi }
    ).__demoInference.release();
  });
}

async function demoInferenceWorkers(page: Page) {
  return page.evaluate(
    () =>
      (window as unknown as { __demoInference: DemoInferenceTestApi })
        .__demoInference.workers,
  );
}

async function demoCalculationMessages(page: Page) {
  return page.evaluate(
    () =>
      (window as unknown as { __demoCalculation: DemoCalculationTestApi })
        .__demoCalculation.messages,
  );
}

async function delayedDemoCalculationRanges(page: Page) {
  return page.evaluate(() =>
    (
      window as unknown as { __demoCalculation: DemoCalculationTestApi }
    ).__demoCalculation.delayed.map((entry) => entry.range),
  );
}

async function releaseDemoCalculationResults(page: Page) {
  await page.evaluate(() => {
    (
      window as unknown as { __demoCalculation: DemoCalculationTestApi }
    ).__demoCalculation.release();
  });
}

async function delayedDemoCalculationBlockers(page: Page) {
  return page.evaluate(() =>
    (
      window as unknown as { __demoCalculation: DemoCalculationTestApi }
    ).__demoCalculation.blockers(),
  );
}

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

async function seedNormalStorage(page: Page) {
  const seedUrl = new URL("__normal-storage__", process.env.PC_DEV_URL).href;
  await page.route(seedUrl, (route) =>
    route.fulfill({ contentType: "text/html", body: "<!doctype html>" }),
  );
  await page.goto(seedUrl);
  await page.evaluate(async (seed) => {
    for (const [key, value] of Object.entries(seed.localStorage))
      localStorage.setItem(key, value);
    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(
        seed.indexedDB.name,
        seed.indexedDB.version,
      );
      request.onupgradeneeded = () => {
        if (!request.result.objectStoreNames.contains(seed.indexedDB.store))
          request.result.createObjectStore(seed.indexedDB.store, {
            keyPath: "id",
          });
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    try {
      await new Promise<void>((resolve, reject) => {
        const transaction = database.transaction(
          seed.indexedDB.store,
          "readwrite",
        );
        transaction
          .objectStore(seed.indexedDB.store)
          .put(seed.indexedDB.record);
        transaction.oncomplete = () => resolve();
        transaction.onerror = transaction.onabort = () =>
          reject(transaction.error);
      });
    } finally {
      database.close();
    }
  }, normalStorageSeed);
  await page.unroute(seedUrl);
}

async function storageSnapshot(page: Page) {
  return page.evaluate(async () => {
    const localEntries: [string, string | null][] = [];
    for (let index = 0; index < localStorage.length; index++) {
      const key = localStorage.key(index);
      if (key !== null) localEntries.push([key, localStorage.getItem(key)]);
    }
    localEntries.sort(([left], [right]) => left.localeCompare(right));
    const names = (await indexedDB.databases())
      .flatMap((database) =>
        typeof database.name === "string" ? [database.name] : [],
      )
      .sort();
    const indexedDBEntries: {
      name: string;
      version: number;
      stores: Record<string, unknown[]>;
    }[] = [];
    for (const name of names) {
      const database = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open(name);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      try {
        const stores: Record<string, unknown[]> = {};
        for (const store of Array.from(database.objectStoreNames).sort()) {
          stores[store] = await new Promise<unknown[]>((resolve, reject) => {
            const request = database
              .transaction(store, "readonly")
              .objectStore(store)
              .getAll();
            request.onsuccess = () => resolve(request.result);
            request.onerror = () => reject(request.error);
          });
        }
        indexedDBEntries.push({
          name: database.name,
          version: database.version,
          stores,
        });
      } finally {
        database.close();
      }
    }
    return {
      localStorage: Object.fromEntries(localEntries),
      indexedDB: indexedDBEntries,
    };
  });
}

async function expectFixedImages(page: Page, required = true) {
  const sources = await page
    .locator("img")
    .evaluateAll((images) =>
      images.map((image) => image.getAttribute("src") ?? ""),
    );
  if (required) expect(sources.length).toBeGreaterThan(0);
  expect(sources.filter((source) => !fixedImageUrls.has(source))).toEqual([]);
}

async function installDemoBattleSaveController(page: Page) {
  await page.addInitScript(() => {
    Object.defineProperty(window, "__demoBattleSave", {
      value: { failSave: false, saves: [] as string[] },
    });
  });
  await page.route("**/src/demo/battles.ts*", (route) => {
    if (new URL(route.request().url()).searchParams.has("original"))
      return route.continue();
    return route.fulfill({
      contentType: "text/javascript",
      body: `
        import { createDemoBattleStore as createOriginalDemoBattleStore } from "/src/demo/battles.ts?original";
        export * from "/src/demo/battles.ts?original";
        export async function createDemoBattleStore() {
          const store = await createOriginalDemoBattleStore();
          return {
            ...store,
            async save(...args) {
              const state = Reflect.get(window, "__demoBattleSave");
              if (state.failSave) {
                state.saves.push(args[0]);
                throw new Error("forced demo save failure");
              }
              const result = await store.save(...args);
              state.saves.push(args[0]);
              return result;
            },
          };
        }
      `,
    });
  });
}

async function setDemoBattleSaveFailure(page: Page, failSave: boolean) {
  await page.evaluate((next) => {
    (
      window as unknown as { __demoBattleSave: DemoBattleSaveTestApi }
    ).__demoBattleSave.failSave = next;
  }, failSave);
}

async function demoBattleSaveCount(page: Page) {
  return page.evaluate(
    () =>
      (window as unknown as { __demoBattleSave: DemoBattleSaveTestApi })
        .__demoBattleSave.saves.length,
  );
}

for (const [name, fail] of cases) {
  test(`開発用デモは通常起動から独立する（${name}）`, async ({ page }) => {
    await mockPokemonImages(page);
    const requests: string[] = [];
    page.on("request", (request) =>
      requests.push(new URL(request.url()).pathname),
    );
    if (fail === "start")
      await page.route("**/src/demo/start.ts*", (route) => route.abort());
    if (fail === "data")
      await page.route("**/src/demo/data.ts*", (route) =>
        route.fulfill({
          contentType: "text/javascript",
          body: 'export const createDemoData = () => Promise.reject(new Error("invalid demo data"));',
        }),
      );
    if (fail === "battles")
      await page.route("**/src/demo/battles.ts*", (route) =>
        route.fulfill({
          contentType: "text/javascript",
          body: 'export const createDemoBattleStore = () => Promise.reject(new Error("invalid demo battles"));',
        }),
      );
    if (fail === "catalog")
      await page.route("**/src/demo/catalog.ts*", (route) => {
        if (new URL(route.request().url()).searchParams.has("original"))
          return route.continue();
        return route.fulfill({
          contentType: "text/javascript",
          body: `
            export * from "/src/demo/catalog.ts?original";
            export const createDemoBattleCatalog = () => {
              Reflect.set(window, "demoCreateBattleCatalogCalled", true);
              return Promise.reject(new Error("invalid demo catalog"));
            };
          `,
        });
      });
    await page.goto(new URL("demo.html", process.env.PC_DEV_URL).href);
    const workspace = page.getByRole("region", {
      name: "対戦ワークスペース",
      exact: true,
    });
    if (fail) {
      await expect(page.locator("main#demo[role=status]")).toHaveText(
        "デモを開始できませんでした。",
      );
      await expect(workspace).toHaveCount(0);
    } else {
      await expect(workspace).toBeVisible();
      await expect(workspace).toContainText(
        "手動編集をメモリ内のデモ記録へ保存します。デモ終了時に破棄されます。",
      );
      await expect(
        workspace.getByLabel("最大HP", { exact: true }).first(),
      ).toBeEnabled();
      await expect(workspace).toContainText("ガブリアス");
      await expect(workspace).toContainText("ウォッシュロトム");
      const sources = (name: string) =>
        workspace
          .getByRole("region", { name, exact: true })
          .locator("img")
          .evaluateAll((images) =>
            images.map((image) => image.getAttribute("src")),
          );
      expect(await sources("自分の6枠")).toEqual(
        Array(3).fill([garchompIcon, rotomWashIcon]).flat(),
      );
      expect(await sources("相手の6枠")).toEqual([rotomWashIcon, garchompIcon]);
      expect(await sources("実際の場")).toEqual([
        garchompArtwork,
        rotomWashArtwork,
      ]);
    }
    if (fail !== "start") expect(requests).toContain("/src/demo/start.ts");
    if (fail === "battles") expect(requests).toContain("/src/demo/battles.ts");
    if (fail === "catalog") {
      expect(requests).toContain("/src/demo/catalog.ts");
      expect(
        await page.evaluate(() =>
          Reflect.get(window, "demoCreateBattleCatalogCalled"),
        ),
      ).toBe(true);
    }
    expect(
      requests.filter((path) =>
        /^\/(api\/|src\/(main|shellGate)\.|sw\.js)/.test(path),
      ),
    ).toEqual([]);
  });
}

test("開発用デモは画像通信失敗時も名前と代替表示を残す", async ({ page }) => {
  await page.route(
    "https://raw.githubusercontent.com/PokeAPI/sprites/**",
    (route) => route.abort(),
  );
  await page.goto(new URL("demo.html", process.env.PC_DEV_URL).href);
  const workspace = page.getByRole("region", {
    name: "対戦ワークスペース",
    exact: true,
  });
  await expect(workspace).toContainText("ガブリアス");
  await expect(workspace).toContainText("ウォッシュロトム");
  for (const frame of await workspace.locator(".pokemon-frame").all())
    await frame.scrollIntoViewIfNeeded();
  await expect(
    workspace.getByText("画像を表示できません", { exact: true }),
  ).toHaveCount(10);
  await expect(workspace.locator("img")).toHaveCount(0);
});

test("通常起動と本番の配信物にデモを含めない", async ({ page }) => {
  await page.route("**/api/me", (route) =>
    route.fulfill({ status: 401, json: {} }),
  );
  const main = page.waitForRequest("**/src/main.tsx*");
  await page.goto(new URL("/", process.env.PC_DEV_URL).href);
  await main;
  await expect(
    page.getByRole("button", { name: "Discordでログイン", exact: true }),
  ).toBeVisible();
  await expect(page.getByText(label)).toHaveCount(0);
  await expect(page.getByText("ガブリアス")).toHaveCount(0);
  await expect(page.getByText("ウォッシュロトム")).toHaveCount(0);
  await expect(page.locator('a[href*="demo.html"]')).toHaveCount(0);
  const dist = "apps/web/dist";
  const files = readdirSync(dist, { recursive: true, withFileTypes: true })
    .filter((file) => file.isFile())
    .map((file) => join(file.parentPath, file.name));
  expect(files).toContain(join(dist, "sw.js"));
  expect(files).toContain(join(dist, "index.html"));
  for (const file of files) {
    expect(file).not.toMatch(/(?:^|\/)demo(?:[./-]|$)/i);
    if (/\.(js|html|json|webmanifest|css)$/.test(file)) {
      const content = readFileSync(file, "utf8");
      expect(
        content.includes(label) ||
          content.includes("demo.html") ||
          content.includes("src/demo/") ||
          content.includes("3体を選出してください。") ||
          content.includes("syntheticdemo") ||
          content.includes(battleId),
        file,
      ).toBe(false);
    }
  }
  const manifestFile = join(dist, ".vite/manifest.json");
  expect(files).toContain(manifestFile);
  const manifest = JSON.parse(readFileSync(manifestFile, "utf8"));
  expect(JSON.stringify(manifest)).not.toMatch(/demo/i);
  const sw = readFileSync(join(dist, "sw.js"), "utf8");
  const assetsMatch = sw.match(/^const ASSETS=(\[[^\n]*\]);$/m);
  const assetsSource = assetsMatch?.[1];
  if (!assetsSource) throw new Error("Missing service worker ASSETS");
  const assets = JSON.parse(assetsSource) as string[];
  expect(assets.length).toBeGreaterThan(0);
  expect(assets.filter((asset) => /demo/i.test(asset))).toEqual([]);
});

test("開発用デモの選出画面で6枠から3体を順に選び、開始する", async ({
  page,
}) => {
  await mockPokemonImages(page);
  await page.goto(new URL("demo.html", process.env.PC_DEV_URL).href);
  const workspace = page.getByRole("region", {
    name: "対戦ワークスペース",
    exact: true,
  });
  await expect(workspace).toContainText("対戦状況: 対戦中");
  await page
    .getByRole("button", { name: "デモの保存対戦を表示", exact: true })
    .click();
  const saved = page.getByRole("combobox", {
    name: "デモの保存対戦",
    exact: true,
  });
  const preparing = saved.locator("option").filter({ hasText: "選出中" });
  await saved.selectOption(await preparing.getAttribute("value"));
  await page.getByRole("button", { name: "開く", exact: true }).click();

  const own = page.getByRole("region", { name: "自分の6枠", exact: true });
  await expect(own).toBeVisible();
  await expect(workspace).toContainText("対戦状況: 選出中");
  const selects = own.getByRole("combobox", { name: "選出", exact: true });
  await expect(selects).toHaveCount(6);
  const start = page.getByRole("button", { name: "対戦開始", exact: true });
  await expect(start).toBeDisabled();

  await selects.nth(2).selectOption("selected");
  await selects.nth(0).selectOption("selected");
  await expect(start).toBeDisabled();
  await selects.nth(4).selectOption("selected");
  await expect(start).toBeEnabled();
  await expect(selects.nth(1)).toBeDisabled();
  await expect(own.locator("fieldset").nth(2)).toContainText("選出順: 1番目");
  await expect(own.locator("fieldset").nth(0)).toContainText("選出順: 2番目");
  await expect(own.locator("fieldset").nth(4)).toContainText("選出順: 3番目");

  const opponent = page.getByRole("region", { name: "相手の6枠", exact: true });
  const opponentSlot1 = opponent.getByRole("combobox", {
    name: "相手枠1",
    exact: true,
  });
  const opponentSpecies = await opponentSlot1.inputValue();
  await opponentSlot1.selectOption("");
  await expect(start).toBeDisabled();
  await expect(workspace).toContainText("相手を1体以上入力してください。");
  await expect(selects.nth(2)).toHaveValue("selected");
  await expect(selects.nth(0)).toHaveValue("selected");
  await expect(selects.nth(4)).toHaveValue("selected");
  await opponentSlot1.selectOption(opponentSpecies);
  await expect(start).toBeEnabled();

  await selects.nth(0).selectOption("not-selected");
  await expect(start).toBeDisabled();
  await expect(own.locator("fieldset").nth(4)).toContainText("選出順: 2番目");
  await selects.nth(1).selectOption("selected");
  await expect(start).toBeEnabled();
  await start.click();
  await expect(workspace).toContainText("対戦状況: 対戦中");
});

test("開発用デモの選出を保って開始し、開始保存の連打と失敗からの再試行を扱う", async ({
  page,
}) => {
  await mockPokemonImages(page);
  await installDemoBattleSaveController(page);
  await page.goto(new URL("demo.html", process.env.PC_DEV_URL).href);
  const workspace = page.getByRole("region", {
    name: "対戦ワークスペース",
    exact: true,
  });
  await expect(workspace).toContainText("対戦状況: 対戦中");
  await page
    .getByRole("button", { name: "デモの保存対戦を表示", exact: true })
    .click();
  const saved = page.getByRole("combobox", {
    name: "デモの保存対戦",
    exact: true,
  });
  const preparing = saved.locator("option").filter({ hasText: "選出中" });
  await saved.selectOption(await preparing.getAttribute("value"));
  await page.getByRole("button", { name: "開く", exact: true }).click();

  const editor = workspace.getByRole("region", {
    name: "対戦編集",
    exact: true,
  });
  await expect(editor).toHaveAttribute("data-phase", "preparing");
  const own = workspace.getByRole("region", {
    name: "自分の6枠",
    exact: true,
  });
  const selects = own.getByRole("combobox", { name: "選出", exact: true });
  await selects.nth(1).selectOption("selected");
  await selects.nth(0).selectOption("selected");
  await selects.nth(4).selectOption("selected");
  await expect(own.locator("fieldset").nth(1)).toContainText("選出順: 1番目");
  await expect(own.locator("fieldset").nth(0)).toContainText("選出順: 2番目");
  await expect(own.locator("fieldset").nth(4)).toContainText("選出順: 3番目");
  await expect.poll(() => demoBattleSaveCount(page)).toBe(3);

  const opponent = workspace.getByRole("region", {
    name: "相手の6枠",
    exact: true,
  });
  const opponentSlots = opponent.getByRole("combobox", {
    name: /^相手枠[1-6]$/,
  });
  const opponentValues = () =>
    opponentSlots.evaluateAll((elements) =>
      elements.map((element) => (element as HTMLSelectElement).value),
    );
  const expectedOpponentValues = await opponentValues();
  expect(expectedOpponentValues[0]).not.toBe("");

  const start = workspace.getByRole("button", {
    name: "対戦開始",
    exact: true,
  });
  await setDemoBattleSaveFailure(page, true);
  await start.click();
  const failureMessage = workspace.getByText(
    "操作・保存に失敗しました。未保存の入力は画面に保持しています。保存対戦ID・合法性・デモ記録の競合を確認してください。",
    { exact: true },
  );
  await expect(failureMessage).toBeVisible();
  await expect.poll(() => demoBattleSaveCount(page)).toBe(4);
  await expect(editor).toHaveAttribute("data-phase", "preparing");
  await expect(workspace).toContainText("対戦状況: 選出中");
  await expect(start).toBeEnabled();
  await expect(selects.nth(1)).toHaveValue("selected");
  await expect(selects.nth(0)).toHaveValue("selected");
  await expect(selects.nth(4)).toHaveValue("selected");
  await expect(own.locator("fieldset").nth(1)).toContainText("選出順: 1番目");
  await expect(own.locator("fieldset").nth(0)).toContainText("選出順: 2番目");
  await expect(own.locator("fieldset").nth(4)).toContainText("選出順: 3番目");
  expect(await opponentValues()).toEqual(expectedOpponentValues);

  await setDemoBattleSaveFailure(page, false);
  await start.evaluate((button) => {
    (button as HTMLButtonElement).click();
    (button as HTMLButtonElement).click();
  });
  await expect(editor).toHaveAttribute("data-phase", "active");
  await expect(workspace).toContainText("対戦状況: 対戦中");
  await expect.poll(() => demoBattleSaveCount(page)).toBe(5);
  await expect(start).toBeDisabled();
  await expect(selects.nth(1)).toHaveValue("selected");
  await expect(selects.nth(0)).toHaveValue("selected");
  await expect(selects.nth(4)).toHaveValue("selected");
  const orders = own.getByRole("combobox", {
    name: "選出順",
    exact: true,
  });
  await expect(orders.nth(1)).toHaveValue("1");
  await expect(orders.nth(0)).toHaveValue("2");
  await expect(orders.nth(4)).toHaveValue("3");
  expect(await opponentValues()).toEqual(expectedOpponentValues);
  const actualField = workspace.getByRole("region", {
    name: "実際の場",
    exact: true,
  });
  await expect(actualField.locator(".battle-side-own img")).toHaveAttribute(
    "src",
    rotomWashArtwork,
  );

  expect(
    await page.evaluate(async () => ({
      localStorage: localStorage.length,
      indexedDB: (await indexedDB.databases()).length,
    })),
  ).toEqual({ localStorage: 0, indexedDB: 0 });
});

test("開発用デモの合成観測を既定の推定Workerへ渡し、候補・根拠表示と切替・リセット後の新結果を確認する", async ({
  page,
}) => {
  await installDemoInferenceWorker(page);
  await mockPokemonImages(page);
  const apiRequests: string[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.pathname.startsWith("/api/"))
      apiRequests.push(`${url.pathname}${url.search}`);
  });
  await page.goto(new URL("demo.html", process.env.PC_DEV_URL).href);
  await expect(
    page.getByRole("region", { name: "対戦ワークスペース", exact: true }),
  ).toBeVisible();
  const inference = page.getByRole("region", {
    name: "相手の型推定と判明済みの情報",
    exact: true,
  });
  await expect
    .poll(
      async () => (await demoInferenceWorkers(page))[0]?.resultObservationIds,
    )
    .toEqual(["11111111-1111-4111-8111-111111111111"]);
  const first = (await demoInferenceWorkers(page))[0];
  if (!first) throw new Error("Missing first inference worker");
  expect(first.observations).toEqual(["11111111-1111-4111-8111-111111111111"]);
  expect(first.results).toBeGreaterThan(0);
  expect(first.errors).toBe(0);
  expect(first.candidates).toBeGreaterThan(0);
  expect(first.retainedEvidence).toBe(true);
  const candidates = inference.locator(".battle-inference-candidate");
  await expect(candidates.first()).toBeVisible();
  await expect(candidates.first()).toContainText("ガブリアス");
  await expect(inference.getByText(/環境参照なし/)).toBeVisible();
  const evidenceSummary = inference.getByText(
    "観測ごとの適用根拠・未検証状態",
    { exact: true },
  );
  const evidence = inference.getByText(/不適用、観測が未検証/).first();
  await evidenceSummary.click();
  await expect(evidence).toBeVisible();

  await setDemoInferenceWorkerMode(page, "hold");
  await page.getByRole("button", { name: "終盤", exact: true }).click();
  await expect
    .poll(async () => (await demoInferenceWorkers(page)).length)
    .toBe(2);
  expect((await demoInferenceWorkers(page))[0]?.terminated).toBe(true);
  await expect
    .poll(
      async () => (await demoInferenceWorkers(page))[1]?.observations.length,
    )
    .toBeGreaterThan(0);
  expect((await demoInferenceWorkers(page))[1]?.results).toBe(0);
  await expect(
    inference.getByText("推定結果を読み込み中です。", { exact: true }),
  ).toBeVisible();
  await expect(candidates).toHaveCount(0);
  await expect(inference.getByText(/不適用、観測が未検証/)).toHaveCount(0);

  await setDemoInferenceWorkerMode(page, "pass");
  await page.getByRole("button", { name: "対戦中", exact: true }).click();
  await expect
    .poll(async () => (await demoInferenceWorkers(page)).length)
    .toBe(3);
  expect((await demoInferenceWorkers(page))[1]?.terminated).toBe(true);
  await expect
    .poll(
      async () => (await demoInferenceWorkers(page))[2]?.resultObservationIds,
    )
    .toEqual(["11111111-1111-4111-8111-111111111111"]);
  await releaseDemoInferenceRequests(page);
  expect((await demoInferenceWorkers(page))[1]?.results).toBe(0);
  await expect(candidates.first()).toBeVisible();
  await evidenceSummary.click();
  await expect(evidence).toBeVisible();

  await setDemoInferenceWorkerMode(page, "hold");
  await page.getByRole("button", { name: "リセット", exact: true }).click();
  await expect
    .poll(async () => (await demoInferenceWorkers(page)).length)
    .toBe(4);
  expect((await demoInferenceWorkers(page))[2]?.terminated).toBe(true);
  expect((await demoInferenceWorkers(page))[3]?.results).toBe(0);
  await expect
    .poll(
      async () => (await demoInferenceWorkers(page))[3]?.observations.length,
    )
    .toBeGreaterThan(0);
  await expect(
    inference.getByText("推定結果を読み込み中です。", { exact: true }),
  ).toBeVisible();
  await expect(candidates).toHaveCount(0);
  await expect(inference.getByText(/不適用、観測が未検証/)).toHaveCount(0);

  await setDemoInferenceWorkerMode(page, "pass");
  await page.getByRole("button", { name: "リセット", exact: true }).click();
  await expect
    .poll(async () => (await demoInferenceWorkers(page)).length)
    .toBe(5);
  expect((await demoInferenceWorkers(page))[3]?.terminated).toBe(true);
  await expect
    .poll(
      async () => (await demoInferenceWorkers(page))[4]?.resultObservationIds,
    )
    .toEqual(["11111111-1111-4111-8111-111111111111"]);
  await releaseDemoInferenceRequests(page);
  expect((await demoInferenceWorkers(page))[3]?.results).toBe(0);
  const last = (await demoInferenceWorkers(page))[4];
  if (!last) throw new Error("Missing last inference worker");
  expect(last.observations).toEqual(["11111111-1111-4111-8111-111111111111"]);
  await expect(candidates.first()).toBeVisible();
  await evidenceSummary.click();
  await expect(evidence).toBeVisible();
  expect(apiRequests).toEqual([]);
});

test("開発用デモは推定Worker失敗時にunavailableと再確認を表示する", async ({
  page,
}) => {
  await installDemoInferenceWorker(page, "fail");
  await mockPokemonImages(page);
  await page.goto(new URL("demo.html", process.env.PC_DEV_URL).href);

  const inference = page.getByRole("region", {
    name: "相手の型推定と判明済みの情報",
    exact: true,
  });
  await expect(
    inference.getByText(
      "未保存、期限切れ、または取得できませんでした。再確認してください。",
      { exact: true },
    ),
  ).toBeVisible();
  await expect(
    inference.getByRole("button", { name: "再確認", exact: true }),
  ).toBeEnabled();
  await expect
    .poll(async () => (await demoInferenceWorkers(page))[0]?.terminated)
    .toBe(true);
  await setDemoInferenceWorkerMode(page, "pass");
  await inference.getByRole("button", { name: "再確認", exact: true }).click();
  await expect
    .poll(
      async () => (await demoInferenceWorkers(page))[1]?.resultObservationIds,
    )
    .toEqual(["11111111-1111-4111-8111-111111111111"]);
  await expect(
    inference.locator(".battle-inference-candidate").first(),
  ).toBeVisible();
});

test("開発用デモの双方の技と対象を既定の計算Workerで再計算する", async ({
  page,
}) => {
  const workers: string[] = [];
  page.on("worker", (worker) => workers.push(worker.url()));
  await mockPokemonImages(page);
  await page.goto(new URL("demo.html", process.env.PC_DEV_URL).href);
  const workspace = page.getByRole("region", {
    name: "対戦ワークスペース",
    exact: true,
  });
  const targets = workspace.getByRole("region", {
    name: "計算対象",
    exact: true,
  });
  const actual = targets.getByRole("region", {
    name: "実際の状態で計算",
    exact: true,
  });
  const rows = actual.locator("tbody tr");
  const names = rows.locator("td:nth-child(2)");
  const damages = rows.locator("td:last-child");
  const calculationWorkers = () =>
    workers.filter(
      (url) => url.includes("worker-entry") && !url.includes("inference"),
    ).length;

  await expect(rows).toHaveCount(8);
  await expect(damages).toHaveText(damageRanges(8));
  await expect.poll(calculationWorkers).toBe(1);
  await expect(names).toHaveText([
    "試験技一",
    "試験技一",
    "試験技二",
    "試験技二",
    "試験技一",
    "試験技一",
    "試験技二",
    "試験技二",
  ]);
  expect(await damages.nth(0).textContent()).not.toBe(
    await damages.nth(2).textContent(),
  );
  expect(await damages.nth(4).textContent()).not.toBe(
    await damages.nth(6).textContent(),
  );
  const initialOwn = await damages.nth(2).textContent();
  const initialOpponent = await damages.nth(6).textContent();

  await targets
    .getByRole("button", { name: "2: ウォッシュロトム", exact: true })
    .click();
  await expect(rows).toHaveCount(6);
  await expect(names).toHaveText([
    "試験技二",
    "試験技二",
    "試験技一",
    "試験技一",
    "試験技二",
    "試験技二",
  ]);
  await expect(damages).toHaveText(damageRanges(6));
  await expect.poll(calculationWorkers).toBe(2);
  await expect(damages.nth(0)).not.toHaveText(initialOwn ?? "");
  await expect(damages.nth(4)).not.toHaveText(initialOpponent ?? "");

  const switchedOpponent = await damages.nth(4).textContent();
  await targets
    .getByRole("button", { name: "2: ガブリアス", exact: true })
    .click();
  await expect(rows).toHaveCount(4);
  await expect(names).toHaveText([
    "試験技二",
    "試験技二",
    "試験技二",
    "試験技二",
  ]);
  await expect(damages).toHaveText(damageRanges(4));
  await expect.poll(calculationWorkers).toBe(3);
  await expect(damages.nth(2)).not.toHaveText(switchedOpponent ?? "");

  await targets.getByLabel("相手の全習得技を展開（未対応技も表示）").check();
  await expect(rows).toHaveCount(6);
  await expect(names).toHaveText([
    "試験技二",
    "試験技二",
    "試験技二",
    "試験技二",
    "試験技一",
    "試験技一",
  ]);
  await expect(damages).toHaveText(damageRanges(6));
  await expect.poll(calculationWorkers).toBe(4);
  expect(await damages.nth(2).textContent()).not.toBe(
    await damages.nth(4).textContent(),
  );
});

test("開発用デモの場面を切り替え、対象と計算結果を混在させず旧応答を採用しない", async ({
  page,
}) => {
  await mockPokemonImages(page);
  const apiRequests: string[] = [];
  await page.route("**/api/**", (route) => {
    apiRequests.push(route.request().url());
    return route.abort();
  });
  await installDemoCalculationWorker(page);
  await page.goto(new URL("demo.html", process.env.PC_DEV_URL).href);

  const scene = page.getByRole("group", { name: "デモ場面", exact: true });
  const activeScene = scene.getByRole("button", {
    name: "対戦中",
    exact: true,
  });
  const preparingScene = scene.getByRole("button", {
    name: "選出前",
    exact: true,
  });
  const lateScene = scene.getByRole("button", { name: "終盤", exact: true });
  const workspace = page.getByRole("region", {
    name: "対戦ワークスペース",
    exact: true,
  });
  const editor = workspace.getByRole("region", {
    name: "対戦編集",
    exact: true,
  });
  const ownState = workspace.getByRole("group", {
    name: "自分の枠1：ガブリアス",
    exact: true,
  });
  const opponentState = workspace.getByRole("group", {
    name: "相手の枠1：ウォッシュロトム",
    exact: true,
  });
  const preparingOwnState = workspace.getByRole("group", {
    name: "自分の枠1：ガブリアス",
    exact: true,
    includeHidden: true,
  });
  const preparingOpponentState = workspace.getByRole("group", {
    name: "相手の枠1：ウォッシュロトム",
    exact: true,
    includeHidden: true,
  });
  const targets = workspace.getByRole("region", {
    name: "計算対象",
    exact: true,
  });
  const ownTargets = targets.getByRole("group", {
    name: "自分の計算対象",
    exact: true,
  });
  const opponentTargets = targets.getByRole("group", {
    name: "相手の計算対象",
    exact: true,
  });
  const actual = workspace.getByRole("region", {
    name: "実際の状態で計算",
    exact: true,
  });
  const rows = actual.locator("tbody tr");
  const damages = rows.locator("td:last-child");
  const ownLead = ownTargets.getByRole("button", {
    name: "1: ガブリアス（先発）",
    exact: true,
  });
  const ownSecond = ownTargets.getByRole("button", {
    name: "2: ウォッシュロトム",
    exact: true,
  });
  const opponentLead = opponentTargets.getByRole("button", {
    name: "1: ウォッシュロトム（先発）",
    exact: true,
  });
  const opponentSecond = opponentTargets.getByRole("button", {
    name: "2: ガブリアス",
    exact: true,
  });

  await expect(activeScene).toHaveAttribute("aria-pressed", "true");
  await expect(editor).toHaveAttribute("data-phase", "active");
  await expect(
    workspace.getByText("対戦状況: 対戦中", { exact: true }),
  ).toBeVisible();
  await expect(ownState.getByLabel("正確HP", { exact: true })).toHaveValue(
    "155",
  );
  await expect(opponentState.getByLabel("正確HP", { exact: true })).toHaveValue(
    "155",
  );
  await expect(ownLead).toHaveAttribute("aria-pressed", "true");
  await expect(opponentLead).toHaveAttribute("aria-pressed", "true");
  await expect(rows).toHaveCount(8);
  await expect(damages).toHaveText(damageRanges(8));
  const sides = rows.locator("td:first-child");
  await expect(sides.filter({ hasText: "与ダメージ" })).toHaveCount(4);
  await expect(sides.filter({ hasText: "被ダメージ" })).toHaveCount(4);

  await preparingScene.click();
  await expect(preparingScene).toHaveAttribute("aria-pressed", "true");
  await expect(editor).toHaveAttribute("data-phase", "preparing");
  await expect(
    workspace.getByText("対戦状況: 選出中", { exact: true }),
  ).toBeVisible();
  await expect(
    preparingOwnState.getByLabel("最大HP", { exact: true }),
  ).toHaveValue("");
  await expect(
    preparingOwnState.getByLabel("正確HP", { exact: true }),
  ).toHaveValue("");
  await expect(
    preparingOpponentState.getByLabel("最大HP", { exact: true }),
  ).toHaveValue("");
  await expect(
    preparingOpponentState.getByLabel("正確HP", { exact: true }),
  ).toHaveValue("");
  await expect(targets.locator('button[aria-pressed="true"]')).toHaveCount(0);
  await expect(actual).toBeHidden();

  await lateScene.click();
  await expect(lateScene).toHaveAttribute("aria-pressed", "true");
  await expect(editor).toHaveAttribute("data-phase", "active");
  await expect(ownState.getByLabel("正確HP", { exact: true })).toHaveValue(
    "31",
  );
  await expect(opponentState.getByLabel("正確HP", { exact: true })).toHaveValue(
    "47",
  );
  await expect(ownLead).toHaveAttribute("aria-pressed", "true");
  await expect(opponentLead).toHaveAttribute("aria-pressed", "true");
  await expect(targets.locator('button[aria-pressed="true"]')).toHaveCount(2);
  await expect(rows).toHaveCount(8);
  await expect(damages).toHaveText(damageRanges(8));

  await activeScene.click();
  await expect(ownState.getByLabel("正確HP", { exact: true })).toHaveValue(
    "155",
  );
  await expect(opponentState.getByLabel("正確HP", { exact: true })).toHaveValue(
    "155",
  );
  await ownSecond.click();
  await opponentSecond.click();
  await expect(ownSecond).toHaveAttribute("aria-pressed", "true");
  await expect(opponentSecond).toHaveAttribute("aria-pressed", "true");
  await expect(rows).toHaveCount(4);
  await expect(damages).toHaveText(damageRanges(4));

  await setDemoCalculationWorkerMode(page, "delay");
  await workspace.getByLabel("仮定の持ち物", { exact: true }).selectOption("");
  await expect(actual.getByText("計算中", { exact: true })).toBeVisible();
  await expect
    .poll(async () => (await delayedDemoCalculationRanges(page)).length)
    .toBe(1);

  await setDemoCalculationWorkerMode(page, "pass");
  await lateScene.click();
  await expect(editor).toHaveAttribute("data-phase", "active");
  await expect(ownState.getByLabel("正確HP", { exact: true })).toHaveValue(
    "31",
  );
  await expect(opponentState.getByLabel("正確HP", { exact: true })).toHaveValue(
    "47",
  );
  await expect(ownLead).toHaveAttribute("aria-pressed", "true");
  await expect(opponentLead).toHaveAttribute("aria-pressed", "true");
  await expect(ownSecond).not.toHaveAttribute("aria-pressed", "true");
  await expect(targets.locator('button[aria-pressed="true"]')).toHaveCount(2);
  await expect(rows).toHaveCount(8);
  await expect(damages).toHaveText(damageRanges(8));
  await expect
    .poll(async () => (await delayedDemoCalculationBlockers(page))[0] ?? null)
    .toMatch(/^(terminated|detached)$/);
  const lateDamages = await damages.allTextContents();
  await releaseDemoCalculationResults(page);
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        requestAnimationFrame(() => resolve());
      }),
  );
  await expect(damages).toHaveText(lateDamages);

  await preparingScene.click();
  await expect(editor).toHaveAttribute("data-phase", "preparing");
  await expect(
    workspace.getByText("対戦状況: 選出中", { exact: true }),
  ).toBeVisible();
  await expect(
    preparingOwnState.getByLabel("正確HP", { exact: true }),
  ).toHaveValue("");
  await expect(
    preparingOpponentState.getByLabel("正確HP", { exact: true }),
  ).toHaveValue("");
  await expect(targets.locator('button[aria-pressed="true"]')).toHaveCount(0);
  await expect(actual).toBeHidden();
  expect(apiRequests).toEqual([]);
  expect(
    await page.evaluate(async () => ({
      localStorage: localStorage.length,
      indexedDB: (await indexedDB.databases()).length,
    })),
  ).toEqual({ localStorage: 0, indexedDB: 0 });
});

test("開発用デモの選出開始後も場面を往復して保存済みの対戦を開ける", async ({
  page,
}) => {
  await mockPokemonImages(page);
  await page.goto(new URL("demo.html", process.env.PC_DEV_URL).href);

  const scene = page.getByRole("group", { name: "デモ場面", exact: true });
  const activeScene = scene.getByRole("button", {
    name: "対戦中",
    exact: true,
  });
  const preparingScene = scene.getByRole("button", {
    name: "選出前",
    exact: true,
  });
  const lateScene = scene.getByRole("button", { name: "終盤", exact: true });
  const workspace = page.getByRole("region", {
    name: "対戦ワークスペース",
    exact: true,
  });
  const editor = workspace.getByRole("region", {
    name: "対戦編集",
    exact: true,
  });

  await page
    .getByRole("button", { name: "デモの保存対戦を表示", exact: true })
    .click();
  const saved = page.getByRole("combobox", {
    name: "デモの保存対戦",
    exact: true,
  });
  const preparing = saved.locator("option").filter({ hasText: "選出中" });
  await saved.selectOption(await preparing.getAttribute("value"));
  await page.getByRole("button", { name: "開く", exact: true }).click();
  await expect(editor).toHaveAttribute("data-phase", "preparing");
  await expect(preparingScene).toHaveAttribute("aria-pressed", "true");
  await expect(activeScene).toHaveAttribute("aria-pressed", "false");

  await activeScene.click();
  await expect(activeScene).toHaveAttribute("aria-pressed", "true");
  await expect(editor).toHaveAttribute("data-phase", "active");
  await expect(
    workspace.getByText("対戦状況: 対戦中", { exact: true }),
  ).toBeVisible();

  await preparingScene.click();
  await expect(editor).toHaveAttribute("data-phase", "preparing");
  const own = workspace.getByRole("region", {
    name: "自分の6枠",
    exact: true,
  });
  const selects = own.getByRole("combobox", { name: "選出", exact: true });
  await selects.nth(1).selectOption("selected");
  await selects.nth(0).selectOption("selected");
  await selects.nth(4).selectOption("selected");
  const start = workspace.getByRole("button", {
    name: "対戦開始",
    exact: true,
  });
  await expect(start).toBeEnabled();
  await start.click();
  await expect(editor).toHaveAttribute("data-phase", "active");

  await lateScene.click();
  await expect(lateScene).toHaveAttribute("aria-pressed", "true");
  page.once("dialog", (dialog) => void dialog.accept());
  await workspace
    .getByRole("button", { name: "結果を保存して終了", exact: true })
    .click();
  await expect(
    workspace.getByText("対戦状況: 終了済み", { exact: true }),
  ).toBeVisible();
  await preparingScene.click();

  await expect(preparingScene).toHaveAttribute("aria-pressed", "true");
  await expect(
    workspace.getByText("デモの場面を切り替えられませんでした。", {
      exact: true,
    }),
  ).toHaveCount(0);
  await expect(editor).toHaveAttribute("data-phase", "active");
  await expect(
    workspace.getByText("対戦状況: 対戦中", { exact: true }),
  ).toBeVisible();
  await expect(selects.nth(0)).toHaveValue("selected");
  await expect(selects.nth(1)).toHaveValue("selected");
  await expect(selects.nth(4)).toHaveValue("selected");

  await page
    .getByRole("button", { name: "デモの保存対戦を表示", exact: true })
    .click();
  const finished = page
    .getByRole("combobox", { name: "デモの保存対戦", exact: true })
    .locator("option")
    .filter({ hasText: "終了済み" });
  await page
    .getByRole("combobox", { name: "デモの保存対戦", exact: true })
    .selectOption(await finished.getAttribute("value"));
  await page.getByRole("button", { name: "開く", exact: true }).click();
  await expect(lateScene).toHaveAttribute("aria-pressed", "true");
  await expect(
    workspace.getByText("対戦状況: 終了済み", { exact: true }),
  ).toBeVisible();

  await preparingScene.click();
  await expect(preparingScene).toHaveAttribute("aria-pressed", "true");
  await expect(editor).toHaveAttribute("data-phase", "active");
});

test("開発用デモの終了取消は入力を保ち、確定後は別対戦へ結果・仮想・計算を引き継がない", async ({
  page,
}) => {
  await mockPokemonImages(page);
  await installDemoCalculationWorker(page);
  await installDemoBattleSaveController(page);
  const apiRequests: string[] = [];
  await page.route("**/api/**", (route) => {
    apiRequests.push(route.request().url());
    return route.abort();
  });
  await page.goto(new URL("demo.html", process.env.PC_DEV_URL).href);

  const scene = page.getByRole("group", { name: "デモ場面", exact: true });
  const preparingScene = scene.getByRole("button", {
    name: "選出前",
    exact: true,
  });
  const lateScene = scene.getByRole("button", { name: "終盤", exact: true });
  const workspace = page.getByRole("region", {
    name: "対戦ワークスペース",
    exact: true,
  });
  const editor = workspace.getByRole("region", {
    name: "対戦編集",
    exact: true,
  });
  const center = workspace.getByRole("region", {
    name: "実際の場・計算・手動状態",
    exact: true,
  });
  const actualResults = center.getByRole("region", {
    name: "実際の状態で計算",
    exact: true,
  });
  const actualDamages = actualResults.locator("tbody tr td:last-child");
  const ownHp = center
    .getByRole("group", { name: "自分の枠1：ガブリアス", exact: true })
    .getByLabel("正確HP", { exact: true });
  const opponentHp = center
    .getByRole("group", { name: "相手の枠1：ウォッシュロトム", exact: true })
    .getByLabel("正確HP", { exact: true });
  const virtual = workspace.getByRole("region", {
    name: "仮想条件",
    exact: true,
  });
  const virtualResults = center.getByRole("region", {
    name: "仮想の状態で計算",
    exact: true,
  });
  const virtualDamages = virtualResults.locator("tbody tr td:last-child");
  const virtualWeather = virtual.getByRole("combobox", {
    name: "天候",
    exact: true,
  });
  const virtualOwnHp = virtual
    .getByRole("group", { name: "自分の枠1：ガブリアス", exact: true })
    .getByLabel("正確HP", { exact: true });
  const outcome = workspace.getByRole("combobox", {
    name: "勝敗",
    exact: true,
  });
  const reason = workspace.getByLabel("理由", { exact: true });
  const tags = workspace.getByLabel("タグ（カンマ区切り）", { exact: true });
  const memo = workspace.getByRole("textbox", {
    name: "メモ",
    exact: true,
  });
  const finish = workspace.getByRole("button", {
    name: "結果を保存して終了",
    exact: true,
  });

  await lateScene.click();
  await expect(lateScene).toHaveAttribute("aria-pressed", "true");
  await expect(editor).toHaveAttribute("data-phase", "active");
  await expect(
    workspace.getByText("対戦状況: 対戦中", { exact: true }),
  ).toBeVisible();
  await workspace.getByText("対戦の詳細", { exact: true }).click();
  await expect(
    workspace.getByText(`対戦ID: ${lateBattleId}`, { exact: true }),
  ).toBeVisible();
  await expect(ownHp).toHaveValue("31");
  await expect(opponentHp).toHaveValue("47");
  await expect(actualDamages).toHaveText(damageRanges(8));

  await workspace
    .getByRole("button", { name: "実際から仮想を作成", exact: true })
    .click();
  await virtualWeather.selectOption("sun");
  await virtualOwnHp.fill("75");
  await virtualOwnHp.blur();
  await expect(virtualDamages).toHaveText(damageRanges(8));
  await expect(virtualResults.getByText("計算中", { exact: true })).toHaveCount(
    0,
  );
  await expect
    .poll(async () =>
      (await demoCalculationMessages(page)).some(
        (message) =>
          message.weather === "sun" &&
          (message.attackerHp === 75 || message.defenderHp === 75),
      ),
    )
    .toBe(true);

  await outcome.selectOption("win");
  await reason.fill("終了取消でも保持");
  await tags.fill("取消,継続");
  await memo.fill("次の対戦へ持ち越さないメモ");
  const savesBeforeCancel = await demoBattleSaveCount(page);
  page.once("dialog", (dialog) => void dialog.dismiss());
  await finish.click();

  await expect(outcome).toHaveValue("win");
  await expect(reason).toHaveValue("終了取消でも保持");
  await expect(tags).toHaveValue("取消,継続");
  await expect(memo).toHaveValue("次の対戦へ持ち越さないメモ");
  await expect(editor).toHaveAttribute("data-phase", "active");
  await expect(
    workspace.getByText("対戦状況: 対戦中", { exact: true }),
  ).toBeVisible();
  await expect(
    workspace.getByRole("region", { name: "保存した対戦結果", exact: true }),
  ).toHaveCount(0);
  await expect(virtualWeather).toHaveValue("sun");
  await expect(virtualOwnHp).toHaveValue("75");
  expect(await demoBattleSaveCount(page)).toBe(savesBeforeCancel);

  page.once("dialog", (dialog) => void dialog.accept());
  await finish.click();
  await expect(
    workspace.getByText("対戦状況: 終了済み", { exact: true }),
  ).toBeVisible();
  const summary = workspace.getByRole("region", {
    name: "保存した対戦結果",
    exact: true,
  });
  await expect(summary).toContainText("終了: 勝ち");
  await expect(summary).toContainText("終了取消でも保持");
  await expect(summary).toContainText("次の対戦へ持ち越さないメモ");
  await expect(summary).toContainText("タグ: 取消、継続");

  const next = workspace.getByRole("button", {
    name: "選出から次の対戦を始める",
    exact: true,
  });
  await expect(next).toBeVisible();
  const messagesBeforeNext = (await demoCalculationMessages(page)).length;
  await next.click();

  await expect(preparingScene).toHaveAttribute("aria-pressed", "true");
  await expect(lateScene).toHaveAttribute("aria-pressed", "false");
  await expect(editor).toHaveAttribute("data-phase", "preparing");
  await expect(
    workspace.getByText("対戦状況: 選出中", { exact: true }),
  ).toBeVisible();
  await workspace.getByText("対戦の詳細", { exact: true }).click();
  await expect(
    workspace.getByText(`対戦ID: ${preparingBattleId}`, { exact: true }),
  ).toBeVisible();
  await expect(
    workspace.getByText(`対戦ID: ${lateBattleId}`, { exact: true }),
  ).toHaveCount(0);
  await expect(
    workspace.getByRole("region", { name: "保存した対戦結果", exact: true }),
  ).toHaveCount(0);
  await expect(workspace).not.toContainText("終了取消でも保持");
  await expect(workspace).not.toContainText("次の対戦へ持ち越さないメモ");

  await workspace.getByText("選出中の計算を表示", { exact: true }).click();
  await expect(virtual).toBeVisible();
  await expect(
    virtual.getByRole("button", { name: "仮想を閉じる", exact: true }),
  ).toBeDisabled();
  await expect(
    virtual.getByRole("group", { name: "自分の枠1：ガブリアス", exact: true }),
  ).toHaveCount(0);
  await expect(
    center.getByRole("region", { name: "仮想の状態で計算", exact: true }),
  ).toHaveCount(0);

  const own = workspace.getByRole("region", {
    name: "自分の6枠",
    exact: true,
  });
  const selects = own.getByRole("combobox", { name: "選出", exact: true });
  await selects.nth(1).selectOption("selected");
  await selects.nth(0).selectOption("selected");
  await selects.nth(4).selectOption("selected");
  const start = workspace.getByRole("button", {
    name: "対戦開始",
    exact: true,
  });
  await expect(start).toBeEnabled();
  await start.click();

  await expect(editor).toHaveAttribute("data-phase", "active");
  await expect(
    workspace.getByText("対戦状況: 対戦中", { exact: true }),
  ).toBeVisible();
  await expect(
    workspace.getByRole("combobox", { name: "勝敗", exact: true }),
  ).toHaveValue("unknown");
  await expect(workspace.getByLabel("理由", { exact: true })).toHaveValue("");
  await expect(
    workspace.getByLabel("タグ（カンマ区切り）", { exact: true }),
  ).toHaveValue("");
  await expect(workspace.getByLabel("メモ", { exact: true })).toHaveValue("");
  await expect(
    workspace.getByRole("region", { name: "保存した対戦結果", exact: true }),
  ).toHaveCount(0);
  await expect(
    virtual.getByRole("button", { name: "仮想を閉じる", exact: true }),
  ).toBeDisabled();
  await expect(
    center.getByRole("region", { name: "仮想の状態で計算", exact: true }),
  ).toHaveCount(0);
  await expect(actualDamages).toHaveText(damageRanges(8));
  await expect
    .poll(async () => (await demoCalculationMessages(page)).length)
    .toBeGreaterThan(messagesBeforeNext);
  const nextMessages = (await demoCalculationMessages(page)).slice(
    messagesBeforeNext,
  );
  expect(nextMessages.length).toBeGreaterThan(0);
  for (const message of nextMessages) {
    expect(message.weather).toBe("none");
    expect(message.attackerReflect).toBe(false);
    expect(message.defenderReflect).toBe(false);
    expect(message.attackerHp).not.toBe(75);
    expect(message.defenderHp).not.toBe(75);
  }

  expect(apiRequests).toEqual([]);
  expect(
    await page.evaluate(async () => ({
      localStorage: localStorage.length,
      indexedDB: (await indexedDB.databases()).length,
    })),
  ).toEqual({ localStorage: 0, indexedDB: 0 });
});

test("開発用デモの仮想条件と計算Workerの未対応・失敗・遅延応答を検証する", async ({
  page,
}) => {
  await mockPokemonImages(page);
  const apiRequests: string[] = [];
  await page.route("**/api/**", (route) => {
    const url = new URL(route.request().url());
    apiRequests.push(`${url.pathname}${url.search}`);
    return route.abort();
  });
  await installDemoCalculationWorker(page);
  await page.goto(new URL("demo.html", process.env.PC_DEV_URL).href);
  const workspace = page.getByRole("region", {
    name: "対戦ワークスペース",
    exact: true,
  });
  const center = workspace.getByRole("region", {
    name: "実際の場・計算・手動状態",
    exact: true,
  });
  const actual = center.getByRole("region", {
    name: "実際の状態で計算",
    exact: true,
  });
  const damages = actual.locator("tbody tr td:last-child");
  const actualOwn = center.getByRole("group", {
    name: "自分の枠1：ガブリアス",
    exact: true,
  });
  const actualOpponent = center.getByRole("group", {
    name: "相手の枠1：ウォッシュロトム",
    exact: true,
  });
  const actualWeather = center.getByRole("combobox", {
    name: "天候",
    exact: true,
  });
  const actualOwnReflect = center
    .getByRole("group", { name: "自分の壁", exact: true })
    .getByRole("combobox", { name: "リフレクター", exact: true });
  const actualReflect = center
    .getByRole("group", { name: "相手の壁", exact: true })
    .getByRole("combobox", { name: "リフレクター", exact: true });
  const actualTerrain = center.getByRole("combobox", {
    name: "フィールド",
    exact: true,
  });
  const item = center.getByLabel("仮定の持ち物", { exact: true });
  const defensePoints = center.getByLabel("防御配分", { exact: true });
  const commonWarning = center.getByText(
    "未検証の計算は参考値です。統計は使用していません。相手の計算用仮定は判明情報へ保存されません。",
    { exact: true },
  );
  const pending = actual.getByText("計算中", { exact: true });
  const unsupported = "未対応・候補を除外しません";

  await expect(damages).toHaveText(damageRanges(8));
  await expect(commonWarning).toBeVisible();
  const initial = await damages.allTextContents();
  const initialDamage = initial[0];
  if (!initialDamage) throw new Error("Missing initial damage range");
  await expect(actualOwn.getByLabel("最大HP", { exact: true })).toHaveValue(
    "155",
  );
  await expect(actualOwn.getByLabel("正確HP", { exact: true })).toHaveValue(
    "155",
  );
  await expect(
    actualOpponent.getByLabel("最大HP", { exact: true }),
  ).toHaveValue("155");
  await expect(
    actualOpponent.getByLabel("正確HP", { exact: true }),
  ).toHaveValue("155");
  await expect(actualWeather).toHaveValue("");
  await expect(actualOwnReflect).toHaveValue("unknown");
  await expect(actualReflect).toHaveValue("unknown");
  await expect(actualTerrain).toHaveValue("");
  const initialMessages = await demoCalculationMessages(page);
  expect(initialMessages).toHaveLength(8);
  for (const message of initialMessages) {
    expect(message).toMatchObject({
      weather: "none",
      attackerHp: 155,
      defenderHp: 155,
      attackerReflect: false,
      defenderReflect: false,
    });
  }

  const virtual = workspace.getByRole("region", {
    name: "仮想条件",
    exact: true,
  });
  await virtual
    .getByRole("button", { name: "実際から仮想を作成", exact: true })
    .click();
  const virtualResults = center.getByRole("region", {
    name: "仮想の状態で計算",
    exact: true,
  });
  const virtualDamages = virtualResults.locator("tbody tr td:last-child");
  await expect(virtualDamages).toHaveText(damageRanges(8));
  const virtualOwn = virtual.getByRole("group", {
    name: "自分の枠1：ガブリアス",
    exact: true,
  });
  const virtualOpponent = virtual.getByRole("group", {
    name: "相手の枠1：ウォッシュロトム",
    exact: true,
  });
  const virtualExactHp = virtualOwn.getByLabel("正確HP", { exact: true });
  const virtualOpponentExactHp = virtualOpponent.getByLabel("正確HP", {
    exact: true,
  });
  const virtualWeather = virtual.getByRole("combobox", {
    name: "天候",
    exact: true,
  });
  const virtualOwnReflect = virtual
    .getByRole("group", { name: "自分の壁", exact: true })
    .getByRole("combobox", { name: "リフレクター", exact: true });
  const virtualOpponentReflect = virtual
    .getByRole("group", { name: "相手の壁", exact: true })
    .getByRole("combobox", { name: "リフレクター", exact: true });
  await virtualExactHp.fill("75");
  await virtualExactHp.blur();
  await expect(virtualExactHp).toHaveValue("75");
  await expect
    .poll(async () => {
      const messages = await demoCalculationMessages(page);
      return messages
        .slice(initialMessages.length)
        .filter(
          (message) =>
            message.weather === "none" &&
            ((message.attackerHp === 75 && message.defenderHp === 155) ||
              (message.attackerHp === 155 && message.defenderHp === 75)) &&
            message.attackerReflect === false &&
            message.defenderReflect === false,
        ).length;
    })
    .toBe(8);
  await virtualOpponentExactHp.fill("50");
  await virtualOpponentExactHp.blur();
  await expect(virtualOpponentExactHp).toHaveValue("50");
  await expect
    .poll(async () => {
      const messages = await demoCalculationMessages(page);
      return messages
        .slice(initialMessages.length)
        .filter(
          (message) =>
            message.weather === "none" &&
            ((message.attackerHp === 75 && message.defenderHp === 50) ||
              (message.attackerHp === 50 && message.defenderHp === 75)) &&
            message.attackerReflect === false &&
            message.defenderReflect === false,
        ).length;
    })
    .toBe(8);
  await virtualWeather.selectOption("sun");
  await expect(virtualWeather).toHaveValue("sun");
  await virtualOwnReflect.selectOption("true");
  await virtualOpponentReflect.selectOption("true");
  await expect(virtualOwnReflect).toHaveValue("true");
  await expect(virtualOpponentReflect).toHaveValue("true");
  await expect
    .poll(async () => {
      const messages = await demoCalculationMessages(page);
      return messages
        .slice(initialMessages.length)
        .filter(
          (message) =>
            message.weather === "sun" &&
            ((message.attackerHp === 75 && message.defenderHp === 50) ||
              (message.attackerHp === 50 && message.defenderHp === 75)) &&
            message.attackerReflect === true &&
            message.defenderReflect === true,
        ).length;
    })
    .toBe(8);
  await expect
    .poll(async () => (await virtualDamages.allTextContents()).join("\n"))
    .not.toBe(initial.join("\n"));
  await expect(virtualDamages).toHaveText(damageRanges(8));
  const virtualCompleted = await virtualDamages.allTextContents();
  for (const index of [0, 2, 4, 6]) {
    expect(virtualCompleted[index]).not.toBe(initial[index]);
  }
  await expect(virtualResults.getByText("計算中", { exact: true })).toHaveCount(
    0,
  );
  await expect(virtualResults.getByRole("alert")).toContainText(
    "未検証の条件を含みます。",
  );
  expect(await damages.allTextContents()).toEqual(initial);
  await expect(actualOwn.getByLabel("最大HP", { exact: true })).toHaveValue(
    "155",
  );
  await expect(actualOwn.getByLabel("正確HP", { exact: true })).toHaveValue(
    "155",
  );
  await expect(
    actualOpponent.getByLabel("最大HP", { exact: true }),
  ).toHaveValue("155");
  await expect(
    actualOpponent.getByLabel("正確HP", { exact: true }),
  ).toHaveValue("155");
  await expect(actualWeather).toHaveValue("");
  await expect(actualOwnReflect).toHaveValue("unknown");
  await expect(actualReflect).toHaveValue("unknown");
  await expect(actualTerrain).toHaveValue("");
  await virtual
    .getByRole("button", { name: "仮想を閉じる", exact: true })
    .click();

  await actualTerrain.selectOption("electricterrain");
  await expect(damages).toHaveText(Array(8).fill(unsupported));
  await expect(pending).toHaveCount(0);
  await expect(commonWarning).toBeVisible();
  await expect(actual.getByRole("alert")).toHaveCount(0);
  expect(await actual.textContent()).not.toContain(initialDamage);
  await actualTerrain.selectOption("none");
  await expect(damages).toHaveText(damageRanges(8));

  await setDemoCalculationWorkerMode(page, "fail");
  await item.selectOption("choiceband");
  await expect(actual.getByRole("alert")).toContainText(
    "計算できませんでした。",
  );
  await expect(commonWarning).toBeVisible();
  await expect(damages).toHaveText(Array(8).fill("—"));
  expect(await actual.textContent()).not.toContain(unsupported);
  expect(await actual.textContent()).not.toContain(initialDamage);

  await setDemoCalculationWorkerMode(page, "pass");
  await item.selectOption("");
  await expect(damages).toHaveText(damageRanges(8));
  await expect(actual.getByRole("alert")).toContainText(
    "未検証の条件を含みます。",
  );
  const beforeDelay = await damages.allTextContents();

  await setDemoCalculationWorkerMode(page, "delay");
  await item.selectOption("choiceband");
  await expect(pending).toBeVisible();
  await expect(commonWarning).toBeVisible();
  await expect(damages).toHaveText(Array(8).fill("—"));
  expect(await actual.textContent()).not.toContain(beforeDelay[0] ?? "");
  await expect
    .poll(async () => (await delayedDemoCalculationRanges(page)).length)
    .toBe(1);
  const delayedRange = (await delayedDemoCalculationRanges(page))[0];
  if (!delayedRange) throw new Error("Missing delayed damage range");
  expect(await delayedDemoCalculationBlockers(page)).toEqual([null]);

  await setDemoCalculationWorkerMode(page, "pass");
  await defensePoints.fill("32");
  await defensePoints.blur();
  await expect(damages).toHaveText(damageRanges(8));
  await expect(pending).toHaveCount(0);
  const latest = await damages.allTextContents();
  expect(latest).not.toEqual(beforeDelay);
  expect(latest[0]).not.toBe(delayedRange);
  await expect
    .poll(async () =>
      (await delayedDemoCalculationBlockers(page)).every(
        (blocker) => blocker !== null,
      ),
    )
    .toBe(true);
  expect((await delayedDemoCalculationBlockers(page))[0]).toMatch(
    /^(terminated|detached)$/,
  );

  await releaseDemoCalculationResults(page);
  await expect(damages).toHaveText(latest);
  await expect(commonWarning).toBeVisible();
  await expect(actual.getByRole("alert")).toContainText(
    "未検証の条件を含みます。",
  );
  expect(apiRequests).toEqual([]);
});

test("開発用デモで本体の手動操作・仮想比較・保存失敗からの再試行を検証する", async ({
  page,
}) => {
  await mockPokemonImages(page);
  await installDemoBattleSaveController(page);
  const apiRequests: string[] = [];
  await page.route("**/api/**", (route) => {
    apiRequests.push(route.request().url());
    return route.abort();
  });
  await page.goto(new URL("demo.html", process.env.PC_DEV_URL).href);

  const workspace = page.getByRole("region", {
    name: "対戦ワークスペース",
    exact: true,
  });
  await expect(workspace).toBeVisible();
  const scene = page.getByRole("group", { name: "デモ場面", exact: true });
  const preparingScene = scene.getByRole("button", {
    name: "選出前",
    exact: true,
  });
  const lateScene = scene.getByRole("button", { name: "終盤", exact: true });
  const actual = workspace.getByRole("region", {
    name: "実際の場・計算・手動状態",
    exact: true,
  });
  const actualField = actual.getByRole("region", {
    name: "実際の場",
    exact: true,
  });
  const own = actual.getByRole("group", {
    name: "自分の枠1：ガブリアス",
    exact: true,
  });
  const opponent = actual.getByRole("group", {
    name: "相手の枠1：ウォッシュロトム",
    exact: true,
  });
  const ownHp = own.getByLabel("正確HP", { exact: true });
  const opponentHp = opponent.getByLabel("正確HP", { exact: true });
  const ownFieldHp = actualField.locator(".battle-side-own .battle-hp");
  const actualWeather = actual.getByRole("combobox", {
    name: "天候",
    exact: true,
  });
  const undo = workspace.getByRole("button", {
    name: "元に戻す",
    exact: true,
  });
  let saveCount = 0;
  const expectSaved = async () => {
    saveCount += 1;
    await expect.poll(() => demoBattleSaveCount(page)).toBe(saveCount);
  };

  await expect(ownHp).toHaveValue("155");
  await expect(opponentHp).toHaveValue("155");
  await expect(ownFieldHp).toHaveText("HP: 155 / 155");
  await ownHp.fill("0");
  await ownHp.blur();
  await expectSaved();
  await expect(ownHp).toHaveValue("0");
  await expect(ownFieldHp).toHaveText("HP: 0 / 155");
  await ownHp.fill("155");
  await ownHp.blur();
  await expectSaved();
  await expect(ownHp).toHaveValue("155");
  await expect(ownFieldHp).toHaveText("HP: 155 / 155");

  await actualWeather.selectOption("sun");
  await expectSaved();
  await expect(actualWeather.locator("option:checked")).toHaveText(
    "にほんばれ",
  );
  await actualWeather.selectOption("rain");
  await expectSaved();
  await expect(actualWeather.locator("option:checked")).toHaveText("あまごい");
  await undo.click();
  await expectSaved();
  await expect(actualWeather).toHaveValue("sun");
  await expect(actualWeather.locator("option:checked")).toHaveText(
    "にほんばれ",
  );

  const known = workspace.getByRole("region", {
    name: "相手の6枠",
    exact: true,
  });
  const knownAbility = known.getByRole("combobox", {
    name: "枠1の判明特性",
    exact: true,
  });
  const knownItem = known.getByRole("combobox", {
    name: "枠1の判明持ち物",
    exact: true,
  });
  await knownAbility.selectOption("pressure");
  await expectSaved();
  await expect(knownAbility.locator("option:checked")).toHaveText("試験特性");
  await knownItem.selectOption("choiceband");
  await expectSaved();
  await expect(knownItem.locator("option:checked")).toHaveText("試験道具");
  await knownAbility.selectOption("");
  await expectSaved();
  await expect(knownAbility).toHaveValue("");
  await undo.click();
  await expectSaved();
  await expect(knownAbility).toHaveValue("pressure");
  await known
    .getByRole("button", { name: "持ち物なしを確認", exact: true })
    .first()
    .click();
  await expectSaved();
  await expect(knownItem).toHaveValue("");
  await expect(knownItem.locator("option:checked")).toHaveText("なし");
  await undo.click();
  await expectSaved();
  await expect(knownItem).toHaveValue("choiceband");
  await expect(knownItem.locator("option:checked")).toHaveText("試験道具");

  const actualBeforeVirtual = {
    hp: [await ownHp.inputValue(), await opponentHp.inputValue()],
    weather: await actualWeather.inputValue(),
    known: [await knownAbility.inputValue(), await knownItem.inputValue()],
  };
  await workspace
    .getByRole("button", { name: "実際から仮想を作成", exact: true })
    .click();
  await expectSaved();
  const virtual = workspace.getByRole("region", {
    name: "仮想条件",
    exact: true,
  });
  const virtualOwn = virtual.getByRole("group", {
    name: "自分の枠1：ガブリアス",
    exact: true,
  });
  const virtualWeather = virtual.getByRole("combobox", {
    name: "天候",
    exact: true,
  });
  const virtualHp = virtualOwn.getByLabel("正確HP", { exact: true });
  await virtualWeather.selectOption("rain");
  await expectSaved();
  await virtualHp.fill("0");
  await virtualHp.blur();
  await expectSaved();
  await expect(virtualWeather).toHaveValue("rain");
  await expect(virtualHp).toHaveValue("0");
  await expect(actualWeather).toHaveValue(actualBeforeVirtual.weather);
  await expect(ownHp).toHaveValue(actualBeforeVirtual.hp[0] ?? "");
  await expect(opponentHp).toHaveValue(actualBeforeVirtual.hp[1] ?? "");
  await expect(knownAbility).toHaveValue(actualBeforeVirtual.known[0] ?? "");
  await expect(knownItem).toHaveValue(actualBeforeVirtual.known[1] ?? "");
  await virtual
    .getByRole("button", { name: "仮想を閉じる", exact: true })
    .click();
  await expectSaved();
  await expect(actualWeather).toHaveValue(actualBeforeVirtual.weather);
  await expect(ownHp).toHaveValue(actualBeforeVirtual.hp[0] ?? "");
  await expect(opponentHp).toHaveValue(actualBeforeVirtual.hp[1] ?? "");
  await expect(knownAbility).toHaveValue(actualBeforeVirtual.known[0] ?? "");
  await expect(knownItem).toHaveValue(actualBeforeVirtual.known[1] ?? "");

  await setDemoBattleSaveFailure(page, true);
  await actualWeather.selectOption("rain");
  await expectSaved();
  const failureMessage = workspace.getByText(
    "操作・保存に失敗しました。未保存の入力は画面に保持しています。保存対戦ID・合法性・デモ記録の競合を確認してください。",
    { exact: true },
  );
  await expect(failureMessage).toBeVisible();
  await expect(actualWeather).toHaveValue("rain");
  await expect(actualWeather.locator("option:checked")).toHaveText("あまごい");
  await expect(actualWeather).toBeDisabled();
  const retry = workspace.getByRole("button", {
    name: "デモ記録の保存を再試行",
    exact: true,
  });
  await expect(retry).toBeVisible();
  await expect(preparingScene).toBeDisabled();
  await expect(lateScene).toBeDisabled();
  await setDemoBattleSaveFailure(page, false);
  await retry.click();
  await expectSaved();
  await expect(retry).toHaveCount(0);
  await expect(failureMessage).toHaveCount(0);
  await expect(actualWeather).toHaveValue("rain");
  await expect(actualWeather).toBeEnabled();
  await expect(preparingScene).toBeEnabled();
  await expect(lateScene).toBeEnabled();
  await expect(
    workspace.getByText(
      "メモリ内のデモ記録に保存しました。デモ終了時に破棄されます。",
      { exact: true },
    ),
  ).toBeVisible();
  await preparingScene.click();
  await expect(
    workspace.getByText("対戦状況: 選出中", { exact: true }),
  ).toBeVisible();

  expect(apiRequests).toEqual([]);
  expect(
    await page.evaluate(async () => ({
      localStorage: localStorage.length,
      indexedDB: (await indexedDB.databases()).length,
    })),
  ).toEqual({ localStorage: 0, indexedDB: 0 });
});

test("開発用デモのリセットは現在の状態・履歴・仮想条件・計算結果を初期化する", async ({
  page,
}) => {
  await mockPokemonImages(page);
  await installDemoCalculationWorker(page);
  await installDemoBattleSaveController(page);
  await page.goto(new URL("demo.html", process.env.PC_DEV_URL).href);

  const scene = page.getByRole("group", { name: "デモ場面", exact: true });
  const activeScene = scene.getByRole("button", {
    name: "対戦中",
    exact: true,
  });
  const workspace = page.getByRole("region", {
    name: "対戦ワークスペース",
    exact: true,
  });
  const center = workspace.getByRole("region", {
    name: "実際の場・計算・手動状態",
    exact: true,
  });
  const actual = center.getByRole("region", {
    name: "実際の状態で計算",
    exact: true,
  });
  const damages = actual.locator("tbody tr td:last-child");
  const ownHp = center
    .getByRole("group", { name: "自分の枠1：ガブリアス", exact: true })
    .getByLabel("正確HP", { exact: true });
  const actualWeather = center.getByRole("combobox", {
    name: "天候",
    exact: true,
  });
  const undo = workspace.getByRole("button", {
    name: "元に戻す",
    exact: true,
  });
  const redo = workspace.getByRole("button", {
    name: "やり直す",
    exact: true,
  });
  const reset = page.getByRole("button", { name: "リセット", exact: true });
  const virtual = workspace.getByRole("region", {
    name: "仮想条件",
    exact: true,
  });
  const virtualResults = center.getByRole("region", {
    name: "仮想の状態で計算",
    exact: true,
  });
  const virtualDamages = virtualResults.locator("tbody tr td:last-child");
  const virtualClose = virtual.getByRole("button", {
    name: "仮想を閉じる",
    exact: true,
  });
  const pending = actual.getByText("計算中", { exact: true });

  await expect(reset).toBeVisible();
  await expect(activeScene).toHaveAttribute("aria-pressed", "true");
  await expect(ownHp).toHaveValue("155");
  await expect(damages).toHaveText(damageRanges(8));
  await expect(undo).toBeDisabled();
  await expect(redo).toBeDisabled();
  await expect(virtualClose).toBeDisabled();
  const initialDamages = await damages.allTextContents();

  await actualWeather.selectOption("rain");
  await expect(actualWeather).toHaveValue("rain");
  await expect(undo).toBeEnabled();
  await expect.poll(() => demoBattleSaveCount(page)).toBe(1);
  await expect
    .poll(async () => (await demoCalculationMessages(page)).length)
    .toBe(16);
  await expect(damages).toHaveText(damageRanges(8));
  await expect(pending).toHaveCount(0);

  await virtual
    .getByRole("button", { name: "実際から仮想を作成", exact: true })
    .click();
  await expect.poll(() => demoBattleSaveCount(page)).toBe(2);
  await expect
    .poll(async () => (await demoCalculationMessages(page)).length)
    .toBe(24);
  const virtualWeather = virtual.getByRole("combobox", {
    name: "天候",
    exact: true,
  });
  await virtualWeather.selectOption("sun");
  await expect(virtualWeather).toHaveValue("sun");
  await expect.poll(() => demoBattleSaveCount(page)).toBe(3);
  await expect
    .poll(async () => (await demoCalculationMessages(page)).length)
    .toBe(32);
  await expect(virtualDamages).toHaveText(damageRanges(8));
  await expect(virtualResults.getByText("計算中", { exact: true })).toHaveCount(
    0,
  );
  await expect(virtualClose).toBeEnabled();

  await setDemoCalculationWorkerMode(page, "delay");
  await actualWeather.selectOption("sun");
  await expect(pending).toBeVisible();
  await expect.poll(() => demoBattleSaveCount(page)).toBe(4);
  await expect
    .poll(async () => (await delayedDemoCalculationRanges(page)).length)
    .toBe(1);
  expect(await delayedDemoCalculationBlockers(page)).toEqual([null]);

  await setDemoCalculationWorkerMode(page, "pass");
  await reset.evaluate((button) => {
    (button as HTMLButtonElement).click();
    (button as HTMLButtonElement).click();
  });

  await expect(ownHp).toHaveValue("155");
  await expect(actualWeather).toHaveValue("");
  await expect(damages).toHaveText(initialDamages);
  await expect(undo).toBeDisabled();
  await expect(redo).toBeDisabled();
  await expect(virtualClose).toBeDisabled();
  await expect(pending).toHaveCount(0);
  await expect
    .poll(async () =>
      (await delayedDemoCalculationBlockers(page)).every(
        (blocker) => blocker !== null,
      ),
    )
    .toBe(true);
  expect((await delayedDemoCalculationBlockers(page))[0]).toMatch(
    /^(terminated|detached)$/,
  );

  await releaseDemoCalculationResults(page);
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        requestAnimationFrame(() => resolve());
      }),
  );
  await expect(damages).toHaveText(initialDamages);
  await expect(actualWeather).toHaveValue("");
  await expect(virtualClose).toBeDisabled();
});

test("開発用デモの再読込は既定の対戦中場面を初期値へ戻す", async ({ page }) => {
  await mockPokemonImages(page);
  await installDemoCalculationWorker(page);
  await installDemoBattleSaveController(page);
  await page.goto(new URL("demo.html", process.env.PC_DEV_URL).href);

  const scene = page.getByRole("group", { name: "デモ場面", exact: true });
  const activeScene = scene.getByRole("button", {
    name: "対戦中",
    exact: true,
  });
  const lateScene = scene.getByRole("button", { name: "終盤", exact: true });
  const workspace = page.getByRole("region", {
    name: "対戦ワークスペース",
    exact: true,
  });
  const editor = workspace.getByRole("region", {
    name: "対戦編集",
    exact: true,
  });
  const center = workspace.getByRole("region", {
    name: "実際の場・計算・手動状態",
    exact: true,
  });
  const ownHp = center
    .getByRole("group", { name: "自分の枠1：ガブリアス", exact: true })
    .getByLabel("正確HP", { exact: true });
  const opponentHp = center
    .getByRole("group", { name: "相手の枠1：ウォッシュロトム", exact: true })
    .getByLabel("正確HP", { exact: true });
  const actualWeather = center.getByRole("combobox", {
    name: "天候",
    exact: true,
  });
  const actual = center.getByRole("region", {
    name: "実際の状態で計算",
    exact: true,
  });
  const damages = actual.locator("tbody tr td:last-child");
  const defensePoints = center.getByLabel("防御配分", { exact: true });
  const pending = actual.getByText("計算中", { exact: true });

  await expect(activeScene).toHaveAttribute("aria-pressed", "true");
  await expect(damages).toHaveText(damageRanges(8));
  const initialDamages = await damages.allTextContents();
  await actualWeather.selectOption("rain");
  await expect.poll(() => demoBattleSaveCount(page)).toBe(1);
  await lateScene.click();
  await expect(ownHp).toHaveValue("31");
  await ownHp.fill("50");
  await ownHp.blur();
  await expect.poll(() => demoBattleSaveCount(page)).toBe(2);
  await expect(ownHp).toHaveValue("50");
  await expect(damages).toHaveText(damageRanges(8));
  await expect(pending).toHaveCount(0);

  await setDemoCalculationWorkerMode(page, "delay");
  await defensePoints.fill("32");
  await defensePoints.blur();
  await expect(pending).toBeVisible();
  await expect
    .poll(async () => (await delayedDemoCalculationRanges(page)).length)
    .toBe(1);
  const delayedRange = (await delayedDemoCalculationRanges(page))[0];
  if (!delayedRange) throw new Error("Missing delayed damage range");
  expect(delayedRange).not.toBe(initialDamages[0]);

  await page.reload();
  await expect(activeScene).toHaveAttribute("aria-pressed", "true");
  await expect(lateScene).toHaveAttribute("aria-pressed", "false");
  await expect(editor).toHaveAttribute("data-phase", "active");
  await expect(ownHp).toHaveValue("155");
  await expect(opponentHp).toHaveValue("155");
  await expect(actualWeather).toHaveValue("");
  await expect(
    workspace.getByRole("button", { name: "元に戻す", exact: true }),
  ).toBeDisabled();
  await expect(pending).toHaveCount(0);
  await expect(damages).toHaveText(initialDamages);
  expect(await damages.nth(0).textContent()).not.toBe(delayedRange);

  await lateScene.click();
  await expect(lateScene).toHaveAttribute("aria-pressed", "true");
  await expect(ownHp).toHaveValue("31");
  await expect(opponentHp).toHaveValue("47");
});

test("開発用デモのリセットは別タブの状態を変更しない", async ({ page }) => {
  const other = await page.context().newPage();
  await mockPokemonImages(page);
  await mockPokemonImages(other);
  await installDemoBattleSaveController(page);
  await installDemoBattleSaveController(other);
  await page.goto(new URL("demo.html", process.env.PC_DEV_URL).href);
  await other.goto(new URL("demo.html", process.env.PC_DEV_URL).href);

  const weather = (target: Page) =>
    target.getByRole("combobox", { name: "天候", exact: true });
  const ownHp = (target: Page) =>
    target
      .getByRole("group", { name: "自分の枠1：ガブリアス", exact: true })
      .getByLabel("正確HP", { exact: true });
  const undo = (target: Page) =>
    target.getByRole("button", { name: "元に戻す", exact: true });

  await weather(page).selectOption("rain");
  await expect.poll(() => demoBattleSaveCount(page)).toBe(1);
  await expect(weather(page)).toHaveValue("rain");

  await ownHp(other).fill("0");
  await ownHp(other).blur();
  await expect.poll(() => demoBattleSaveCount(other)).toBe(1);
  await expect(ownHp(other)).toHaveValue("0");

  await other.getByRole("button", { name: "リセット", exact: true }).click();
  await expect(ownHp(other)).toHaveValue("155");
  await expect(weather(other)).toHaveValue("");
  await expect(undo(other)).toBeDisabled();

  await expect(weather(page)).toHaveValue("rain");
  await expect(undo(page)).toBeEnabled();
  await other.close();
});

test("固定画像URLの判定は同一オリジンの画像も許可集合と照合する", () => {
  const origin = "http://127.0.0.1:5173";
  const sameOrigin = {
    url: `${origin}/sprites/999999999.png`,
    resourceType: "image",
  };
  const nonexistent = {
    url: `${imageRoot}/versions/generation-ix/champions/icons/999999999.png`,
    resourceType: "image",
  };
  const leadingZero = {
    url: `${imageRoot}/versions/generation-ix/champions/icons/0445.png`,
    resourceType: "image",
  };
  expect(
    disallowedImageRequests([
      { url: garchompIcon, resourceType: "image" },
      { url: `${origin}/src/main.tsx`, resourceType: "script" },
      sameOrigin,
      nonexistent,
      leadingZero,
    ]),
  ).toEqual([sameOrigin, nonexistent, leadingZero]);
});

test("開発用デモで選出から計算・推定・終了・次戦開始までを1本通す", async ({
  page,
}) => {
  await seedNormalStorage(page);
  const seededStorage = await storageSnapshot(page);
  await mockPokemonImages(page);
  await installDemoInferenceWorker(page);
  const requests: RecordedRequest[] = [];
  page.on("request", (request) => {
    requests.push({
      url: request.url(),
      resourceType: request.resourceType(),
    });
  });
  await page.goto(new URL("demo.html", process.env.PC_DEV_URL).href);

  const scene = page.getByRole("group", { name: "デモ場面", exact: true });
  const preparingScene = scene.getByRole("button", {
    name: "選出前",
    exact: true,
  });
  const workspace = page.getByRole("region", {
    name: "対戦ワークスペース",
    exact: true,
  });
  const editor = workspace.getByRole("region", {
    name: "対戦編集",
    exact: true,
  });
  const own = workspace.getByRole("region", {
    name: "自分の6枠",
    exact: true,
  });
  const selects = own.getByRole("combobox", { name: "選出", exact: true });
  const start = workspace.getByRole("button", {
    name: "対戦開始",
    exact: true,
  });
  const actual = workspace.getByRole("region", {
    name: "実際の状態で計算",
    exact: true,
  });
  const damages = actual.locator("tbody tr td:last-child");
  const inference = workspace.getByRole("region", {
    name: "相手の型推定と判明済みの情報",
    exact: true,
  });

  await expect
    .poll(async () => (await demoInferenceWorkers(page)).length)
    .toBe(1);
  await preparingScene.click();
  await expect
    .poll(async () => (await demoInferenceWorkers(page)).length)
    .toBe(2);
  await expect(preparingScene).toHaveAttribute("aria-pressed", "true");
  await expect(editor).toHaveAttribute("data-phase", "preparing");
  await expect(
    workspace.getByText("対戦状況: 選出中", { exact: true }),
  ).toBeVisible();
  await expect(start).toBeDisabled();
  await selects.nth(1).selectOption("selected");
  await selects.nth(0).selectOption("selected");
  await selects.nth(4).selectOption("selected");
  await expect(own.locator("fieldset").nth(1)).toContainText("選出順: 1番目");
  await expect(own.locator("fieldset").nth(0)).toContainText("選出順: 2番目");
  await expect(own.locator("fieldset").nth(4)).toContainText("選出順: 3番目");
  await expect(start).toBeEnabled();
  await expectFixedImages(page);
  await start.click();

  await expect(editor).toHaveAttribute("data-phase", "active");
  await expect(
    workspace.getByText("対戦状況: 対戦中", { exact: true }),
  ).toBeVisible();
  const ownWidthSlider = workspace.getByRole("slider", {
    name: "手持ちのカラム幅",
    exact: true,
  });
  await expect(ownWidthSlider).toHaveValue("25");
  await expect(
    workspace.getByText("手持ち（25%）", { exact: true }),
  ).toBeVisible();
  await ownWidthSlider.press("ArrowRight");
  await expect(ownWidthSlider).toHaveValue("26");
  await expect(
    workspace.getByText("手持ち（26%）", { exact: true }),
  ).toBeVisible();
  await expect(workspace.locator(".battle-columns")).toHaveAttribute(
    "style",
    /26fr/,
  );
  const orders = own.getByRole("combobox", { name: "選出順", exact: true });
  await expect(orders.nth(1)).toHaveValue("1");
  await expect(orders.nth(0)).toHaveValue("2");
  await expect(orders.nth(4)).toHaveValue("3");
  await expect(actual.locator("tbody tr")).toHaveCount(8);
  await expect(damages).toHaveText(damageRanges(8));
  await expect
    .poll(
      async () => (await demoInferenceWorkers(page))[1]?.resultObservationIds,
    )
    .toEqual(["11111111-1111-4111-8111-111111111111"]);
  const inferenceWorker = (await demoInferenceWorkers(page))[1];
  if (!inferenceWorker) throw new Error("Missing inference worker");
  expect(inferenceWorker.candidates).toBeGreaterThan(0);
  expect(inferenceWorker.errors).toBe(0);
  await expect(
    inference.locator(".battle-inference-candidate").first(),
  ).toContainText("ガブリアス");
  await expect(inference.getByText(/環境参照なし/)).toBeVisible();
  await expectFixedImages(page);

  await workspace
    .getByRole("combobox", { name: "勝敗", exact: true })
    .selectOption("win");
  await workspace.getByLabel("理由", { exact: true }).fill("通し確認");
  await workspace
    .getByLabel("タグ（カンマ区切り）", { exact: true })
    .fill("通し");
  await workspace
    .getByRole("textbox", { name: "メモ", exact: true })
    .fill("選出から次戦まで");
  page.once("dialog", (dialog) => void dialog.accept());
  await workspace
    .getByRole("button", { name: "結果を保存して終了", exact: true })
    .click();

  await expect(
    workspace.getByText("対戦状況: 終了済み", { exact: true }),
  ).toBeVisible();
  const summary = workspace.getByRole("region", {
    name: "保存した対戦結果",
    exact: true,
  });
  await expect(summary).toContainText("終了: 勝ち");
  await expect(summary).toContainText("通し確認");
  await expect(summary).toContainText("選出から次戦まで");
  await expect(summary).toContainText("タグ: 通し");
  await expectFixedImages(page, false);
  await workspace
    .getByRole("button", { name: "選出から次の対戦を始める", exact: true })
    .click();

  await expect
    .poll(async () => (await demoInferenceWorkers(page)).length)
    .toBe(3);
  await expect(preparingScene).toHaveAttribute("aria-pressed", "true");
  await expect(editor).toHaveAttribute("data-phase", "preparing");
  await expect(
    workspace.getByText("対戦状況: 選出中", { exact: true }),
  ).toBeVisible();
  await expect(summary).toHaveCount(0);
  await expect(workspace).not.toContainText("選出から次戦まで");
  await expect(start).toBeDisabled();
  await selects.nth(1).selectOption("selected");
  await selects.nth(0).selectOption("selected");
  await selects.nth(4).selectOption("selected");
  await expect(start).toBeEnabled();
  await start.click();

  await expect(editor).toHaveAttribute("data-phase", "active");
  await expect(
    workspace.getByText("対戦状況: 対戦中", { exact: true }),
  ).toBeVisible();
  await expect(actual.locator("tbody tr")).toHaveCount(8);
  await expect(damages).toHaveText(damageRanges(8));
  await expect
    .poll(
      async () => (await demoInferenceWorkers(page))[2]?.resultObservationIds,
    )
    .toEqual(["11111111-1111-4111-8111-111111111111"]);
  await expect(
    inference.locator(".battle-inference-candidate").first(),
  ).toBeVisible();
  await expectFixedImages(page);
  const origin = new URL(page.url()).origin;
  const requestUrls = requests.map(({ url }) => new URL(url));
  expect(
    requestUrls
      .filter(
        ({ pathname }) =>
          /^\/(?:api|auth|oauth|login|sync)(?:\/|$)/i.test(pathname) ||
          /^\/sw\.js$/.test(pathname) ||
          /^\/(?:index\.html)?$/.test(pathname) ||
          /^\/src\/(?:main|shellGate|App|SyncStatus|ConnectionStatus)\.(?:ts|tsx)$/.test(
            pathname,
          ),
      )
      .map(({ href }) => href),
  ).toEqual([]);
  const external = requestUrls.filter((url) => url.origin !== origin);
  expect(external.length).toBeGreaterThan(0);
  expect(
    external
      .filter((url) => !fixedImageUrls.has(url.href))
      .map(({ href }) => href),
  ).toEqual([]);
  expect(disallowedImageRequests(requests)).toEqual([]);
  expect(await storageSnapshot(page)).toEqual(seededStorage);
  expect(
    await page.evaluate(async () => ({
      controlled:
        "serviceWorker" in navigator &&
        navigator.serviceWorker.controller !== null,
      registrations:
        "serviceWorker" in navigator
          ? (await navigator.serviceWorker.getRegistrations()).length
          : 0,
    })),
  ).toEqual({ controlled: false, registrations: 0 });
});
