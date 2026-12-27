import { readFileSync } from "node:fs";
import { createServer } from "node:net";
import { DatabaseSync } from "node:sqlite";
import { getMigrations } from "better-auth/db/migration";
import { Miniflare } from "miniflare";
import { expect, it } from "vitest";
import { createApi } from "../apps/api/src/app.mjs";
import { createAuth } from "../apps/api/src/auth.mjs";
import { Resources } from "../packages/database/src/resources.mjs";
import { TemporaryBattles } from "../packages/database/src/temporary.mjs";
import { syncTemporary } from "../packages/database/src/temporary-sync.mjs";
import {
  type Battle,
  finishBattle,
  prepareBattle,
  revealBattleInfo,
  setOpponent,
  setSelection,
} from "../packages/domain/src/battle";
import {
  individualSchema,
  partySchema,
  showdownIdSchema,
} from "../packages/domain/src/index";
import { exportHistoryJson } from "../packages/history/src/export-json";
import {
  sweepTemporary,
  TEMPORARY_MS,
} from "../packages/storage/src/retention.mjs";
import { Snapshots, sha256 } from "../packages/storage/src/snapshots.mjs";
import {
  applicationDDL,
  authOptions,
  createSpike,
} from "../scripts/auth/spike.mjs";
import { battleResource } from "./fixtures/battle-resource.mjs";

