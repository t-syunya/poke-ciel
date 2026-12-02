import { createServer } from "node:net";
import { DatabaseSync } from "node:sqlite";
import { getMigrations } from "better-auth/db/migration";
import { Miniflare } from "miniflare";
import { expect, it } from "vitest";
import {
  applicationDDL,
  authOptions,
  createSpike,
} from "../scripts/auth/spike.mjs";

it("runs Better Auth migrations and Hono authorization against local D1", async () => {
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
