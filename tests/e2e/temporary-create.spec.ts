import { expect, test } from "@playwright/test";
import { TEMPORARY_BYTES } from "../../packages/domain/src/temporary-limits";
import build from "../fixtures/domain/build-v1.json";

for (const scenario of [
  { operation: "create", finished: false },
  { operation: "create", finished: true },
  { operation: "edit", finished: false },
  { operation: "edit", finished: true },
  { operation: "finish", finished: false },
  { operation: "finish", finished: true },
] as const) {
  const { operation, finished } = scenario;
  test(`${operation}競合の${finished ? "終了済み" : "未終了"}サーバー版採用は実IDBで原子的に確定する`, async ({
    page,
  }) => {
    const battleId = "33333333-3333-4333-8333-333333333333";
    const ownerId = `${operation}-adoption-${finished}`;
    const now = Date.now();
    await page.clock.install({ time: now });
    await page.clock.pauseAt(now + 1000);
    const current = {
      schemaVersion: 1,
      battleId,
      ownerId,
      revision: operation === "create" ? 0 : 1,
      lastAcceptedEditAt: now,
      finishedAt: finished ? now : null,
      deletedAt: null,
      payload: {
        schemaVersion: 1,
        revision: 0,
        pokemonId: battleId,
        moves: ["tackle"],
        abilityId: null,
        itemId: null,
      },
    };
    const baseline = {
      ...current,
      revision: 0,
      finishedAt: null,
      payload: { ...current.payload, moves: [] as string[] },
    };
    const bodies: string[] = [];
    let authorityVisible = operation !== "create";
    let conflicted = false;
    await page.route("**/api/me", (route) =>
      route.fulfill({ json: { id: ownerId } }),
    );
    await page.route(`**/api/temporary/${battleId}`, (route) =>
      route.fulfill({
        status: authorityVisible ? 200 : 404,
        json: authorityVisible ? (conflicted ? current : baseline) : {},
      }),
    );
    await page.route(`**/api/temporary/${battleId}/sync`, (route) => {
      bodies.push(route.request().postData() ?? "");
      conflicted = true;
      return route.fulfill({
        status: 409,
        json: { code: "temporary_conflict" },
      });
    });
    const stored = () =>
      page.evaluate(async (owner) => {
        const db = await new Promise<IDBDatabase>((resolve, reject) => {
          const opening = indexedDB.open(`poke-ciel-temporary-v1:${owner}`, 2);
          opening.onsuccess = () => resolve(opening.result);
          opening.onerror = () => reject(opening.error);
        });
        try {
          return await new Promise<{ cache: unknown[]; outbox: unknown[] }>(
            (resolve, reject) => {
              const tx = db.transaction(["envelopes", "outbox"], "readonly");
              const cache = tx.objectStore("envelopes").getAll();
              const outbox = tx.objectStore("outbox").getAll();
              tx.oncomplete = () =>
                resolve({ cache: cache.result, outbox: outbox.result });
              tx.onabort = tx.onerror = () => reject(tx.error);
            },
          );
        } finally {
          db.close();
        }
      }, ownerId);
    await page.goto("/");
    await page
      .getByRole("navigation", { name: "機能切り替え" })
      .getByRole("button", { name: "データ管理", exact: true })
      .click();
    await expect(page.getByText("未同期 0 件", { exact: true })).toBeVisible();
    await page
      .getByRole("region", { name: "対戦の一時情報", exact: true })
      .getByLabel("対戦ID", { exact: true })
      .fill(battleId);
    if (operation === "create") {
      await page
        .getByLabel("新規一時情報の個体ID", { exact: true })
        .fill(battleId);
      await page.getByRole("button", { name: "一時情報を新規作成" }).click();
    } else {
      await page
        .getByRole("button", { name: "一時情報を確認", exact: true })
        .click();
      if (operation === "edit") {
        await page
          .getByLabel("判明した技ID（空白または改行区切り）")
          .fill("protect");
        await expect(
          page.getByRole("button", { name: "保存済み要求の競合を確認" }),
        ).toBeDisabled();
        await page
          .getByRole("button", { name: "判明情報を保存して同期" })
          .click();
      } else {
        await page.getByRole("button", { name: "対戦を終了する" }).click();
      }
    }
    await expect(
      page.getByLabel("対戦の一時情報", { exact: true }).getByRole("alert"),
    ).toBeVisible();
    await expect(page.getByText("未同期 1 件", { exact: true })).toBeVisible();
    await expect(
      page.getByRole("button", { name: "保存済み要求の競合を確認" }),
    ).toBeEnabled();
    const original = await stored();
    expect(original.cache).toEqual(operation === "create" ? [] : [baseline]);
    expect(original.outbox).toHaveLength(1);
    expect(JSON.parse(bodies[0] ?? "")).toMatchObject({
      operation,
      baseRevision: 0,
      ...(operation === "finish"
        ? {}
        : { payload: { moves: operation === "edit" ? ["protect"] : [] } }),
    });
    authorityVisible = true;
    const compare = async () => {
      await page
        .getByRole("button", { name: "保存済み要求の競合を確認" })
        .click();
      await expect(page.getByLabel("一時情報の競合比較")).toBeVisible();
      await expect(
        page.getByLabel("一時情報のサーバー最新版", { exact: true }),
      ).toContainText("tackle");
      const replace = page.getByRole("button", {
        name: "比較した最新版へ端末の要求を再保存",
      });
      if (operation === "create" || finished)
        await expect(replace).toBeDisabled();
      else await expect(replace).toBeEnabled();
    };
    await compare();
    const beforeAbort = bodies.length;
    // Abort after both the cache put and outbox delete have been queued.
    // Real IDB must roll back the whole transaction, preserving the request.
    await page.evaluate(() => {
      const remove = IDBObjectStore.prototype.delete;
      IDBObjectStore.prototype.delete = function (key) {
        const result = remove.call(this, key);
        if (this.name === "outbox") {
          IDBObjectStore.prototype.delete = remove;
          this.transaction.abort();
        }
        return result;
      };
    });
    await page
      .getByRole("button", {
        name: "端末の要求を取り下げて比較したサーバー版を採用",
      })
      .click();
    await expect(
      page.getByLabel("対戦の一時情報", { exact: true }).getByRole("alert"),
    ).toBeVisible();
    expect(await stored()).toEqual(original);
    expect(bodies).toHaveLength(beforeAbort);
    await compare();
    const beforeAdopt = bodies.length;
    await page
      .getByRole("button", {
        name: "端末の要求を取り下げて比較したサーバー版を採用",
      })
      .click();
    await expect(page.getByText("未同期 0 件", { exact: true })).toBeVisible();
    await expect(page.getByLabel("一時情報の競合比較")).toHaveCount(0);
    await expect(page.getByLabel("確認済み一時情報")).toContainText("tackle");
    expect(await stored()).toEqual({ cache: [current], outbox: [] });
    expect(bodies).toHaveLength(beforeAdopt);
    expect(bodies.every((body) => body === bodies[0])).toBe(true);
    await page.reload();
    await page
      .getByRole("navigation", { name: "機能切り替え" })
      .getByRole("button", { name: "データ管理", exact: true })
      .click();
    await expect(page.getByText("未同期 0 件", { exact: true })).toBeVisible();
    expect(await stored()).toEqual({ cache: [current], outbox: [] });
    expect(bodies).toHaveLength(beforeAdopt);
  });
}

