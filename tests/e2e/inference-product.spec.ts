import { expect, test } from "@playwright/test";
import { savedInferenceResult } from "../../packages/domain/src/index";
import { prepareInference } from "./inference-fixture";

test("実Workerの候補生成中に取り消し、遅延結果を表示せず再実行できる", async ({
  page,
}) => {
  const { open, writes } = await prepareInference(page, false, false, true);
  // Observe real transport messages without replacing or delaying the Worker.
  // Cancel in the same browser task as the first generation progress, so a
  // Playwright round trip cannot accidentally wait until inference finishes.
  await page.addInitScript(() => {
    const NativeWorker = window.Worker;
    let cancelledWorker: Worker | undefined;
    const evidence = {
      cancelled: false,
      explored: 0,
      resultsBeforeCancel: 0,
      terminated: false,
    };
    Object.assign(window, { inferenceCancellationEvidence: evidence });
    window.Worker = class extends NativeWorker {
      constructor(url: string | URL, options?: WorkerOptions) {
        super(url, options);
        this.addEventListener("message", (event) => {
          const response = event.data;
          if (
            response.kind === "result" &&
            response.payload?.targetPokemonId &&
            !evidence.cancelled
          )
            evidence.resultsBeforeCancel++;
          if (
            evidence.cancelled ||
            response.kind !== "progress" ||
            response.payload.cutoffReason !== "candidate-generation" ||
            response.payload.explored <= 0
          )
            return;
          evidence.explored = response.payload.explored;
          queueMicrotask(() => {
            const region = document.querySelector(
              'section[aria-label="観測からの推定"]',
            );
            const cancel = Array.from(
              region?.querySelectorAll("button") ?? [],
            ).find((button) => button.textContent === "推定を取り消す");
            if (!cancel || cancel.disabled) return;
            cancelledWorker = this;
            evidence.cancelled = true;
            cancel.click();
          });
        });
      }
      terminate() {
        if (this === cancelledWorker) evidence.terminated = true;
        super.terminate();
      }
    };
  });
  await page.goto("/");
  await page
    .getByRole("navigation", { name: "機能切り替え" })
    .getByRole("button", { name: "データ管理", exact: true })
    .click();
  await open();
  const view = page.getByRole("region", {
    name: "観測からの推定",
    exact: true,
  });
  await view.getByRole("button", { name: "観測の推定を実行" }).click();
  await expect(view).toContainText("推定を取り消しました。");
  await expect(view.getByText(/候補数:/)).toHaveCount(0);
  const evidence = await page.evaluate(
    () =>
      (
        window as unknown as {
          inferenceCancellationEvidence: {
            cancelled: boolean;
            explored: number;
            resultsBeforeCancel: number;
            terminated: boolean;
          };
        }
      ).inferenceCancellationEvidence,
  );
  expect(evidence).toMatchObject({
    cancelled: true,
    resultsBeforeCancel: 0,
    terminated: true,
  });
  expect(evidence.explored).toBeGreaterThan(0);
  expect(evidence.explored).toBeLessThan(128);
  await expect(
    view.getByRole("button", { name: "観測と推定結果を保存" }),
  ).toHaveCount(0);
  // A fresh real job must complete after the terminated job's queued tasks.
  await view.getByRole("button", { name: "観測の推定を実行" }).click();
  await expect(view.getByText(/候補数:/)).toBeVisible();
  expect(writes).toHaveLength(0);
});

