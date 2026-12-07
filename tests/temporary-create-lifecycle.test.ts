import { afterEach, expect, it, vi } from "vitest";
import { createApi } from "../apps/api/src/app.mjs";
import {
  ResourceError,
  Resources,
} from "../packages/database/src/resources.mjs";
import { TemporaryBattles } from "../packages/database/src/temporary.mjs";

afterEach(() => vi.restoreAllMocks());

it.each([
  "active",
  "missing",
  "finished",
])("一時情報作成は長期対戦の終了状態を検査する (%s)", async (status) => {
  vi.spyOn(Resources.prototype, "approved").mockResolvedValue(undefined);
  const read = vi.spyOn(Resources.prototype, "read");
  if (status === "missing")
    read.mockRejectedValue(new ResourceError(404, "not_found"));
  else read.mockResolvedValue({ payload: JSON.stringify({ status }) });
  const write = vi
    .spyOn(TemporaryBattles.prototype, "writeEnvelope")
    .mockResolvedValue({ id: "created", revision: 0 });
  const origin = "https://example.test";
  const db = {
    prepare: () => ({
      bind: () => ({ first: async () => ({ finished_at: null }) }),
    }),
  };
  const app = createApi(db, { origin }, {
    api: { getSession: async () => ({ user: { id: "owner" } }) },
  } as unknown as Parameters<typeof createApi>[2]);
  const battleId = crypto.randomUUID();
  const response = await app.request(
    `${origin}/api/temporary/${battleId}/create`,
    {
      method: "POST",
      headers: { origin },
      body: JSON.stringify({ payload: {} }),
    },
    { TEMPORARY_DB: {} },
  );
  expect(response.status).toBe(status === "finished" ? 409 : 201);
  expect(read).toHaveBeenCalledWith("owner", battleId, true);
  expect(write).toHaveBeenCalledTimes(status === "finished" ? 0 : 1);
  if (status === "finished") {
    const sync = await app.request(
      `${origin}/api/temporary/${battleId}/sync`,
      {
        method: "POST",
        headers: { origin },
        body: JSON.stringify({ operation: "create" }),
      },
      { TEMPORARY_DB: {} },
    );
    expect(sync.status).toBe(400);
  }
});

it("一時DB未設定でも終了保存と終了確認を完了でき、DB誤設定は成功扱いしない", async () => {
  vi.spyOn(Resources.prototype, "approved").mockResolvedValue(undefined);
  const mutate = vi
    .spyOn(Resources.prototype, "mutate")
    .mockResolvedValue({ revision: 1 });
  const db = {};
  const origin = "https://example.test";
  const app = createApi(db, { origin }, {
    api: { getSession: async () => ({ user: { id: "owner" } }) },
  } as unknown as Parameters<typeof createApi>[2]);
  const battleId = crypto.randomUUID();
  for (const env of [{}, { TEMPORARY_DB: db }]) {
    const response = await app.request(
      `${origin}/api/sync`,
      {
        method: "POST",
        headers: { origin },
        body: JSON.stringify({
          resourceId: battleId,
          payload: { kind: "battle", status: "finished" },
        }),
      },
      env,
    );
    expect(response.status).toBe("TEMPORARY_DB" in env ? 503 : 200);
    const confirmation = await app.request(
      `${origin}/api/temporary/${battleId}`,
      {},
      env,
    );
    expect(confirmation.status).toBe(503);
    expect(confirmation.headers.get("X-Temporary-Disabled")).toBe(
      "TEMPORARY_DB" in env ? null : "true",
    );
  }
  expect(mutate).toHaveBeenCalledTimes(2);
});