async function requireLoopback() {
  // Miniflare starts its own loopback server without forwarding listen errors.
  // Fail explicitly before starting it in environments that forbid TCP sockets;
  // never turn an unavailable D1 runtime into a successful or skipped check.
  await new Promise<void>((resolve, reject) => {
    const server = createServer();
    server.once("error", (cause) => {
      reject(
        new Error(
          "D1 integration requires TCP listen on 127.0.0.1. Run the mandatory check in a socket-enabled validation environment.",
          { cause },
        ),
      );
    });
    server.listen(0, "127.0.0.1", () => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
  });
}

it("M05 real D1 preserves captured builds, unknown selections and revealed facts through terminal replay", async () => {
  await requireLoopback();
  const mf = new Miniflare({
    modules: true,
    script: "export default { fetch() { return new Response('local only') } }",
    compatibilityDate: "2026-07-30",
    d1Databases: ["DB"],
    persist: false,
  });
  try {
    const db = await mf.getD1Database("DB");
    for (const name of [
      "0000_auth.sql",
      "0001_resources.sql",
      "0002_battle_retirement.sql",
    ]) {
      const sql = readFileSync(
        new URL(`../packages/database/migrations/${name}`, import.meta.url),
        "utf8",
      );
      for (const statement of sql.replace(/^\s*--[^\n]*/gm, "").split(";"))
        if (statement.trim()) await db.prepare(statement).run();
    }
    for (const owner of ["owner", "other"]) {
      await db
        .prepare(
          "INSERT INTO user(id,name,email,emailVerified,createdAt,updatedAt) VALUES (?,?,?,1,0,0)",
        )
        .bind(owner, owner, `${owner}@example.test`)
        .run();
      await db
        .prepare("INSERT INTO resource_access VALUES (?,'approved','member')")
        .bind(owner)
        .run();
    }
    const build = JSON.parse(
      readFileSync(
        new URL("./fixtures/domain/build-v1.json", import.meta.url),
        "utf8",
      ),
    );
    const individual = individualSchema.parse({
      schemaVersion: 1,
      revision: 0,
      kind: "individual",
      id: build.id,
      build,
      boxId: null,
      memo: "source",
    });
    const versions = {
      rulesetId: "test",
      dataVersion: "test",
      engineVersion: "m02-v2",
    };
    const party = partySchema.parse({
      schemaVersion: 1,
      revision: 0,
      kind: "party",
      id: crypto.randomUUID(),
      name: "M05",
      ...versions,
      slots: [individual.id, null, null, null, null, null],
    });
    const resources = new Resources(db, () => 1000);
    await resources.create("owner", individual);
    await resources.create("owner", party);
    let battle = prepareBattle(
      party,
      [individual],
      versions,
      () => ({ status: "legal", reasons: [] }),
      {
        id: crypto.randomUUID(),
        startedAt: "2026-12-06T00:00:00.000Z",
        nextPokemonId: () => crypto.randomUUID(),
      },
    );
    const opponentId = crypto.randomUUID();
    battle = setOpponent(battle, 0, build.speciesId, opponentId);
    const own = battle.own[0];
    const opponent = battle.opponent[0];
    if (!own || !opponent) throw new Error("Missing fixture members");
    battle = setSelection(battle, "own", own.id, {
      status: "selected",
      order: 1,
    });
    battle = revealBattleInfo(battle, {
      ...opponent.revealed,
      moves: [showdownIdSchema.parse("tackle")],
      abilityId: showdownIdSchema.parse("pressure"),
      itemId: null,
    });
    await expect(resources.create("other", battle)).rejects.toMatchObject({
      status: 404,
    });
    await resources.create("owner", battle);
    await expect(resources.read("other", battle.id)).rejects.toMatchObject({
      status: 404,
    });
    const lease = await resources.lease("owner", battle.id);
    const mutation = {
      schemaVersion: 1,
      resourceId: battle.id,
      baseRevision: 0,
      mutationId: crypto.randomUUID(),
      leaseToken: lease.token,
      payload: finishBattle(battle, {
        outcome: "win",
        reason: "manual",
        tags: ["M05"],
        memo: "result",
        finishedAt: "2026-12-06T00:01:00.000Z",
      }),
    };
    const response = await resources.mutate("owner", mutation);
    expect(response).toEqual({ resourceId: battle.id, revision: 1 });
    expect(await resources.mutate("owner", mutation)).toEqual(response);
    const saved = JSON.parse(
      (await resources.read("owner", battle.id)).payload,
    );
    expect(saved.latest).toBeNull();
    expect(saved.own[0].startBuild).toEqual(individual.build);
    expect(saved.own[0].selection).toEqual({ status: "selected", order: 1 });
    expect(saved.opponent[0].selection).toEqual({
      status: "unknown",
      order: null,
    });
    expect(saved.opponent[0].revealed).toEqual(battle.opponent[0]?.revealed);
    expect(saved.result).toEqual(mutation.payload.result);
    await expect(
      resources.mutate("owner", {
        ...mutation,
        baseRevision: 1,
        mutationId: crypto.randomUUID(),
        payload: saved,
      }),
    ).rejects.toMatchObject({ status: 409, message: "battle_finished" });
    expect(
      JSON.parse((await resources.read("owner", battle.id)).payload),
    ).toEqual(saved);
  } finally {
    await mf.dispose();
  }
}, 30000);

it("product Hono verifies signed DB sessions and rechecks access on real D1", async () => {
  await requireLoopback();
  const mf = new Miniflare({
    modules: true,
    script: "export default { fetch() { return new Response('local only') } }",
    compatibilityDate: "2026-07-30",
    d1Databases: ["DB", "TEMPORARY_DB"],
    persist: false,
  });
  try {
    const db = await mf.getD1Database("DB");
    for (const name of [
      "0000_auth.sql",
      "0001_resources.sql",
      "0002_battle_retirement.sql",
    ]) {
      const ddl = readFileSync(
        new URL(`../packages/database/migrations/${name}`, import.meta.url),
        "utf8",
      );
      for (const statement of ddl.replace(/^\s*--[^\n]*/gm, "").split(";"))
        if (statement.trim()) await db.prepare(statement).run();
    }
    await db
      .prepare(
        "INSERT INTO user(id,name,email,emailVerified,createdAt,updatedAt) VALUES ('owner','fixture','owner@example.test',1,0,0)",
      )
      .run();
    await db
      .prepare(
        "INSERT INTO resource_access VALUES ('owner','pending','member')",
      )
      .run();
    const config = {
      origin: "https://example.test",
      secret: "fixture-only-secret-at-least-32-characters",
      discord: { clientId: "fixture", clientSecret: "fixture" },
      google: { clientId: "fixture", clientSecret: "fixture" },
    };
    const auth = createAuth(db, config);
    const context = await auth.$context;
    // Create a fixture through the real adapter; no password route or provider
    // call is enabled. This tests DB sessions, not the external OAuth protocol.
    const session = await context.internalAdapter.createSession("owner");
    const key = await crypto.subtle.importKey(
      "raw",
      new TextEncoder().encode(config.secret),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"],
    );
    const signature = await crypto.subtle.sign(
      "HMAC",
      key,
      new TextEncoder().encode(session.token),
    );
    const name = context.authCookies.sessionToken.name;
    const cookie = `${name}=${encodeURIComponent(`${session.token}.${Buffer.from(signature).toString("base64")}`)}`;
    const app = createApi(db, config, auth);
    const request = (value = cookie) =>
      app.request(`${config.origin}/api/me`, { headers: { cookie: value } });
    expect((await request("")).status).toBe(401);
    expect((await request(`${name}=invalid`)).status).toBe(401);
    expect((await request()).status).toBe(403);
    await db
      .prepare(
        "UPDATE resource_access SET status='approved' WHERE user_id='owner'",
      )
      .run();
    const approved = await request();
    expect(approved.status).toBe(200);
    expect(await approved.json()).toEqual({ id: "owner" });
    expect(approved.headers.get("cache-control")).toBe("no-store");
    await db
      .prepare(
        "INSERT INTO user(id,name,email,emailVerified,createdAt,updatedAt) VALUES ('other','fixture','other@example.test',1,0,0)",
      )
      .run();
    await db
      .prepare(
        "INSERT INTO resource_access VALUES ('other','approved','member')",
      )
      .run();
    const otherSession = await context.internalAdapter.createSession("other");
    const otherSignature = await crypto.subtle.sign(
      "HMAC",
      key,
      new TextEncoder().encode(otherSession.token),
    );
    const otherCookie = `${name}=${encodeURIComponent(`${otherSession.token}.${Buffer.from(otherSignature).toString("base64")}`)}`;
    const resourceRequest = (
      path: string,
      options: {
        method?: string;
        body?: unknown;
        cookie?: string;
        expectedOwner?: string;
      } = {},
    ) =>
      app.request(`${config.origin}/api/${path}`, {
        method: options.method ?? "GET",
        headers: {
          origin: config.origin,
          cookie: options.cookie ?? cookie,
          ...(options.expectedOwner === undefined
            ? {}
            : { "X-Expected-Owner": options.expectedOwner }),
        },
        ...(options.body === undefined
          ? {}
          : { body: JSON.stringify(options.body) }),
      });
    const trashBox = {
      schemaVersion: 1,
      revision: 0,
      id: crypto.randomUUID(),
      kind: "box",
      name: "D1 trash",
    };
    expect(
      (
        await resourceRequest("resources", {
          method: "POST",
          body: trashBox,
        })
      ).status,
    ).toBe(201);
    const trashLease = await (
      await resourceRequest(`resources/${trashBox.id}/lease`, {
        method: "POST",
        body: { previousToken: null },
      })
    ).json();
    const trashInput = {
      baseRevision: 0,
      mutationId: crypto.randomUUID(),
      leaseToken: trashLease.token,
    };
    expect(
      (
        await resourceRequest(`resources/${trashBox.id}/trash`, {
          method: "POST",
          body: trashInput,
        })
      ).status,
    ).toBe(200);
    const ownerTrash = await resourceRequest("resources/trash?kind=box");
    expect(ownerTrash.status).toBe(200);
    expect((await ownerTrash.json()).items).toMatchObject([
      { resourceId: trashBox.id, payload: { name: "D1 trash" } },
    ]);
    const otherTrash = await resourceRequest("resources/trash", {
      cookie: otherCookie,
    });
    expect(otherTrash.status).toBe(200);
    expect(await otherTrash.json()).toEqual({ items: [], nextCursor: null });
    expect(
      (
        await resourceRequest("resources/trash", {
          expectedOwner: "other",
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await resourceRequest(`resources/${trashBox.id}/restore`, {
          method: "POST",
          cookie: otherCookie,
          body: {
            ...trashInput,
            baseRevision: 1,
            mutationId: crypto.randomUUID(),
          },
        })
      ).status,
    ).toBe(404);
    expect(
      (
        await resourceRequest(`resources/${trashBox.id}/restore`, {
          method: "POST",
          body: {
            ...trashInput,
            baseRevision: 1,
            mutationId: crypto.randomUUID(),
          },
        })
      ).status,
    ).toBe(200);
    expect(await (await resourceRequest("resources/trash")).json()).toEqual({
      items: [],
      nextCursor: null,
    });
    const historyTemplate = battleResource();
    const historyBattle = (memo: string, startedAt: string) =>
      finishBattle(
        setOpponent(
          { ...historyTemplate, id: crypto.randomUUID(), startedAt },
          0,
          "pikachu",
          crypto.randomUUID(),
        ),
        {
          outcome: "win",
          reason: "",
          tags: ["import"],
          memo,
          finishedAt: "2026-12-06T00:10:00.000Z",
        },
      );
    const historySources = [
      historyBattle("newer", "2026-12-06T00:02:00.000Z"),
      historyBattle("older", "2026-12-06T00:01:00.000Z"),
    ];
    const historyText = exportHistoryJson(historySources);
    const exported = JSON.parse(historyText) as { battles: Battle[] };
    for (const battle of exported.battles)
      await db
        .prepare(
          "INSERT INTO resources(id,owner_id,revision,payload) VALUES (?,?,?,?)",
        )
        .bind(battle.id, "owner", battle.revision, JSON.stringify(battle))
        .run();
    type Stored = {
      id: string;
      owner_id: string;
      revision: number;
      payload: string;
    };
    const ownerRows = async () =>
      (
        await db
          .prepare(
            "SELECT id,owner_id,revision,payload FROM resources WHERE owner_id='owner' ORDER BY id",
          )
          .all()
      ).results as Stored[];
    const otherRows = async () =>
      (
        await db
          .prepare(
            "SELECT id,owner_id,revision,payload FROM resources WHERE owner_id='other' ORDER BY id",
          )
          .all()
      ).results as Stored[];
    const mutationCount = async () =>
      (
        await db
          .prepare("SELECT COUNT(*) AS count FROM resource_mutations")
          .first<{ count: number }>()
      )?.count ?? 0;
    const historyImport = (text: string, value = cookie) =>
      app.request(`${config.origin}/api/history/import`, {
        method: "POST",
        headers: {
          origin: config.origin,
          ...(value ? { cookie: value } : {}),
          "content-type": "application/json",
        },
        body: text,
      });
    const originalIds = new Set<string>(
      exported.battles.map((battle) => battle.id),
    );
    const originalOwnerRows = await ownerRows();
    const originalsBefore = originalOwnerRows.filter((row) =>
      originalIds.has(row.id),
    );
    const originalCount = originalOwnerRows.length;
    const otherBefore = await otherRows();
    const mutationsBefore = await mutationCount();
    expect((await historyImport(historyText, "")).status).toBe(401);
    expect((await ownerRows()).length).toBe(originalCount);
    const importResponse = await historyImport(historyText);
    expect(importResponse.status).toBe(200);
    const importedHistory = (await importResponse.json()) as {
      imported: number;
      resourceIds: string[];
    };
    expect(importedHistory.imported).toBe(exported.battles.length);
    expect(importedHistory.resourceIds).toHaveLength(exported.battles.length);
    const afterImport = await ownerRows();
    expect(afterImport).toHaveLength(originalCount + exported.battles.length);
    expect(afterImport.filter((row) => originalIds.has(row.id))).toEqual(
      originalsBefore,
    );
    expect(await otherRows()).toEqual(otherBefore);
    expect(await mutationCount()).toBe(mutationsBefore);
    const importedBattles: Battle[] = [];
    for (const id of importedHistory.resourceIds) {
      expect(originalIds.has(id)).toBe(false);
      const row = afterImport.find((candidate) => candidate.id === id);
      expect(row?.owner_id).toBe("owner");
      if (!row) throw new Error("Missing imported battle");
      const payload = JSON.parse(row.payload) as Battle;
      expect(payload.id).toBe(row.id);
      expect(row.revision).toBe(payload.revision);
      importedBattles.push(payload);
    }
    const sourceByMemo = new Map(
      exported.battles.map((battle) => [battle.result?.memo, battle]),
    );
    const importedPartyIds = new Set<string>();
    for (const payload of importedBattles) {
      const source = sourceByMemo.get(payload.result?.memo ?? "");
      const sourceOpponent = source?.opponent[0];
      const opponent = payload.opponent[0];
      if (!source || !sourceOpponent || !opponent)
        throw new Error("Missing imported opponent");
      expect(payload.partyId).not.toBe(source.partyId);
      expect(opponent.id).not.toBe(sourceOpponent.id);
      expect(opponent.revealed.pokemonId).toBe(opponent.id);
      importedPartyIds.add(payload.partyId);
    }
    expect(importedPartyIds.size).toBe(1);
    expect(exportHistoryJson(historySources)).toBe(historyText);
    const rollbackText = exportHistoryJson([
      historyBattle("rollback-survivor", "2026-12-06T00:04:00.000Z"),
      historyBattle("rollback-second", "2026-12-06T00:03:00.000Z"),
    ]);
    const beforeRollback = (await ownerRows()).length;
    await db
      .prepare(
        "CREATE TRIGGER fail_history_import BEFORE INSERT ON resources WHEN NEW.owner_id='owner' AND json_extract(NEW.payload,'$.result.memo')='rollback-second' BEGIN SELECT RAISE(ABORT,'injected history failure'); END",
      )
      .run();
    expect((await historyImport(rollbackText)).status).toBe(503);
    expect((await ownerRows()).length).toBe(beforeRollback);
    expect(await mutationCount()).toBe(mutationsBefore);
    expect(
      await db
        .prepare(
          "SELECT COUNT(*) AS count FROM resources WHERE owner_id='owner' AND json_extract(payload,'$.result.memo') IN ('rollback-survivor','rollback-second')",
        )
        .first(),
    ).toEqual({ count: 0 });
    const temporaryDb = await mf.getD1Database("TEMPORARY_DB");
    const temporaryDDL = readFileSync(
      new URL(
        "../packages/database/temporary-migrations/0000_temporary.sql",
        import.meta.url,
      ),
      "utf8",
    );
    for (const statement of temporaryDDL
      .replace(/^\s*--[^\n]*/gm, "")
      .split(";"))
      if (statement.trim()) await temporaryDb.prepare(statement).run();
    const mutationDDL = readFileSync(
      new URL(
        "../packages/database/temporary-migrations/0001_mutations.sql",
        import.meta.url,
      ),
      "utf8",
    ).replace(/^\s*--[^\n]*/gm, "");
    // A trigger is one prepared statement, including its internal semicolon.
    const [mutationTables, mutationTrigger] =
      mutationDDL.split("CREATE TRIGGER");
    if (!mutationTables || !mutationTrigger)
      throw new Error("temporary mutation migration is incomplete");
    for (const statement of mutationTables.split(";"))
      if (statement.trim()) await temporaryDb.prepare(statement).run();
    await temporaryDb.prepare(`CREATE TRIGGER${mutationTrigger}`).run();
    const battleId = "00000000-0000-4000-8000-000000000001";
    const payload = {
      schemaVersion: 1,
      revision: 0,
      pokemonId: battleId,
      moves: [],
      abilityId: null,
      itemId: null,
    };
    await new TemporaryBattles(temporaryDb, () => 1000).create(
      "owner",
      battleId,
      payload,
    );
    let temporaryNow = 2000;
    const temporaryApi = createApi(db, config, auth, () => temporaryNow);
    const writeBattleId = "00000000-0000-4000-8000-000000000099";
    const writeTemporary = (
      operation: string,
      input: unknown,
      value = cookie,
    ) =>
      temporaryApi.request(
        `${config.origin}/api/temporary/${writeBattleId}/${operation}`,
        {
          method: "POST",
          headers: { origin: config.origin, cookie: value },
          body: JSON.stringify(input),
        },
        { TEMPORARY_DB: temporaryDb },
      );
    expect((await writeTemporary("create", { payload }, "")).status).toBe(401);
    expect((await writeTemporary("create", { payload })).status).toBe(201);
    expect((await writeTemporary("create", { payload })).status).toBe(409);
    const createId = crypto.randomUUID();
    const createInput = {
      schemaVersion: 1,
      mutationId: crypto.randomUUID(),
      baseRevision: 0,
      operation: "create",
      payload,
    };
    const createRequest = () =>
      temporaryApi.request(
        `${config.origin}/api/temporary/${createId}/sync`,
        {
          method: "POST",
          headers: { origin: config.origin, cookie },
          body: JSON.stringify(createInput),
        },
        { TEMPORARY_DB: temporaryDb },
      );
    const creates = await Promise.all([createRequest(), createRequest()]);
    for (const response of creates) {
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ id: createId, revision: 0 });
    }
    expect((await createRequest()).status).toBe(200);
    expect(
      await temporaryDb
        .prepare(
          "SELECT revision,last_accepted_edit_at FROM temporary_battles WHERE id=?",
        )
        .bind(createId)
        .first(),
    ).toEqual({ revision: 0, last_accepted_edit_at: 2000 });
    temporaryNow++;
    expect(
      (await writeTemporary("edit", { payload, revision: 0 })).status,
    ).toBe(200);
    expect(
      (await writeTemporary("edit", { payload, revision: 0 })).status,
    ).toBe(409);
    const written = await new TemporaryBattles(
      temporaryDb,
      () => temporaryNow,
    ).readEnvelope("owner", writeBattleId);
    expect(written?.revision).toBe(1);
    expect(written?.lastAcceptedEditAt).toBe(temporaryNow);
    temporaryNow++;
    const syncEdit = {
      schemaVersion: 1,
      mutationId: "00000000-0000-4000-8000-000000000097",
      baseRevision: 1,
      operation: "edit",
      payload,
    };
    const synced = await writeTemporary("sync", syncEdit);
    expect(synced.status).toBe(200);
    expect(await synced.json()).toEqual({ id: writeBattleId, revision: 2 });
    temporaryNow++;
    expect((await writeTemporary("sync", syncEdit)).status).toBe(200);
    expect(
      (
        await new TemporaryBattles(
          temporaryDb,
          () => temporaryNow,
        ).readEnvelope("owner", writeBattleId)
      )?.lastAcceptedEditAt,
    ).toBe(2002);
    expect(
      (
        await writeTemporary("sync", {
          ...syncEdit,
          payload: { ...payload, moves: ["tackle"] },
        })
      ).status,
    ).toBe(409);
    const syncFinish = {
      schemaVersion: 1,
      mutationId: "00000000-0000-4000-8000-000000000096",
      baseRevision: 2,
      operation: "finish",
    };
    const concurrentFinishes = await Promise.all([
      writeTemporary("sync", syncFinish),
      writeTemporary("sync", syncFinish),
    ]);
    expect(concurrentFinishes.map((response) => response.status)).toEqual([
      200, 200,
    ]);
    expect(
      await new TemporaryBattles(temporaryDb, () => temporaryNow).readEnvelope(
        "owner",
        writeBattleId,
      ),
    ).toMatchObject({
      revision: 3,
      lastAcceptedEditAt: 2002,
      finishedAt: 2003,
    });
    const importEnvelope = await new TemporaryBattles(
      temporaryDb,
      () => temporaryNow,
    ).readEnvelope("owner", writeBattleId);
    const syncImport = {
      schemaVersion: 1,
      mutationId: crypto.randomUUID(),
      baseRevision: 3,
      operation: "import",
      envelope: importEnvelope,
    };
    temporaryNow++;
    const syncImported = await writeTemporary("sync", syncImport);
    expect(syncImported.status).toBe(200);
    expect(await syncImported.json()).toEqual({
      id: writeBattleId,
      revision: 4,
    });
    temporaryNow++;
    expect((await writeTemporary("sync", syncImport)).status).toBe(200);
    expect(
      await new TemporaryBattles(temporaryDb, () => temporaryNow).readEnvelope(
        "owner",
        writeBattleId,
      ),
    ).toMatchObject({
      revision: 4,
      lastAcceptedEditAt: 2002,
      finishedAt: 2003,
    });
    const rollbackId = "00000000-0000-4000-8000-000000000095";
    await new TemporaryBattles(temporaryDb, () => temporaryNow).writeEnvelope(
      "owner",
      rollbackId,
      payload,
    );
    await temporaryDb
      .prepare(
        `CREATE TRIGGER reject_sync BEFORE UPDATE ON temporary_battles WHEN NEW.id='${rollbackId}' BEGIN SELECT RAISE(ABORT, 'injected sync failure'); END`,
      )
      .run();
    await expect(
      syncTemporary(
        temporaryDb,
        "owner",
        rollbackId,
        { ...syncEdit, mutationId: crypto.randomUUID(), baseRevision: 0 },
        () => temporaryNow,
      ),
    ).rejects.toThrow();
    expect(
      await temporaryDb
        .prepare("SELECT revision FROM temporary_battles WHERE id=?")
        .bind(rollbackId)
        .first(),
    ).toEqual({ revision: 0 });
    expect(
      await temporaryDb
        .prepare(
          "SELECT COUNT(*) AS count FROM temporary_mutations WHERE battle_id=?",
        )
        .bind(rollbackId)
        .first(),
    ).toEqual({ count: 0 });
    temporaryNow = 2000;
    const finishRequest = (value = cookie) =>
      temporaryApi.request(
        `${config.origin}/api/temporary/${battleId}/finish`,
        {
          method: "POST",
          headers: { cookie: value, origin: config.origin },
          body: JSON.stringify({ revision: 0 }),
        },
        { TEMPORARY_DB: temporaryDb },
      );
    expect((await finishRequest("")).status).toBe(401);
    const finishedResponse = await finishRequest();
    expect(finishedResponse.status).toBe(200);
    expect(await finishedResponse.json()).toEqual({
      id: battleId,
      revision: 1,
    });
    expect((await finishRequest()).status).toBe(409);
    const temporaryRequest = (value = cookie) =>
      temporaryApi.request(
        `${config.origin}/api/temporary/${battleId}`,
        { headers: { cookie: value } },
        { TEMPORARY_DB: temporaryDb },
      );
    expect((await temporaryRequest("")).status).toBe(401);
    const temporaryResponse = await temporaryRequest();
    expect(temporaryResponse.status).toBe(200);
    expect(temporaryResponse.headers.get("cache-control")).toBe("no-store");
    expect(await temporaryResponse.json()).toEqual({
      schemaVersion: 1,
      battleId,
      ownerId: "owner",
      revision: 1,
      lastAcceptedEditAt: 1000,
      finishedAt: 2000,
      deletedAt: null,
      payload,
    });
    const importedEnvelope = await (await temporaryRequest()).json();
    const importRequest = (value = cookie) =>
      temporaryApi.request(
        `${config.origin}/api/temporary/${battleId}/import`,
        {
          method: "POST",
          headers: { cookie: value, origin: config.origin },
          body: JSON.stringify(importedEnvelope),
        },
        { TEMPORARY_DB: temporaryDb },
      );
    expect((await importRequest("")).status).toBe(401);
    const imported = await importRequest();
    expect(imported.status).toBe(200);
    expect(await imported.json()).toEqual({ id: battleId, revision: 2 });
    expect((await importRequest()).status).toBe(409);
    temporaryNow = 2000 + TEMPORARY_MS - 1;
    expect((await temporaryRequest()).status).toBe(200);
    temporaryNow++;
    expect((await temporaryRequest()).status).toBe(404);
    expect((await importRequest()).status).toBe(400);
    expect(
      await temporaryDb
        .prepare("SELECT payload FROM temporary_battles")
        .first(),
    ).toEqual({ payload: JSON.stringify(payload) });
    temporaryNow = 2003 + TEMPORARY_MS;
    expect((await writeTemporary("sync", syncFinish)).status).toBe(409);
    await sweepTemporary(new TemporaryBattles(temporaryDb), temporaryNow);
    expect(
      await temporaryDb
        .prepare(
          "SELECT COUNT(*) AS count FROM temporary_mutations WHERE battle_id=?",
        )
        .bind(writeBattleId)
        .first(),
    ).toEqual({ count: 0 });
    await db
      .prepare(
        "UPDATE resource_access SET status='suspended' WHERE user_id='owner'",
      )
      .run();
    expect((await request()).status).toBe(403);
    expect((await resourceRequest("resources/trash")).status).toBe(403);
    expect(
      (
        await resourceRequest(`resources/${trashBox.id}/restore`, {
          method: "POST",
          body: {
            baseRevision: 1,
            mutationId: crypto.randomUUID(),
            leaseToken: crypto.randomUUID(),
          },
        })
      ).status,
    ).toBe(403);
    await db
      .prepare(
        "UPDATE resource_access SET status='approved' WHERE user_id='owner'",
      )
      .run();
    expect((await request()).status).toBe(200);
    await db
      .prepare("DELETE FROM session WHERE token=?")
      .bind(session.token)
      .run();
    expect((await request()).status).toBe(401);
    const expired = await context.internalAdapter.createSession("owner");
    // Keep a valid signature but expire its DB row, ruling out cookie-only auth.
    await db
      .prepare('UPDATE session SET "expiresAt"=0 WHERE token=?')
      .bind(expired.token)
      .run();
    const expiredSignature = await crypto.subtle.sign(
      "HMAC",
      key,
      new TextEncoder().encode(expired.token),
    );
    expect(
      (
        await request(
          `${name}=${encodeURIComponent(`${expired.token}.${Buffer.from(expiredSignature).toString("base64")}`)}`,
        )
      ).status,
    ).toBe(401);
  } finally {
    await mf.dispose();
  }
}, 30000);

it("isolates temporary D1 payloads and enforces exact expiry before cron", async () => {
  await requireLoopback();
  const mf = new Miniflare({
    modules: true,
    script: "export default { fetch() { return new Response('local only') } }",
    compatibilityDate: "2026-07-30",
    d1Databases: ["TEMPORARY", "LONG_TERM"],
    persist: false,
  });
  try {
    const db = await mf.getD1Database("TEMPORARY");
    const ddl = readFileSync(
      new URL(
        "../packages/database/temporary-migrations/0000_temporary.sql",
        import.meta.url,
      ),
      "utf8",
    );
    for (const statement of ddl.split(";"))
      if (statement.trim()) await db.prepare(statement).run();
    await db
      .prepare(
        "INSERT INTO temporary_battles VALUES ('battle','owner',0,1000,2000,NULL,'{}')",
      )
      .run();
    const store = new TemporaryBattles(db);
    const now = 2000 + TEMPORARY_MS;
    expect(await store.read("owner", "battle", now - 1)).not.toBeNull();
    expect(await store.read("other", "battle", now - 1)).toBeNull();
    expect(await store.read("owner", "battle", now)).toBeNull();
    expect(await sweepTemporary(store, now)).toEqual({ expired: 1 });
    expect(
      await db
        .prepare("SELECT payload,deleted_at FROM temporary_battles")
        .first(),
    ).toEqual({ payload: null, deleted_at: now });
    expect(await sweepTemporary(store, now)).toEqual({ expired: 0 });
    const longTerm = await mf.getD1Database("LONG_TERM");
    expect(
      await longTerm
        .prepare(
          "SELECT name FROM sqlite_master WHERE name='temporary_battles'",
        )
        .first(),
    ).toBeNull();
  } finally {
    await mf.dispose();
  }
});

it("runs Better Auth migrations and Hono authorization against local D1", async () => {
  await requireLoopback();
  const mf = new Miniflare({
    modules: true,
    script:
      "export default { fetch() { return new Response('local compatibility only') } }",
    compatibilityDate: "2026-07-30",
    d1Databases: ["DB"],
    persist: false,
  });
  try {
    const db = await mf.getD1Database("DB");
    const config = {
      origin: "http://127.0.0.1:8799",
      secret: "local-test-only-secret-32-characters-long",
      local: true,
    };
    // Compile from the actual installed schema, then apply through D1.
    const sqlite = new DatabaseSync(":memory:");
    let ddl: string;
    try {
      ddl = await (
        await getMigrations(authOptions(sqlite, config))
      ).compileMigrations();
    } finally {
      sqlite.close();
    }
    for (const statement of [...ddl.split(";"), ...applicationDDL]) {
      if (statement.trim()) await db.prepare(statement).run();
    }
    const pending = await getMigrations(authOptions(db, config));
    expect(pending.toBeCreated).toHaveLength(0);
    expect(pending.toBeAdded).toHaveLength(0);
    expect(pending.schemaProblems).toEqual([]);
    const sql = {
      first: (query: string, ...args: string[]) =>
        db
          .prepare(query)
          .bind(...args)
          .first(),
    };
    const { app } = createSpike(db, sql, config);
    async function request(path: string, cookie = "", body?: object) {
      return app.request(`${config.origin}${path}`, {
        method: body ? "POST" : "GET",
        headers: {
          cookie,
          origin: config.origin,
          "content-type": "application/json",
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
    }
    const response = await request("/api/auth/sign-up/email", "", {
      email: "d1@example.test",
      name: "D1 fixture",
      password: "fixture-password-1234",
    });
    expect(response.status).toBe(200);
    const userId = (await response.json()).user.id as string;
    const cookie = response.headers.get("set-cookie")?.split(";")[0] ?? "";
    expect(cookie).not.toBe("");
    expect((await request("/private/me")).status).toBe(401);
    expect((await request("/private/me", cookie)).status).toBe(403);
    await db
      .prepare("INSERT INTO access VALUES (?,'approved','member')")
      .bind(userId)
      .run();
    expect((await request("/private/me", cookie)).status).toBe(200);
    await db
      .prepare("INSERT INTO item VALUES ('owned',?,'original')")
      .bind(userId)
      .run();
    expect(
      (await request("/private/items/owned", cookie, { value: "updated" }))
        .status,
    ).toBe(200);
    expect((await request("/private/items/missing", cookie)).status).toBe(404);
    expect(
      (
        await request(`/private/access/${userId}`, cookie, {
          status: "approved",
        })
      ).status,
    ).toBe(403);
    await db
      .prepare("UPDATE access SET status='suspended' WHERE userId=?")
      .bind(userId)
      .run();
    expect((await request("/private/me", cookie)).status).toBe(403);
    await expect(
      db.prepare("INSERT INTO item VALUES ('orphan','absent','bad')").run(),
    ).rejects.toThrow();
    await expect(
      db
        .prepare("INSERT INTO item VALUES ('owned',?,'duplicate')")
        .bind(userId)
        .run(),
    ).rejects.toThrow();
    await expect(
      db.prepare("UPDATE access SET status='invalid'").run(),
    ).rejects.toThrow();
    await expect(
      db.batch([
        db.prepare("UPDATE item SET value='must rollback' WHERE id='owned'"),
        db.prepare("INSERT INTO item VALUES ('orphan','absent','bad')"),
      ]),
    ).rejects.toThrow();
    expect(
      await db
        .prepare("SELECT value FROM item WHERE id='owned'")
        .first("value"),
    ).toBe("updated");
    await db.prepare('DELETE FROM "user" WHERE id=?').bind(userId).run();
    expect(
      await db.prepare("SELECT count(*) AS n FROM session").first("n"),
    ).toBe(0);
    expect(await db.prepare("SELECT count(*) AS n FROM item").first("n")).toBe(
      0,
    );
    expect((await request("/private/me", cookie)).status).toBe(401);
  } finally {
    await mf.dispose();
  }
}, 30000);

it("private R2 uses real conditional writes to retain the last good master", async () => {
  await requireLoopback();
  const mf = new Miniflare({
    modules: true,
    script: "export default { fetch() { return new Response('test') } }",
    compatibilityDate: "2026-07-30",
    r2Buckets: ["DATA"],
    persist: false,
  });
  try {
    const bucket = await mf.getR2Bucket("DATA");
    const snapshots = new Snapshots(bucket, (data: unknown) => {
      expect(data).toMatchObject({ fixture: true });
    });
    const bytes = new TextEncoder().encode('{"fixture":true}');
    const manifest = {
      schemaVersion: 1,
      kind: "master",
      source: "synthetic",
      version: "fixture-v1",
      hash: await sha256(bytes),
      bytes: bytes.length,
    };
    expect(await snapshots.current()).toEqual({ status: "unavailable" });
    const first = await snapshots.promote(manifest, bytes);
    const results = await Promise.allSettled([
      snapshots.promote({ ...manifest, version: "v2" }, bytes, first.etag),
      snapshots.promote({ ...manifest, version: "v3" }, bytes, first.etag),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect((await snapshots.current()).status).toBe("fresh");
    expect((await snapshots.load(first.hash)).manifest.version).toBe(
      "fixture-v1",
    );
    await expect(
      snapshots.promote({ ...manifest, hash: "0".repeat(64) }, bytes),
    ).rejects.toThrow("hash_mismatch");
    expect((await snapshots.current()).status).toBe("fresh");
  } finally {
    await mf.dispose();
  }
}, 30000);

it.each([
  "current",
  "legacy",
])("product D1 %s batch permits one CAS winner and rolls back mutation-record failure", async (version) => {
  await requireLoopback();
  const mf = new Miniflare({
    modules: true,
    script: "export default { fetch() { return new Response('test') } }",
    compatibilityDate: "2026-07-30",
    d1Databases: ["DB"],
    persist: false,
  });
  try {
    const db = await mf.getD1Database("DB");
    for (const name of [
      "0000_auth.sql",
      "0001_resources.sql",
      "0002_battle_retirement.sql",
    ]) {
      const sql = readFileSync(
        new URL(`../packages/database/migrations/${name}`, import.meta.url),
        "utf8",
      );
      for (const statement of sql.replace(/^\s*--[^\n]*/gm, "").split(";"))
        if (statement.trim()) await db.prepare(statement).run();
    }
    await db
      .prepare(
        "INSERT INTO user(id,name,email,emailVerified,createdAt,updatedAt) VALUES ('owner','fixture','owner@example.test',1,0,0)",
      )
      .run();
    await db
      .prepare(
        "INSERT INTO resource_access VALUES ('owner','approved','member')",
      )
      .run();
    const resources = new Resources(db, () => 1000);
    const payload = JSON.parse(
      readFileSync(
        new URL("./fixtures/domain/build-v1.json", import.meta.url),
        "utf8",
      ),
    );
    await resources.create("owner", payload);
    const lease = await resources.lease("owner", payload.id);
    const input = {
      schemaVersion: 1,
      resourceId: payload.id,
      baseRevision: 0,
      mutationId: crypto.randomUUID(),
      leaseToken: lease.token,
      payload:
        version === "legacy"
          ? JSON.parse(
              readFileSync(
                new URL("./fixtures/domain/build-v0.json", import.meta.url),
                "utf8",
              ),
            )
          : payload,
    };
    const competing = { ...input, mutationId: crypto.randomUUID() };
    const results = await Promise.allSettled([
      resources.mutate("owner", input),
      resources.mutate("owner", competing),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect((await resources.read("owner", payload.id)).revision).toBe(1);
    const savedPayload = JSON.parse(
      (await resources.read("owner", payload.id)).payload,
    );
    expect(savedPayload.schemaVersion).toBe(1);
    expect(savedPayload.revision).toBe(1);
    const winner = results[0]?.status === "fulfilled" ? input : competing;
    expect(await resources.mutate("owner", winner)).toEqual({
      resourceId: payload.id,
      revision: 1,
    });
    const record = await db
      .prepare("SELECT request FROM resource_mutations")
      .first<{ request: string }>();
    expect(JSON.parse(record?.request ?? "null")).toEqual(winner);
    // Trigger body contains semicolons: submit it whole, outside the migration splitter.
    await db
      .prepare(
        "CREATE TRIGGER fail_record BEFORE INSERT ON resource_mutations BEGIN SELECT RAISE(ABORT,'fixture failure'); END",
      )
      .run();
    await expect(
      resources.mutate("owner", {
        ...input,
        baseRevision: 1,
        mutationId: crypto.randomUUID(),
        payload:
          version === "legacy" ? input.payload : { ...payload, revision: 1 },
      }),
    ).rejects.toThrow();
    expect((await resources.read("owner", payload.id)).revision).toBe(1);
  } finally {
    await mf.dispose();
  }
}, 30000);