test("推定Workerの結果を観測と保存し再読込でき、期限一致で復元しない", async ({
  page,
}) => {
  const {
    open,
    writes,
    workers,
    observation,
    expiresAt,
    metaVersion,
    metaRequests,
  } = await prepareInference(page, true, true);
  await page.goto("/");
  await page
    .getByRole("navigation", { name: "機能切り替え" })
    .getByRole("button", { name: "データ管理", exact: true })
    .click();
  await open();
  const view = page.getByRole("region", {
    name: "観測からの推定",
    exact: true,
  });
  const workersBeforeInference = workers.length;
  await view.getByRole("button", { name: "観測の推定を実行" }).click();
  await expect(view.getByText(/候補数:/)).toBeVisible();
  expect(workers.length).toBeGreaterThan(workersBeforeInference);
  await view.getByRole("button", { name: "推定を取り消す" }).click();
  await expect(view.getByText(/候補数:/)).toHaveCount(0);
  await expect(view).toContainText("推定を取り消しました。");
  // 取り消し前の結果ではなく、新しいWorkerの起動と計算完了を順に確認する。
  const restarted = page.waitForEvent("worker");
  await view.getByRole("button", { name: "観測の推定を実行" }).click();
  await restarted;
  await expect(view.getByText(/候補数:/)).toBeVisible({ timeout: 10_000 });
  await view.getByRole("button", { name: "観測と推定結果を保存" }).click();
  await expect.poll(() => writes.length).toBe(1);
  const saved = writes[0]?.payload as typeof observation & {
    savedInference: {
      result: {
        expiresAt: string;
        candidates: unknown[];
        versions: { metaVersion: string };
      };
    };
  };
  const { savedInference, ...source } = saved;
  expect(source).toEqual(observation);
  expect(metaRequests.length).toBeGreaterThan(0);
  expect(new URL(metaRequests[0] as string).searchParams.get("revision")).toBe(
    "0",
  );
  expect(savedInferenceResult(savedInference).versions.metaVersion).toBe(
    metaVersion,
  );
  expect(savedInferenceResult(savedInference).expiresAt).toBe(expiresAt);
  expect(
    savedInferenceResult(savedInference).candidates.length,
  ).toBeGreaterThan(0);
  await expect(view.getByText(/保存結果の制約:/)).toBeVisible();
  await page.reload();
  await page
    .getByRole("navigation", { name: "機能切り替え" })
    .getByRole("button", { name: "データ管理", exact: true })
    .click();
  await open();
  await expect(view.getByText(/保存結果の制約:/)).toBeVisible();
  await expect(view.getByText(/探索範囲:/)).toContainText("生成未完了");
  await expect(view).toContainText("探索は未完了です");
  const comparison = view.getByRole("region", { name: "推定候補の計算比較" });
  for (const mode of ["most-likely", "likely", "all", "specified"]) {
    await comparison
      .getByRole("combobox", { name: "計算モード", exact: true })
      .selectOption(mode);
    if (mode === "specified")
      await comparison
        .getByRole("combobox", { name: "指定候補", exact: true })
        .selectOption({ index: 1 });
    await comparison
      .getByRole("button", { name: "選択したモードを計算入力に適用" })
      .click();
    await expect(
      comparison.getByText(
        "未検証の参考値です。未対応の結果で推定候補を除外しません。",
      ),
    ).toBeVisible();
    await expect(comparison.getByRole("alert")).toHaveCount(0);
  }
  await page.clock.pauseAt(Date.parse(expiresAt));
  await expect(view).toHaveCount(0);
  await open();
  await expect(page.getByLabel("確認済み一時情報")).toHaveCount(0);
  await page.reload();
  await page
    .getByRole("navigation", { name: "機能切り替え" })
    .getByRole("button", { name: "データ管理", exact: true })
    .click();
  await open();
  await expect(page.getByLabel("確認済み一時情報")).toHaveCount(0);
  await expect(view).toHaveCount(0);
  expect(writes).toHaveLength(1);
});

test("採用解除した観測の推定は保存できない理由を表示する", async ({ page }) => {
  const { open, observation, writes } = await prepareInference(page);
  observation.enabled = false;
  await page.goto("/");
  await page
    .getByRole("navigation", { name: "機能切り替え" })
    .getByRole("button", { name: "データ管理", exact: true })
    .click();
  await open();
  const view = page.getByRole("region", {
    name: "観測からの推定",
    exact: true,
  });
  await view.getByRole("button", { name: "観測の推定を実行" }).click();
  await expect(view.getByText(/候補数:/)).toBeVisible();
  await expect(
    view.getByRole("button", { name: "観測と推定結果を保存" }),
  ).toBeDisabled();
  await expect(view).toContainText("採用解除した観測の推定は保存できません。");
  expect(writes).toHaveLength(0);
});