test("一時競合を実IDBから比較し明示的な新要求だけで再保存する", async ({
  page,
}) => {
  const battleId = "22222222-2222-4222-8222-222222222222";
  const ownerId = "temporary-conflict";
  const payload = {
    schemaVersion: 1,
    revision: 0,
    pokemonId: battleId,
    moves: [] as string[],
    abilityId: null,
    itemId: null,
  };
  let current = {
    schemaVersion: 1,
    battleId,
    ownerId,
    revision: 0,
    lastAcceptedEditAt: Date.now(),
    finishedAt: null,
    deletedAt: null,
    payload,
  };
  const bodies: string[] = [];
  let loseResponse = true;
  const accepted = new Map<string, number>();
  await page.route("**/api/me", (route) =>
    route.fulfill({ json: { id: ownerId } }),
  );
  await page.route(`**/api/temporary/${battleId}`, (route) =>
    route.fulfill({ json: current }),
  );
  await page.route(`**/api/temporary/${battleId}/sync`, async (route) => {
    const body = route.request().postData() ?? "";
    bodies.push(body);
    const mutation = JSON.parse(body);
    let revision = accepted.get(mutation.mutationId);
    if (revision === undefined) {
      if (mutation.baseRevision === 0) {
        // Another device wins only after the local request has been queued.
        current = {
          ...current,
          revision: 1,
          payload: { ...payload, moves: ["tackle"] },
        };
        return route.fulfill({
          status: 409,
          json: { code: "temporary_conflict" },
        });
      }
      expect(mutation.baseRevision).toBe(1);
      expect(mutation.payload.moves).toEqual(["protect"]);
      current = { ...current, revision: 2, payload: mutation.payload };
      revision = 2;
      accepted.set(mutation.mutationId, revision);
      if (loseResponse) return route.abort();
    }
    await route.fulfill({ json: { id: battleId, revision } });
  });
  await page.goto("/");
  await page
    .getByRole("navigation", { name: "機能切り替え" })
    .getByRole("button", { name: "データ管理", exact: true })
    .click();
  await expect(page.getByText("未同期 0 件", { exact: true })).toBeVisible();
  await page
    .getByRole("region", { name: "対戦の一時情報", exact: true })
    .getByLabel("対戦ID", { exact: true })
    .fill(battleId);
  await page
    .getByRole("button", { name: "一時情報を確認", exact: true })
    .click();
  await page.getByLabel("判明した技ID（空白または改行区切り）").fill("protect");
  await page.getByRole("button", { name: "判明情報を保存して同期" }).click();
  await expect(
    page.getByLabel("対戦の一時情報", { exact: true }).getByRole("alert"),
  ).toBeVisible();
  await expect.poll(() => bodies.length).toBeGreaterThan(0);
  const rejected = JSON.parse(bodies[0] ?? "");
  await page.getByRole("button", { name: "保存済み要求の競合を確認" }).click();
  await expect(page.getByLabel("一時情報の競合比較")).toBeVisible();
  await expect(
    page.getByLabel("一時情報の編集元", { exact: true }),
  ).not.toContainText("protect");
  await expect(
    page.getByLabel("一時情報の端末の要求", { exact: true }),
  ).toContainText("protect");
  await expect(
    page.getByLabel("一時情報のサーバー最新版", { exact: true }),
  ).toContainText("tackle");
  expect(bodies.every((body) => body === bodies[0])).toBe(true);
  await page
    .getByRole("button", { name: "比較した最新版へ端末の要求を再保存" })
    .click();
  await expect(
    page.getByLabel("対戦の一時情報", { exact: true }).getByRole("alert"),
  ).toBeVisible();
  const findReplacement = () =>
    bodies.find((body) => JSON.parse(body).baseRevision === 1);
  await expect.poll(findReplacement).toBeDefined();
  const replacement = findReplacement();
  expect(JSON.parse(replacement ?? "{}").mutationId).not.toBe(
    rejected.mutationId,
  );
  loseResponse = false;
  await page.reload();
  await page
    .getByRole("navigation", { name: "機能切り替え" })
    .getByRole("button", { name: "データ管理", exact: true })
    .click();
  await expect(page.getByText("未同期 0 件", { exact: true })).toBeVisible();
  expect(
    bodies
      .filter((body) => JSON.parse(body).baseRevision === 1)
      .every((body) => body === replacement),
  ).toBe(true);
  expect(current.revision).toBe(2);
});

