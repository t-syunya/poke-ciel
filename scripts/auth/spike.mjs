import { betterAuth } from "better-auth";
import { Hono } from "hono";

export function authOptions(database, config) {
  const url = new URL(config.origin);
  if (url.origin !== config.origin)
    throw new Error("canonical origin required");
  if (config.local && !["localhost", "127.0.0.1"].includes(url.hostname))
    throw new Error("loopback required");
  if (!config.secret || config.secret.length < 32)
    throw new Error("secret too short");
  const socialProviders = {};
  for (const provider of ["discord", "google"]) {
    if (!config[provider]) continue;
    if (!config[provider].clientId || !config[provider].clientSecret)
      throw new Error("incomplete provider");
    socialProviders[provider] = config[provider];
  }
  return {
    database,
    baseURL: config.origin,
    basePath: "/api/auth",
    secret: config.secret,
    trustedOrigins: [config.origin],
    socialProviders,
    emailAndPassword: { enabled: config.local === true },
    session: { cookieCache: { enabled: false } },
    account: { accountLinking: { enabled: false } },
  };
}

// Isolated compatibility spike; never mounted in the product application.
export function createSpike(database, sql, config) {
  const auth = betterAuth(authOptions(database, config));
  const app = new Hono();
  app.use("*", async (c, next) => {
    c.header("Cache-Control", "no-store");
    if (
      !["GET", "HEAD"].includes(c.req.method) &&
      c.req.header("origin") !== config.origin
    )
      return c.json({ error: "origin" }, 403);
    await next();
  });
  app.on(["GET", "POST"], "/api/auth/*", (c) => auth.handler(c.req.raw));
  app.use("/private/*", async (c, next) => {
    const session = await auth.api.getSession({ headers: c.req.raw.headers });
    if (!session) return c.json({ error: "unauthenticated" }, 401);
    const access = await sql.first(
      "SELECT status,role FROM access WHERE userId=?",
      session.user.id,
    );
    if (access?.status !== "approved")
      return c.json({ error: "not approved" }, 403);
    c.set("principal", { id: session.user.id, role: access.role });
    await next();
  });
  app.get("/private/me", (c) => c.json(c.get("principal")));
  app.post("/private/access/:id", async (c) => {
    if (
      c.get("principal").role !== "admin" ||
      c.req.param("id") === c.get("principal").id
    )
      return c.json({ error: "forbidden" }, 403);
    const body = await c.req.json().catch(() => null);
    if (!["pending", "approved", "suspended"].includes(body?.status))
      return c.json({ error: "invalid status" }, 400);
    const user = await sql.first(
      'SELECT id FROM "user" WHERE id=?',
      c.req.param("id"),
    );
    if (!user) return c.json({ error: "not found" }, 404);
    return c.json(
      await sql.first(
        "INSERT INTO access(userId,status,role) VALUES (?,?,'member') ON CONFLICT(userId) DO UPDATE SET status=excluded.status RETURNING userId",
        user.id,
        body.status,
      ),
    );
  });
  app.get("/private/items/:id", async (c) => {
    const row = await sql.first(
      "SELECT id,value FROM item WHERE id=? AND ownerId=?",
      c.req.param("id"),
      c.get("principal").id,
    );
    return row ? c.json(row) : c.json({ error: "not found" }, 404);
  });
  app.post("/private/items/:id", async (c) => {
    const body = await c.req.json().catch(() => null);
    if (
      typeof body?.value !== "string" ||
      body.value.length > 1000 ||
      Object.keys(body).some((k) => k !== "value")
    )
      return c.json({ error: "invalid input" }, 400);
    const row = await sql.first(
      "UPDATE item SET value=? WHERE id=? AND ownerId=? RETURNING id,value",
      body.value,
      c.req.param("id"),
      c.get("principal").id,
    );
    return row ? c.json(row) : c.json({ error: "not found" }, 404);
  });
  return { app, auth };
}

export const applicationDDL = [
  "CREATE TABLE access(userId TEXT PRIMARY KEY REFERENCES user(id) ON DELETE CASCADE, status TEXT NOT NULL CHECK(status IN ('pending','approved','suspended')), role TEXT NOT NULL CHECK(role IN ('admin','member')))",
  "CREATE TABLE item(id TEXT PRIMARY KEY, ownerId TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE, value TEXT NOT NULL)",
  "CREATE INDEX item_owner ON item(ownerId)",
];