for (const [kind, outcome] of (["observation", "inference"] as const).flatMap(
  (kind) =>
    ["success", "503", "disconnect", "invalid-ack"].map(
      (outcome) => [kind, outcome] as const,
    ),
)) {
  test(`${kind}の新規保存は不正下書きを保持し実outboxで確定する: ${outcome}`, async ({
    page,
  }) => {
    const battleId = "11111111-1111-4111-8111-111111111111";
    const ownerId = `create-${kind}`;
    const versions = {
      rulesetId: "synthetic",
      dataVersion: "fixture-1",
      engineVersion: "fixture-1",
    };
    const state = {
      currentHp: null,
      ranks: {
        atk: 0,
        def: 0,
        spa: 0,
        spd: 0,
        spe: 0,
        accuracy: null,
        evasion: null,
      },
      status: null,
      abilityId: null,
      itemId: { kind: "unknown" },
    };
    const screens = { reflect: null, lightScreen: null, auroraVeil: null };
    const expiresAt = new Date(Date.now() + 86_400_000).toISOString();
    const payload =
      kind === "observation"
        ? {
            schemaVersion: 1,
            revision: 0,
            id: battleId,
            battleId,
            targetPokemonId: battleId,
            eventId: battleId,
            type: "damage",
            payload: {
              before: { kind: "exact", value: 100, full: null, fainted: null },
              after: { kind: "exact", value: 50, full: null, fainted: null },
            },
            context: {
              versions,
              attacker: build,
              defender: build,
              attackerState: state,
              defenderState: state,
              moveId: "tackle",
              weather: null,
              terrain: null,
              attackerScreens: screens,
              defenderScreens: screens,
              critical: "unknown",
            },
            reliability: "unverified",
            enabled: true,
            expiresAt,
          }
        : {
            schemaVersion: 1,
            revision: 0,
            targetPokemonId: battleId,
            candidates: [],
            weightMeaning: "approximate",
            contradictions: [],
            observationIds: [],
            observationHash: "synthetic",
            search: { explored: 0, unexplored: 1, cutoffReason: "budget" },
            versions: {
              ...versions,
              inferenceVersion: "fixture-1",
              metaVersion: null,
            },
            calculatedAt: new Date().toISOString(),
            expiresAt,
          };
    let created = false;
    let connected = true;
    const requests: string[] = [];
    const envelope = {
      schemaVersion: 1,
      battleId,
      ownerId,
      revision: 0,
      lastAcceptedEditAt: Date.now(),
      finishedAt: null,
      deletedAt: null,
      payload,
    };
    await page.route("**/api/me", (route) =>
      route.fulfill({ json: { id: ownerId } }),
    );
    await page.route(`**/api/temporary/${battleId}`, (route) =>
      route.fulfill({
        status: created ? 200 : 404,
        json: created ? envelope : {},
      }),
    );
    await page.route(`**/api/temporary/${battleId}/sync`, async (route) => {
      requests.push(route.request().postData() ?? "");
      expect(JSON.parse(requests.at(-1) ?? "")).toMatchObject({
        operation: "create",
        baseRevision: 0,
        payload,
      });
      created = true;
      if (outcome === "503") return route.fulfill({ status: 503, json: {} });
      if (outcome === "disconnect") return route.abort();
      if (outcome === "invalid-ack")
        return route.fulfill({ json: { id: battleId, revision: -1 } });
      if (!connected) await route.abort();
      else await route.fulfill({ json: { id: battleId, revision: 0 } });
    });
    await page.goto("/");
    await page
      .getByRole("navigation", { name: "機能切り替え" })
      .getByRole("button", { name: "データ管理", exact: true })
      .click();
    await expect(page.getByText("未同期 0 件", { exact: true })).toBeVisible();
    await page
      .getByRole("region", { name: "対戦の一時情報", exact: true })
      .getByLabel("対戦ID", { exact: true })
      .fill(battleId);
    await page.getByLabel("新規保存する情報の種類").selectOption(kind);
    const draft = page.getByLabel("新規保存する情報のJSON");
    await draft.fill("{");
    await page
      .getByRole("button", { name: "観測・推定結果を新規保存して同期" })
      .click();
    await expect(
      page.getByLabel("対戦の一時情報", { exact: true }).getByRole("alert"),
    ).toBeVisible();
    await expect(draft).toHaveValue("{");
    expect(requests).toHaveLength(0);
    if (kind === "inference") {
      const oversized = JSON.stringify({
        ...payload,
        // 1 MiB の長い単語を Chromium が折り返す時間を避け、同じバイト数で上限を検証する。
        observationHash: "".padEnd(TEMPORARY_BYTES, "xxxxxxx "),
      });
      await draft.fill(oversized);
      await page
        .getByRole("button", { name: "観測・推定結果を新規保存して同期" })
        .click();
      await expect(
        page.getByLabel("対戦の一時情報", { exact: true }).getByRole("alert"),
      ).toContainText("確認できません");
      await expect(draft).toHaveValue(oversized);
      expect(requests).toHaveLength(0);
      await expect(
        page.getByText("未同期 0 件", { exact: true }),
      ).toBeVisible();
    }
    await draft.fill(JSON.stringify(payload));
    await page
      .getByRole("button", { name: "観測・推定結果を新規保存して同期" })
      .click();
    await expect.poll(() => requests.length).toBeGreaterThan(0);
    await expect(draft).toHaveValue("");
    if (outcome !== "success") {
      await expect(
        page.getByLabel("対戦の一時情報", { exact: true }).getByRole("alert"),
      ).toContainText("確認できません");
      await expect(
        page.getByText("未同期 1 件", { exact: true }),
      ).toBeVisible();
      await expect(page.getByLabel("確認済み一時情報")).toHaveCount(0);
      const pending = await page.evaluate(async (owner) => {
        const db = await new Promise<IDBDatabase>((resolve, reject) => {
          const opening = indexedDB.open(`poke-ciel-temporary-v1:${owner}`, 2);
          opening.onsuccess = () => resolve(opening.result);
          opening.onerror = () => reject(opening.error);
        });
        try {
          return await new Promise<unknown[]>((resolve, reject) => {
            const tx = db.transaction("outbox", "readonly");
            const request = tx.objectStore("outbox").getAll();
            tx.oncomplete = () => resolve(request.result);
            tx.onabort = tx.onerror = () => reject(tx.error);
          });
        } finally {
          db.close();
        }
      }, ownerId);
      expect(pending).toHaveLength(1);
      expect(pending[0]).toMatchObject({ mutation: { payload } });
      await expect(draft).toHaveValue("");
      return;
    }
    await expect(page.getByText("未同期 0 件", { exact: true })).toBeVisible();
    connected = true;
    await page.reload();
    await page
      .getByRole("navigation", { name: "機能切り替え" })
      .getByRole("button", { name: "データ管理", exact: true })
      .click();
    await expect(page.getByText("未同期 0 件", { exact: true })).toBeVisible();
    expect(requests).toHaveLength(1);
    expect(requests.every((body) => body === requests[0])).toBe(true);
    await page
      .getByRole("region", { name: "対戦の一時情報", exact: true })
      .getByLabel("対戦ID", { exact: true })
      .fill(battleId);
    await page
      .getByRole("button", { name: "一時情報を確認", exact: true })
      .click();
    await expect(page.getByLabel("確認済み一時情報")).toContainText(expiresAt);
    if (kind === "inference") {
      const edits: string[] = [];
      let acceptEdit = false;
      await page.route(`**/api/temporary/${battleId}/sync`, async (route) => {
        const body = route.request().postData() ?? "";
        edits.push(body);
        const mutation = JSON.parse(body);
        expect(mutation).toMatchObject({
          operation: "edit",
          baseRevision: 0,
          payload: { ...payload, observationHash: "edited" },
        });
        if (!acceptEdit) return route.abort();
        Object.assign(envelope, {
          revision: 1,
          lastAcceptedEditAt: Date.now(),
          payload: mutation.payload,
        });
        await route.fulfill({ json: { id: battleId, revision: 1 } });
      });
      const editor = page.getByLabel("保存済み推定結果のJSON");
      await editor.fill("{");
      await page
        .getByRole("button", { name: "推定結果を保存して同期" })
        .click();
      await expect(
        page.getByLabel("対戦の一時情報", { exact: true }).getByRole("alert"),
      ).toContainText("共通契約");
      await expect(editor).toHaveValue("{");
      await expect(page.getByLabel("確認済み一時情報")).toBeVisible();
      expect(edits).toHaveLength(0);
      await editor.fill(
        JSON.stringify({ ...payload, observationHash: "edited" }),
      );
      await page
        .getByRole("button", { name: "推定結果を保存して同期" })
        .click();
      await expect.poll(() => edits.length).toBeGreaterThan(0);
      await expect(
        page.getByText("未同期 1 件", { exact: true }),
      ).toBeVisible();
      acceptEdit = true;
      await page.reload();
      await page
        .getByRole("navigation", { name: "機能切り替え" })
        .getByRole("button", { name: "データ管理", exact: true })
        .click();
      await expect(
        page.getByText("未同期 0 件", { exact: true }),
      ).toBeVisible();
      expect(edits.length).toBeGreaterThanOrEqual(2);
      expect(edits.every((body) => body === edits[0])).toBe(true);
      await page
        .getByRole("region", { name: "対戦の一時情報", exact: true })
        .getByLabel("対戦ID", { exact: true })
        .fill(battleId);
      await page
        .getByRole("button", { name: "一時情報を確認", exact: true })
        .click();
      await expect(page.getByLabel("保存済み推定結果のJSON")).toHaveValue(
        /edited/,
      );
      // Another device updates after this editor opened. The old draft must
      // never be silently rebased onto its freshly fetched revision.
      const sentBeforeConflict = edits.length;
      Object.assign(envelope, {
        revision: 2,
        payload: { ...payload, observationHash: "other-device" },
      });
      await page
        .getByLabel("保存済み推定結果のJSON")
        .fill(
          JSON.stringify({ ...payload, observationHash: "stale-local-draft" }),
        );
      await page
        .getByRole("button", { name: "推定結果を保存して同期" })
        .click();
      await expect(
        page.getByLabel("対戦の一時情報", { exact: true }).getByRole("alert"),
      ).toContainText("確認できません");
      expect(edits).toHaveLength(sentBeforeConflict);
      await expect(editor).toHaveValue(/stale-local-draft/);
      await expect(editor).toBeDisabled();

      await expect(
        page.getByText("未同期 0 件", { exact: true }),
      ).toBeVisible();
      await page
        .getByRole("button", { name: "一時情報を確認", exact: true })
        .click();
      await expect(page.getByLabel("保存済み推定結果のJSON")).toHaveValue(
        /other-device/,
      );
    }
    await draft.fill(JSON.stringify(payload));
    await page.evaluate(() => window.dispatchEvent(new Event("offline")));
    await expect(draft).toHaveValue("");
    await expect(page.getByLabel("確認済み一時情報")).toHaveCount(0);
  });
}
